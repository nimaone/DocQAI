const { log } = require('../middleware/security');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const { DocumentRepo } = require('../sqlite_repos/documents');
const EmbeddingService = require('./embeddingService');
const { sendLLMRequest } = require('./llmService');
const { getSettings } = require('../routes/settingsRoutes');
const semanticCache = require('./semanticCache');
const { verifyAnswer } = require('./answerVerifier');
const { decomposeQuery } = require('./queryDecomposer');
const webSearch = require('./webSearchService');
const rerankService = require('./rerankService');
const vecIndex = require('../db/vecIndex');
const { stemToken, isSuffixParticle } = require('./faStemmer');

/** How many web results are added to the context of one answer. */
const WEB_SEARCH_MAX_RESULTS = 5;

// Retrieval tuning constants
const RRF_K = 60; // Reciprocal Rank Fusion constant
const BM25_K1 = 1.2; // BM25 term saturation (how fast a repeated term stops adding)
const BM25_B = 0.75; // BM25 length normalization (0 = ignore length, 1 = full)
const MAX_HISTORY_MESSAGES = 6; // conversation turns passed to the LLM
const MAX_CONTEXT_CHARS = 6000; // cap on context sent to the LLM
const MIN_TOP_K = 1;
const MAX_TOP_K = 20;
// How deep the vec-index KNN goes per (query x document). RRF reads relative
// ranks only, so 100 neighbours are more than the fusion can feel.
const VEC_DENSE_DEPTH = parseInt(process.env.VEC_DENSE_DEPTH || '100', 10);

class ChatService {
  constructor() {
    // Initialize any AI service connections here
  }

