const { log } = require('../middleware/security');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const EmbeddingService = require('./embeddingService');
const { sendLLMRequest } = require('./llmService');
const semanticCache = require('./semanticCache');
const { verifyAnswer } = require('./answerVerifier');
const { decomposeQuery } = require('./queryDecomposer');
const webSearch = require('./webSearchService');
const rerankService = require('./rerankService');
const vecIndex = require('../db/vecIndex');

// The pure retrieval math (BM25, RRF, cosine, expansion) and the shared chat
// helpers (settings access, provider resolution, prompts) live next door: the
// service below only wires them into the live pipeline.
const {
  keywordSearch, expandWithNeighbours, rrfFuse, mergeQueryRankings, cosineSimilarity,
  clampInt, clampFloat, round2, round4, MIN_TOP_K, MAX_TOP_K, VEC_DENSE_DEPTH,
} = require('./retrievalUtils');
const {
  safeSettings, cacheEnabled, cacheThreshold, cacheTtlMs, deriveSpeed,
  resolveProvider, buildRagPrompt, buildPlainPrompt, splitReasoning, buildDegradedRagAnswer,
} = require('./promptBuilder');
// The agentic loop (opt-in) is an alternative SOURCE COLLECTOR: when it is on
// it replaces findRelevantSources for that request; everything downstream is
// shared. It never requires the @langchain/langgraph package at boot. The
// adaptive router decides which questions enter the loop (roadmap 4.5).
const agenticService = require('./agenticService');
const { routeQuery } = require('./agentRouter');

/** How many web results are added to the context of one answer. */
const WEB_SEARCH_MAX_RESULTS = 5;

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
      // The step log of the agentic loop (null = the static retrieval ran).
      let agentSteps = null;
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

        // Find relevant document chunks (honors maxRetrievalResults/similarityThreshold).
        // The agentic loop (roadmap T4, opt-in) collects them differently: the
        // model writes the queries and reads the chunks itself in a capped
        // reason-act loop. The adaptive router (roadmap 4.5) decides which
        // questions enter: clearly multi-part ones (lexical signals, or the
        // decomposer verdict when that setting is on — the call is shared,
        // never doubled). It is document-only — a request with the live web
        // search keeps the static path so the web results join exactly as
        // before. When the loop yields nothing (off, failed, empty) the
        // static hybrid retrieval runs: the pipeline below is the same either
        // way, so the answer is never worse than without the loop.
        let precomputedDecomposition = null;
        if (useRag && settings.agenticRag && !opts.webSearch) {
          const routed = await routeQuery({ question: q, history, settings });
          log.info({ reason: routed.reason }, 'Agentic router decision');
          precomputedDecomposition = routed.decomposition;
          if (routed.use) {
            const agent = await agenticService.runAgenticRetrieval({
              question: q,
              documentIds,
              history,
              settings,
              onStep: opts.onAgentStep,
              // The decomposer already ran on this question: its sub-questions
              // seed the agent instead of being thrown away.
              suggestedQueries: routed.decomposition ? routed.decomposition.subQueries : null,
            });
            if (agent && agent.sources.length > 0) {
              sources = agent.sources;
              agentSteps = agent.steps;
            } else if (agent) {
              log.info('Agentic loop yielded no sources, falling back to the static retrieval');
              if (typeof opts.onAgentStep === 'function') {
                opts.onAgentStep({ kind: 'fallback', reason: 'no-sources' });
              }
            }
          }
        }
        if (sources.length === 0) {
          sources = useRag
            ? await this.findRelevantSources(q, documentIds, {
              questionVector, history, decomposition: precomputedDecomposition,
            })
            : [];
        }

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
        // The live trace of the agentic loop (undefined for the static path).
        agentSteps: agentSteps || undefined,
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
      // sub-questions of the decomposer (possibly reused from the router).
      const queries = await this.buildSearchQueries(question, options.history || [], settings, options.decomposition);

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
   * only the question itself. A precomputed decomposer result (the router
   * ran it to decide the route) is consumed here instead of a second call.
   * @returns {Promise<string[]>}
   */
  async buildSearchQueries(question, history, settings, precomputed = null) {
    if (precomputed) {
      const queries = (precomputed.subQueries || []).filter(q => typeof q === 'string' && q.trim());
      if (queries.length > 0) {
        log.info({ queries: queries.length, reused: true }, 'Query decomposition reused from the router');
        return queries;
      }
    }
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

const service = new ChatService();

// The keyword ranker is a pure function: exposed so it can be unit-tested.
service.keywordSearch = keywordSearch;
// The provider resolution is pure too: the tests need it.
service.resolveProvider = resolveProvider;

module.exports = service;