  /**
   * Generate an answer for a question over the given documents.
   * @param {string} question user question
   * @param {string[]} documentIds scope of documents
   * @param {boolean} useRag whether to use retrieval augmentation
   * @param {Array<{type:string,content:string}>} history recent conversation (oldest first)
   * @param {{onChunk?:(t:string)=>void, onReasoning?:(t:string)=>void, think?:boolean, cacheScope?:string,
   *          webSearch?:boolean}} opts
   *        streaming + thinking controls, the semantic-cache scope and the
   *        opt-in live web search (results join the document sources)
   */
  async generateResponse(question, documentIds, useRag = true, history = [], opts = {}) {
    const startTime = Date.now();

    try {
      const q = (question || '').trim();
      if (!q) throw new Error('Question is required');
      const settings = safeSettings();

      log.info({ docs: (documentIds || []).length, useRag, think: !!opts.think }, 'Generating AI response');

      let answer;
      let reasoning;
      let sources = [];
      let fallback = false;
      let usedModel;
      let tokenCount;
      let tokensPerSecond;
      let providerError = null;
      let cached = false;
      let verification = null;
      let displaySources = [];
      // Reported to the client so that a failed search is not a silent no-op.
      const webSearchInfo = opts.webSearch
        ? { requested: true, results: 0, failed: !webSearch.isAvailable() }
        : null;

      // The live web results need the same pipeline as RAG (sources -> prompt ->
      // citations), so turning the web search on also works with the document
      // retrieval turned off.
      if (useRag || opts.webSearch) {
        // The question is embedded once: the cache lookup and the dense
        // retrieval need the very same vector.
        let questionVector = null;
        try {
          [questionVector] = await EmbeddingService.embedTexts([q]);
        } catch (e) {
          log.warn({ err: e.message }, 'Embedding question failed, using keyword search only');
        }

        // Semantic cache: a question close enough to an already answered one
        // reuses that answer instead of running retrieval + the LLM again.
        const scope = opts.cacheScope;
        const threshold = cacheThreshold(settings);
        const ttlMs = cacheTtlMs(settings);
        const cacheUsable = cacheEnabled(settings) && !!scope && Array.isArray(questionVector);

        if (cacheUsable) {
          const hit = semanticCache.lookup(scope, questionVector, { threshold, ttlMs });
          if (hit) {
            log.info({ similarity: round4(hit.similarity) }, 'Semantic cache hit');
            return {
              answer: hit.payload.answer,
              reasoning: hit.payload.reasoning,
              sources: Array.isArray(hit.payload.sources) ? hit.payload.sources : [],
              responseTime: Date.now() - startTime,
              fallback: false,
              cached: true,
              similarity: round4(hit.similarity),
              verification: hit.payload.verification || null,
              model: hit.payload.model,
              tokenCount: hit.payload.tokenCount,
              tokensPerSecond: hit.payload.tokensPerSecond,
            };
          }
        }

        // Find relevant document chunks (honors maxRetrievalResults/similarityThreshold)
        sources = useRag
          ? await this.findRelevantSources(q, documentIds, { questionVector, history })
          : [];

        // Live web search (opt-in). The results are appended to the document
        // sources: the prompt, the citations and the groundedness check then
        // treat them exactly like a retrieved chunk. A failure is not fatal —
        // the answer is generated from the documents alone.
        if (opts.webSearch && webSearch.isAvailable()) {
          let hits = [];
          try {
            hits = await webSearch.searchWeb(q, { maxResults: WEB_SEARCH_MAX_RESULTS });
          } catch (e) {
            log.warn({ err: e.message }, 'Web search failed, answering from the documents only');
            if (webSearchInfo) webSearchInfo.failed = true;
          }
          if (webSearchInfo) webSearchInfo.results = hits.length;
          sources = sources.concat(hits.map((hit, index) => ({
            // No document: the id is the url, which is what the citation shows.
            id: `web:${hit.url}`,
            documentId: null,
            documentName: `وب: ${hit.title}`,
            content: hit.snippet,
            url: hit.url,
            chunkIndex: index,
            page: null,
            relevance: hit.score,
            sourceType: 'web',
          })));
        }

        // Generate AI response based on sources + conversation history.
        // With the web search on and nothing to ground on (no document chunk,
        // no web result) the model still answers from its own knowledge: the
        // canned "not in your documents" reply would make the toggle useless.
        // Without the web search the answer stays document-only by design.
        const result = sources.length === 0 && opts.webSearch
          ? await this.generateAIAnswerWithoutRAG(q, history, opts)
          : await this.generateAIAnswerWithRAG(q, sources, history, opts);
        answer = result.answer;
        reasoning = result.reasoning;
        fallback = result.fallback;
        usedModel = result.model;
        tokenCount = result.tokenCount;
        tokensPerSecond = result.tokensPerSecond;
        // The reason of a degraded answer (the provider failed): the caller
        // has to know that the model did not answer.
        providerError = result.providerError || null;

        displaySources = sources.map(source => ({
          document: source.documentName,
          documentId: source.documentId,
          chunkIndex: source.chunkIndex,
          page: source.page ?? null, // page numbers are not extracted yet; null instead of undefined
          chunk: String(source.content || '').substring(0, 200) + '...',
          relevance: round2(source.relevance),
          // Web sources carry their url: the UI links to it instead of opening
          // a document that does not exist.
          type: source.sourceType || 'document',
          url: source.url || undefined
        }));

        // Groundedness check: a second, independent pass that reads the
        // question, the context and the answer, and says whether the answer is
        // really supported by the documents.
        verification = await this.verifyGroundedness(q, sources, result, settings);

        // A degraded answer is not worth remembering.
        if (cacheUsable && !fallback) {
          semanticCache.store(scope, questionVector, {
            answer, reasoning, sources: displaySources, model: usedModel, tokenCount, tokensPerSecond, verification
          }, { ttlMs });
        }
      } else {
        // Generate AI response without RAG (direct LLM call)
        const result = await this.generateAIAnswerWithoutRAG(q, history, opts);
        answer = result.answer;
        reasoning = result.reasoning;
        fallback = result.fallback;
        usedModel = result.model;
        tokenCount = result.tokenCount;
        tokensPerSecond = result.tokensPerSecond;
      }

      const responseTime = Date.now() - startTime;

      // Generation speed: the provider value when available, otherwise derived
      // from the token count and the measured duration.
      const speed = deriveSpeed(tokensPerSecond, tokenCount, responseTime);

      log.info({ responseTime, fallback, cached, model: usedModel, tokensPerSecond: speed }, 'AI response generated');

      return {
        answer,
        reasoning,
        sources: displaySources,
        responseTime,
        fallback,
        cached,
        verification,
        model: usedModel,
        tokenCount,
        tokensPerSecond: speed,
        providerError,
        // null when the web search was not requested.
        webSearch: webSearchInfo,
      };
    } catch (error) {
      log.error({ err: error.message }, 'Error generating AI response');
      throw new Error('Failed to generate AI response: ' + (error.message || error));
    }
  }

  /**
   * Hybrid retrieval: dense (cosine) + BM25 keyword, fused with RRF.
   * With the decomposition enabled the question is split into sub-questions:
   * every one of them is retrieved on its own and the rankings are fused.
   * Honors settings.maxRetrievalResults and settings.similarityThreshold.
   * @param {number[]} [options.questionVector] pre-computed question embedding
   * @param {Array} [options.history] recent conversation, for the decomposition
   * @param {number} [options.threshold] override the similarity threshold
   */
  async findRelevantSources(question, documentIds, options = {}) {
    const settings = safeSettings();
    const topK = clampInt(options.topK ?? settings.maxRetrievalResults ?? 5, MIN_TOP_K, MAX_TOP_K);
    const threshold = clampFloat(
      options.threshold ?? settings.similarityThreshold ?? 0, 0, 1);

    try {
      // The vec index serves the dense ranking when it has a table for the
      // dimension of the question vector (the sub-queries share it). Then the
      // embedding blobs are not even loaded — decoding every vector in JS was
      // the old bottleneck. Otherwise everything is scanned in JS as before.
      const vecActive = options.vec !== false && process.env.VEC_INDEX !== '0'
        && Array.isArray(options.questionVector)
        && vecIndex.isAvailable()
        && await vecIndex.hasTable(options.questionVector.length);

      // Load chunks for the given documents in ONE query (no N+1 loop)
      const chunks = await DocumentChunkRepo.listByDocumentIds(documentIds || [], {
        includeEmbeddings: !vecActive,
      });

      if (chunks.length === 0) {
        return [];
      }

      // The queries used for the retrieval: the question itself, or the
      // sub-questions of the decomposer.
      const queries = await this.buildSearchQueries(question, options.history || [], settings);

      // Embed every query in ONE call (the vector of the question is reused)
      const vectors = await this.embedQueries(queries, question, options.questionVector);

      // Ensure all chunks have embeddings; batch-embed missing ones and persist
      if (vectors.some(Boolean)) {
        // With the vec index active the blobs were not loaded: the database
        // itself says which chunks still lack a vector.
        let missing;
        if (vecActive) {
          const rows = await DocumentChunkRepo.listIdsWithoutEmbedding(documentIds || []);
          const byId = new Map(chunks.map((c, idx) => [c.id, { c, idx }]));
          missing = rows.map(({ id }) => byId.get(id)).filter(Boolean);
        } else {
          missing = chunks
            .map((c, idx) => ({ idx, c }))
            .filter(({ c }) => !Array.isArray(c.embedding));
        }
        if (missing.length > 0) {
          try {
            const toEmbed = missing.map(({ c }) => c.content);
            const vectors = await EmbeddingService.embedTexts(toEmbed);
            const entries = [];
            for (let i = 0; i < missing.length; i++) {
              const { c, idx } = missing[i];
              const v = vectors[i];
              if (Array.isArray(v)) {
                chunks[idx].embedding = v;
                // Persist for future queries (one write pass for all of them)
                entries.push({ id: c.id, embedding: v });
              }
            }
            if (entries.length > 0) await DocumentChunkRepo.updateEmbeddings(entries);
          } catch (e) {
            log.warn({ err: e.message }, 'Embedding chunks failed, some chunks lack vectors');
          }
        }
      }

      // The dense neighbours of every query come from the vec index (one KNN
      // per query x document, merged per query). A query whose KNN fails
      // simply ranks by keywords — the JS fallback would need the blobs.
      let knnResults = null;
      if (vecActive) {
        knnResults = await Promise.all(vectors.map(async (vector) => {
          if (!Array.isArray(vector)) return undefined;
          try {
            const hits = await vecIndex.knnSearch(vector, documentIds || [], VEC_DENSE_DEPTH);
            return hits ? new Map(hits.map((h) => [h.id, h.similarity])) : undefined;
          } catch (e) {
            log.warn({ err: e.message }, 'Vec index search failed, that query ranks by keywords only');
            return undefined;
          }
        }));
      }

      // One ranking per query: dense (only the chunks with a usable vector)
      // plus BM25, fused with RRF.
      const perQuery = queries.map((query, index) => {
        const vector = vectors[index];
        let denseRanked = [];
        if (vector) {
          const knnMap = knnResults ? knnResults[index] : null;
          if (knnMap instanceof Map) {
            // The similarity comes from the cosine distance of the KNN.
            denseRanked = chunks
              .filter(c => knnMap.has(c.id))
              .map(c => ({ ...c, relevance: knnMap.get(c.id) }))
              .filter(c => Number.isFinite(c.relevance) && c.relevance >= threshold)
              .sort((a, b) => b.relevance - a.relevance);
          } else {
            denseRanked = chunks
              .filter(c => Array.isArray(c.embedding) && c.embedding.length === vector.length)
              .map(c => ({ ...c, relevance: cosineSimilarity(vector, c.embedding) }))
              .filter(c => Number.isFinite(c.relevance) && c.relevance >= threshold)
              .sort((a, b) => b.relevance - a.relevance);
          }
        }

        // Keyword ranking (BM25 over the candidate chunks, no randomness).
        // The light Persian stemmer runs on the query and the chunks alike.
        const keywordRanked = keywordSearch(query, chunks, { stem: !!settings.bm25Stemming });

        let fused;
        if (denseRanked.length > 0 && keywordRanked.length > 0) {
          fused = rrfFuse(denseRanked, keywordRanked);
        } else if (denseRanked.length > 0) {
          fused = denseRanked.map(c => ({ ...c, retrievalScore: c.relevance }));
        } else {
          fused = keywordRanked.map(c => ({ ...c, retrievalScore: c.relevance }));
        }
        return { dense: denseRanked, keyword: keywordRanked, fused };
      });

      // Several queries: fuse their rankings together
      const fused = perQuery.length === 1 ? perQuery[0].fused : mergeQueryRankings(perQuery);

      // Cross-encoder reranking: the top of the hybrid ranking is re-scored
      // against the question by the reranker model (opt-in, failure-tolerant).
      let top = fused.slice(0, topK);
      if (settings.rerankEnabled && fused.length >= 2) {
        top = await this.rerankSources(question, fused, topK, settings);
      }

      // Context expansion: a chunk that ends in the middle of a sentence is
      // not enough to answer from. The neighbouring chunks of the same
      // document are attached to every source, so the model reads the
      // surrounding text. The ranking itself is untouched.
      if (options.contextExpansion !== false && settings.contextExpansion) {
        return expandWithNeighbours(top, chunks, settings.contextExpansionWindow ?? 1);
      }
      return top;
    } catch (error) {
      log.error({ err: error.message }, 'Error finding relevant sources');
      return [];
    }
  }

  /**
   * The queries used for the retrieval. Without the decomposition there is
   * only the question itself.
   * @returns {Promise<string[]>}
   */
  async buildSearchQueries(question, history, settings) {
    if (!settings.queryDecomposition) return [question];
    try {
      const { provider, model } = resolveProvider(settings);
      const result = await decomposeQuery({ question, history, provider, model });
      const queries = result.subQueries.filter(q => typeof q === 'string' && q.trim());
      if (queries.length === 0) return [question];
      log.info({ queries: queries.length, decomposed: result.requiresDecomposition }, 'Query decomposition done');
      return queries;
    } catch (error) {
      log.warn({ err: error.message }, 'Query decomposition failed, using the question as it is');
      return [question];
    }
  }

  /**
   * Re-score the top of the hybrid ranking with the cross-encoder reranker.
   *
   * The reranker decides the order of the sources and their displayed
   * relevance (its score, 0..1). Chunks below rerankMinScore are dropped —
   * with the default 0 that never happens, so the source count stays at
   * top-K. A failing reranker is not an error: the RRF order stays.
   * @param {string} question the question as the user asked it
   * @param {Array<object>} fused the RRF-fused ranking (best first)
   * @param {number} topK how many sources are needed
   * @param {object} settings the live settings
   * @returns {Promise<Array<object>>} the reranked (or unchanged) top-K
   */
  async rerankSources(question, fused, topK, settings) {
    const candidates = clampInt(settings.rerankCandidates ?? 20, Math.max(2, topK), 50);
    const pool = fused.slice(0, candidates);
    if (pool.length < 2) return fused.slice(0, topK);

    try {
      // The chunk content is what the cross-encoder judges; the neighbour
      // expansion happens later, on the winners only.
      const documents = pool.map(c => String(c.content || ''));
      const scored = await rerankService.rerank(question, documents, { topN: topK });
      const minScore = clampFloat(settings.rerankMinScore ?? 0, 0, 1);
      const reranked = scored
        .filter(s => s.score >= minScore)
        .map(s => ({ ...pool[s.index], relevance: round4(s.score), rerankScore: round4(s.score) }))
        .filter(c => !!c.id)
        .slice(0, topK);
      if (reranked.length === 0) return fused.slice(0, topK);
      log.info({ pool: pool.length, reranked: reranked.length }, 'Reranking done');
      return reranked;
    } catch (error) {
      log.warn({ err: error.message }, 'Reranking failed, the hybrid ranking stays');
      return fused.slice(0, topK);
    }
  }

  /**
   * Embed every query in ONE call. The vector of the question is reused when
   * the question is one of the queries.
   * @returns {Promise<Array<number[]|null>>}
   */
  async embedQueries(queries, question, questionVector) {
    const vectors = new Array(queries.length).fill(null);
    const pending = [];

    queries.forEach((text, index) => {
      if (text === question && Array.isArray(questionVector)) {
        vectors[index] = questionVector;
      } else {
        pending.push({ index, text });
      }
    });

    if (pending.length > 0) {
      try {
        const embedded = await EmbeddingService.embedTexts(pending.map(p => p.text));
        pending.forEach((p, i) => {
          if (Array.isArray(embedded[i])) vectors[p.index] = embedded[i];
        });
      } catch (e) {
        log.warn({ err: e.message }, 'Embedding the queries failed, using keyword search only');
      }
    }

    return vectors;
  }

  async generateAIAnswerWithRAG(question, sources, history = [], opts = {}) {
    const settings = safeSettings();

    if (sources.length === 0) {
      return {
        answer: "I couldn't find relevant information in your documents to answer this question. Please make sure your documents contain information related to your query.",
        fallback: false
      };
    }

    const prompt = buildRagPrompt(question, sources, history);

    try {
      const { provider, model } = resolveProvider(settings);
      log.info({ provider, model, stream: typeof opts.onChunk === 'function' }, 'Sending RAG request');
      const raw = await sendLLMRequest(provider, model, prompt, {
        temperature: settings.temperature,
        topP: settings.topP,
        topK: settings.topK,
        minP: settings.minP,
        repeatPenalty: settings.repeatPenalty,
        useModelDefaults: settings.useModelDefaults,
        maxTokens: settings.responseMaxLength,
        ollamaUrl: process.env.OLLAMA_URL,
        onChunk: opts.onChunk,
        onReasoning: opts.onReasoning,
        think: opts.think
      });
      const { answer, reasoning, tokenCount, tokensPerSecond } = splitReasoning(raw);
      return { answer, reasoning, fallback: false, model: `${provider}:${model}`, tokenCount, tokensPerSecond };
    } catch (error) {
      log.error({ err: error.message }, 'Error generating AI response with RAG');
      // Honest degraded response: surface retrieved excerpts instead of inventing an answer.
      // The reason of the failure comes with it: the caller has to know that
      // the provider (and not the document) is the problem.
      return { answer: buildDegradedRagAnswer(question, sources, error), fallback: true, providerError: error.message };
    }
  }

  async generateAIAnswerWithoutRAG(question, history = [], opts = {}) {
    const settings = safeSettings();
    const prompt = buildPlainPrompt(question, history);

    try {
      const { provider, model } = resolveProvider(settings);
      log.info({ provider, model }, 'Sending non-RAG request');
      const raw = await sendLLMRequest(provider, model, prompt, {
        temperature: settings.temperature,
        topP: settings.topP,
        topK: settings.topK,
        minP: settings.minP,
        repeatPenalty: settings.repeatPenalty,
        useModelDefaults: settings.useModelDefaults,
        maxTokens: settings.responseMaxLength,
        ollamaUrl: process.env.OLLAMA_URL,
        onChunk: opts.onChunk,
        onReasoning: opts.onReasoning,
        think: opts.think
      });
      const { answer, reasoning, tokenCount, tokensPerSecond } = splitReasoning(raw);
      return { answer, reasoning, fallback: false, model: `${provider}:${model}`, tokenCount, tokensPerSecond };
    } catch (error) {
      log.error({ err: error.message }, 'Error generating AI response without RAG');
      return {
        answer: `The language model is currently unavailable (${error.message || 'connection failed'}), so I cannot generate an answer right now. Please check that the configured model is running and try again.`,
        fallback: true
      };
    }
  }

  /**
   * Back-compat alias kept for older callers/tests.
   * Deterministic keyword search (no randomness).
   */
  keywordFallback(question, chunks, topK = 5) {
    return keywordSearch(question, chunks).slice(0, clampInt(topK, MIN_TOP_K, MAX_TOP_K));
  }

  /**
   * Check that the answer is grounded in the retrieved chunks.
   *
   * The check is skipped when it is turned off, when there is no context to
   * check against, or when the answer is a degraded one. A confidence of zero
   * means the model did not return a usable verdict and is never reported.
   *
   * @returns {Promise<{verdict:string, grounded:boolean, confidence:number, reasoning:string}|null>}
   */
  async verifyGroundedness(question, sources, result, settings) {
    if (!settings.answerVerification) return null;
    if (!result || result.fallback) return null;
    if (!Array.isArray(sources) || sources.length === 0) return null;

    const context = sources
      .map((s, i) => `[Source ${i + 1} — ${s.documentName}]\n${s.content}`)
      .join('\n\n');
    if (!context.trim()) return null;

    try {
      const { provider, model } = resolveProvider(settings);
      const verdict = await verifyAnswer({
        question,
        context,
        answer: result.answer,
        provider,
        model,
      });
      if (!verdict) return null;

      const minConfidence = clampInt(settings.answerVerificationMinConfidence ?? 70, 0, 100);
      return {
        verdict: verdict.verdict,
        // The verdict only counts as grounded when the judge is confident enough.
        grounded: verdict.grounded && verdict.confidence >= minConfidence,
        confidence: verdict.confidence,
        reasoning: verdict.reasoning,
      };
    } catch (error) {
      log.warn({ err: error.message }, 'Groundedness check failed');
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeSettings() {
  try {
    return getSettings() || {};
  } catch {
    return {};
  }
}

/** Is the semantic cache turned on? */
function cacheEnabled(settings) {
  return settings.semanticCacheEnabled !== false;
}

/** Cosine similarity two questions must reach to share an answer. */
function cacheThreshold(settings) {
  const value = Number(settings.semanticCacheThreshold);
  if (!Number.isFinite(value)) return 0.95;
  return Math.min(1, Math.max(0, value));
}

/** How long a cached answer stays valid. */
function cacheTtlMs(settings) {
  const minutes = Number(settings.semanticCacheTtlMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return 30 * 60 * 1000;
  return minutes * 60 * 1000;
}

/**
 * Generation speed: the provider value when available, otherwise derived from
 * the token count and the measured duration.
 */
function deriveSpeed(tokensPerSecond, tokenCount, responseTime) {
  if (tokensPerSecond) return tokensPerSecond;
  if (tokenCount && responseTime > 0) {
    const derived = (Number(tokenCount) / responseTime) * 1000;
    if (Number.isFinite(derived) && derived > 0) return Math.round(derived * 10) / 10;
  }
  return tokensPerSecond;
}

/**
 * Resolve { provider, model } from settings.
 * Supports explicit `llmProvider` ('auto' | 'local' | 'llamacpp' | 'ollama' |
 * 'openai' | 'anthropic') and the "provider:model" prefix syntax, e.g.
 * "openai:gpt-4o-mini" or "llamacpp:qwen3-8b".
 */
function resolveProvider(settings) {
  let raw = (settings.modelName || 'llama3.1').trim();
  let provider = (settings.llmProvider || 'auto').toLowerCase();
  // The "custom:" prefix of the active model is more specific than the
  // customModelName setting.
  let customFromPrefix = false;
  // llama.cpp remote models are stored as "llamacpp:<name>" and the custom
  // (OpenAI compatible) models as "custom:<name>"
  if (raw.toLowerCase().startsWith('llamacpp:')) {
    provider = 'llamacpp';
    raw = raw.slice('llamacpp:'.length).trim() || raw;
  }
  if (raw.toLowerCase().startsWith('custom:')) {
    provider = 'custom';
    raw = raw.slice('custom:'.length).trim() || raw;
    customFromPrefix = true;
  }
  if (provider === 'llamacpp') {
    const remote = raw && !/\.gguf$/i.test(raw)
      ? raw
      : ((settings.llamaCppModel || '').trim() || 'default');
    // External llama.cpp server uses model names/aliases, not local GGUF file paths
    if (/\.gguf$/i.test(remote)) remote = 'default';
    return { provider, model: remote };
  }
  if (provider === 'custom') {
    if (customFromPrefix) {
      // "custom:<providerId>:<model>": the whole name is passed on, so the
      // provider of the model is known.
      return { provider, model: `custom:${raw}` };
    }
    // No prefix: the first model of the active provider is used.
    const list = Array.isArray(settings.customProviders) ? settings.customProviders : [];
    const active = list.find(p => p.id === settings.activeCustomProviderId) || list[0];
    const model = active ? `custom:${active.id}:${(active.models || [])[0] || 'default'}` : 'custom:default';
    return { provider, model };
  }

  const prefixMatch = raw.match(/^(ollama|openai|anthropic|custom)\s*:\s*(.+)$/i);
  if (prefixMatch) {
    provider = prefixMatch[1].toLowerCase();
    raw = prefixMatch[2].trim();
  }

  if (provider === 'auto') {
    const m = raw.toLowerCase();
    if (m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('o3') || m.includes('openai')) provider = 'openai';
    else if (m.includes('claude')) provider = 'anthropic';
    else provider = 'ollama';
  }

  return { provider, model: raw };
}

function buildRagPrompt(question, sources, history) {
  const settings = safeSettings();
  const promptKeys = Array.from(new Set(['systemPromptRag', 'systemPrompt', ...Object.keys(settings || {}).filter(k => /prompt/i.test(k))]));
  const firstPromptKey = promptKeys.find(k => typeof settings[k] === 'string' && settings[k].trim());
  const systemPrompt = firstPromptKey ? settings[firstPromptKey]
    : `شما یک دستیار هوشمند هستید که پاسخ‌ها را صرفاً با استفاده از محتوای اسناد ارائه‌شده می‌دهید.
قوانین:
- پاسخ را به همان زبان سوال بدهید.
- پاسخ را صرفاً بر اساس محتوای داده شده (Context) بنویسید. اگر پاسخ در اسناد موجود نباشد، صریحاً بگویید.
- منابع مورد استفاده را با نشانه‌هایی مثل [منبع ۱]، [منبع ۲] ارجاع دهید.`;
  const historyText = formatHistory(history);
  // The expanded content (the chunk with its neighbours) is used when the
  // context expansion is on; the chunk itself otherwise. A web result carries
  // its url next to the title so the model can cite the page.
  const contextText = truncateContext(
    sources.map((s, i) => {
      const url = s.url ? ` (${s.url})` : '';
      return `[Source ${i + 1} — ${s.documentName}]${url}\n${s.expandedContent || s.content}`;
    }).join('\n\n')
  );
  // Said only when the context really holds live results: a web page can be
  // newer than the documents, and the model has to attribute it.
  const webNote = sources.some(s => s.sourceType === 'web')
    ? '\nSome sources were fetched live from the web: they may be newer than the documents. Cite them by url.\n'
    : '';

  return `${systemPrompt}
${webNote}${historyText ? `\nConversation history (for follow-up context only, not as factual source):\n${historyText}\n` : ''}
Context:
${contextText}

${languageInstruction(question)}
Question: ${question}

Answer:`;
}

/**
 * The language of the answer.
 *
 * The system prompt is written in Persian, and a model that reads a Persian
 * prompt tends to answer in Persian even when the question is in English. The
 * rule is therefore repeated right before the question, in the language of the
 * question itself.
 */
function languageInstruction(question) {
  const isPersian = /[؀-ۿ]/.test(String(question || ''));
  return isPersian
    ? 'زبان پاسخ: دقیقاً همان زبانی که پرسش با آن نوشته شده است.'
    : 'Answer language: exactly the language the question is written in.';
}

function buildPlainPrompt(question, history) {
  const settings = safeSettings();
  const promptKeys = Array.from(new Set(['systemPromptNonRag', 'systemPrompt', ...Object.keys(settings || {}).filter(k => /prompt/i.test(k))]));
  const firstPromptKey = promptKeys.find(k => typeof settings[k] === 'string' && settings[k].trim());
  const systemPrompt = firstPromptKey ? settings[firstPromptKey]
    : 'شما یک دستیار هوشمند و مفید هستید. به بهترین توان خود به سوالات پاسخ دهید:';
  const historyText = formatHistory(history);
  return `${systemPrompt}
${historyText ? `Conversation history:\n${historyText}\n\n` : ''}
Question: ${question}

Answer:`;
}

function formatHistory(history) {
  if (!Array.isArray(history) || history.length === 0) return '';
  return history
    .slice(-MAX_HISTORY_MESSAGES)
    .filter(m => m && typeof m.content === 'string' && m.content.trim())
    .map(m => `${m.type === 'user' ? 'User' : 'Assistant'}: ${m.content.trim().slice(0, 1000)}`)
    .join('\n');
}

function truncateContext(text) {
  if (text.length <= MAX_CONTEXT_CHARS) return text;
  return text.slice(0, MAX_CONTEXT_CHARS) + '\n... [context truncated]';
}

/**
 * Normalize an LLM result to { answer, reasoning }.
 * Local engine returns { answer, reasoning } for non-streaming thinking calls,
 * a boxed String with .reasoning for some paths, or a plain string otherwise.
 */
function splitReasoning(raw) {
  if (raw && typeof raw === 'object' && typeof raw.answer === 'string') {
    return {
      answer: raw.answer,
      reasoning: raw.reasoning || undefined,
      tokenCount: raw.tokenCount,
      tokensPerSecond: raw.tokensPerSecond,
    };
  }
  const answer = String(raw == null ? '' : raw);
  const reasoning = raw && typeof raw.reasoning === 'string' && raw.reasoning.trim()
    ? raw.reasoning.trim()
    : undefined;
  return { answer, reasoning };
}

/** Honest degraded answer: no invented content, just the retrieved excerpts. */
function buildDegradedRagAnswer(question, sources, error) {
  const excerpts = sources
    .slice(0, 3)
    .map((s, i) => `[Source ${i + 1} — ${s.documentName}]: ${s.content.substring(0, 300)}...`)
    .join('\n\n');
  return `The language model is currently unavailable (${error.message || 'connection failed'}), so I cannot compose a full answer. ` +
    `However, here are the most relevant excerpts from your documents regarding "${question}":\n\n${excerpts}`;
}

/**
 * Okapi BM25 keyword ranking over the candidate chunks.
 *
 * The previous implementation was a plain TF-overlap ratio: every query term
 * counted the same, so a word that appears in almost every chunk ("فارسی")
 * weighed as much as a rare, discriminating one. BM25 adds the IDF factor, so
 * common terms get damped and the rare terms decide the ranking.
 *
 * @param {string} question
 * @param {Array<object>} chunks candidate chunks; the corpus is the chunk set
 * @returns {Array<object>} matching chunks, `relevance` normalized to 0..1
 */
function keywordSearch(question, chunks, options = {}) {
  const qTerms = [...new Set(tokenize(question, options))];
  if (qTerms.length === 0 || !Array.isArray(chunks) || chunks.length === 0) return [];

  // One pass over the corpus: term frequencies and token count per chunk.
  const stats = chunks.map(chunk => {
    const terms = tokenize(chunk.content, options);
    const tf = new Map();
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
    return { chunk, tf, len: terms.length };
  });

  const N = stats.length;
  const avgdl = stats.reduce((sum, s) => sum + s.len, 0) / N || 1;

  // Document frequency of every query term inside the corpus.
  const df = new Map();
  for (const t of qTerms) {
    let count = 0;
    for (const s of stats) if (s.tf.has(t)) count++;
    df.set(t, count);
  }

  const scored = [];
  for (const s of stats) {
    let score = 0;
    for (const t of qTerms) {
      const f = s.tf.get(t);
      if (!f) continue;
      const n = df.get(t);
      // Lucene-style IDF: always positive, so common terms damp but never invert.
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const norm = BM25_K1 * (1 - BM25_B + (BM25_B * s.len) / avgdl);
      score += idf * ((f * (BM25_K1 + 1)) / (f + norm));
    }
    if (score > 0) scored.push({ chunk: s.chunk, score });
  }
  if (scored.length === 0) return [];

  // Normalize to 0..1: the score doubles as the displayed relevance.
  const max = scored.reduce((m, s) => (s.score > m ? s.score : m), 0);
  return scored
    .map(s => ({ ...s.chunk, relevance: max > 0 ? s.score / max : 0 }))
    .sort((a, b) => (b.relevance - a.relevance) || (a.chunkIndex - b.chunkIndex));
}

/**
 * Attach the neighbouring chunks of the same document to every source.
 *
 * A chunk that stops in the middle of a sentence cannot be answered from: the
 * fact is often in the next chunk. The neighbours are appended to the content
 * of the source (and kept apart in `neighbours`), so the model sees the whole
 * passage. The ranking and the number of sources do not change.
 *
 * @param {Array<object>} sources the ranked sources
 * @param {Array<object>} chunks every chunk of the searched documents
 * @param {number} window how many chunks on each side
 * @returns {Array<object>} the sources with the expanded context
 */
function expandWithNeighbours(sources, chunks, window = 1) {
  if (!Array.isArray(sources) || sources.length === 0) return sources;
  const size = clampInt(window, 0, 3);
  if (size === 0) return sources;

  // index the chunks by document and chunk index
  const byDocument = new Map();
  for (const chunk of chunks) {
    if (!byDocument.has(chunk.documentId)) byDocument.set(chunk.documentId, new Map());
    byDocument.get(chunk.documentId).set(chunk.chunkIndex, chunk);
  }

  return sources.map(source => {
    const index = byDocument.get(source.documentId);
    if (!index) return source;
    const neighbours = [];
    for (let offset = 1; offset <= size; offset++) {
      const before = index.get(source.chunkIndex - offset);
      const after = index.get(source.chunkIndex + offset);
      if (before) neighbours.push(before);
      if (after) neighbours.push(after);
    }
    if (neighbours.length === 0) return source;
    return {
      ...source,
      neighbours: neighbours.map(n => ({
        chunkIndex: n.chunkIndex,
        content: n.content,
      })),
      expandedContent: neighbours.map(n => n.content).join('\n\n') + '\n\n' + source.content,
    };
  });
}

/**
 * Reciprocal Rank Fusion of dense + keyword rankings.
 */
function rrfFuse(denseRanked, keywordRanked, k = RRF_K) {
  const fused = new Map();
  const addList = (list) => {
    list.forEach((c, rank) => {
      const entry = fused.get(c.id) || { chunk: c, score: 0 };
      entry.score += 1 / (k + rank + 1);
      // keep dense relevance for display whenever available
      if (Number.isFinite(c.relevance) && !Number.isFinite(entry.chunk.relevance)) {
        entry.chunk = { ...entry.chunk, relevance: c.relevance };
      }
      fused.set(c.id, entry);
    });
  };
  addList(denseRanked);
  addList(keywordRanked);

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ chunk, score }) => ({ ...chunk, retrievalScore: round4(score) }));
}

/**
 * Fuse the rankings of several queries (the sub-questions of a decomposed
 * question) with RRF. The relevance shown to the user is the best semantic
 * score of the chunk over all the queries.
 */
function mergeQueryRankings(perQuery, k = RRF_K) {
  const fused = new Map();
  for (const { fused: list } of perQuery) {
    list.forEach((c, rank) => {
      const entry = fused.get(c.id) || { chunk: c, score: 0 };
      entry.score += 1 / (k + rank + 1);
      fused.set(c.id, entry);
    });
  }

  // The best dense score of every chunk over all the queries.
  const best = new Map();
  for (const { dense, keyword } of perQuery) {
    for (const c of dense) {
      const current = best.get(c.id);
      if (!current || c.relevance > (current.dense ?? -Infinity)) {
        best.set(c.id, { ...current, dense: c.relevance });
      }
    }
    for (const c of keyword) {
      const current = best.get(c.id) || {};
      if (current.dense === undefined) {
        current.bm25 = Math.max(current.bm25 || 0, c.relevance);
        best.set(c.id, current);
      }
    }
  }

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ chunk, score }) => {
      const scores = best.get(chunk.id) || {};
      const relevance = scores.dense !== undefined ? scores.dense : (scores.bm25 ?? chunk.relevance ?? 0);
      return { ...chunk, relevance, retrievalScore: round4(score) };
    });
}

/** Dot product; embeddings from the service are L2-normalized so this is cosine. */
function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return NaN;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * Arabic letter variants that Persian documents often mix in, folded to their
 * Persian equivalent so a query matches a document written in the other form.
 */
const CHAR_FOLD = new Map([
  ['ي', 'ی'], // ARABIC YEH      -> FARSI YEH
  ['ى', 'ی'], // ALEF MAKSURA    -> FARSI YEH
  ['ك', 'ک'], // ARABIC KAF      -> KEHEH
  ['ة', 'ه'], // TEH MARBUTA     -> HEH
  ['ـ', ''], // TATWEEL          -> removed
]);

/** Unicode-aware tokenizer: keeps Persian/Arabic/Latin tokens, drops 1-char noise.
 * With `stem` on, the Persian light stemmer conflates the word forms of the
 * query and the chunks (کتاب / کتاب‌ها / کتابها → کتاب). */
function tokenize(text, options = {}) {
  if (!text) return [];
  const matches = foldText(text).toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!matches) return [];
  const tokens = matches.filter(t => t.length > 1);
  if (!options.stem) return tokens;
  return tokens
    .filter(t => !isSuffixParticle(t))
    .map(t => stemToken(t));
}

/** Fold Arabic-Indic digits to ASCII and unify Arabic/Persian letter forms. */
function foldText(text) {
  return text
    .replace(/[٠-٩]/g, d => String.fromCharCode(d.charCodeAt(0) - 0x0660))
    .replace(/[يىكةـ]/g, ch => CHAR_FOLD.get(ch) ?? ch);
}

function clampInt(v, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function clampFloat(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function round2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function round4(n) {
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
}

const service = new ChatService();

// The keyword ranker is a pure function: exposed so it can be unit-tested.
service.keywordSearch = keywordSearch;
// The provider resolution is pure too: the tests need it.
service.resolveProvider = resolveProvider;

module.exports = service;



