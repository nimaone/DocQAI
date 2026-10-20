const { log } = require('../middleware/security');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const { DocumentRepo } = require('../sqlite_repos/documents');
const EmbeddingService = require('./embeddingService');
const { sendLLMRequest } = require('./llmService');
const { getSettings } = require('../routes/settingsRoutes');

// Retrieval tuning constants
const RRF_K = 60; // Reciprocal Rank Fusion constant
const MAX_HISTORY_MESSAGES = 6; // conversation turns passed to the LLM
const MAX_CONTEXT_CHARS = 6000; // cap on context sent to the LLM
const MIN_TOP_K = 1;
const MAX_TOP_K = 20;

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
   * @param {{onChunk?:(t:string)=>void, think?:boolean}} opts streaming + thinking controls
   */
  async generateResponse(question, documentIds, useRag = true, history = [], opts = {}) {
    const startTime = Date.now();

    try {
      const q = (question || '').trim();
      if (!q) throw new Error('Question is required');

      log.info({ docs: (documentIds || []).length, useRag, think: !!opts.think }, 'Generating AI response');

      let answer;
      let reasoning;
      let sources = [];
      let fallback = false;
      let usedModel;
      let tokenCount;
      let tokensPerSecond;

      if (useRag) {
        // Find relevant document chunks (honors maxRetrievalResults/similarityThreshold)
        sources = await this.findRelevantSources(q, documentIds);

        // Generate AI response based on sources + conversation history
        const result = await this.generateAIAnswerWithRAG(q, sources, history, opts);
        answer = result.answer;
        reasoning = result.reasoning;
        fallback = result.fallback;
        usedModel = result.model;
        tokenCount = result.tokenCount;
        tokensPerSecond = result.tokensPerSecond;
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
      let speed = tokensPerSecond;
      if (!speed && tokenCount && responseTime > 0) {
        const derived = (Number(tokenCount) / responseTime) * 1000;
        if (Number.isFinite(derived) && derived > 0) speed = Math.round(derived * 10) / 10;
      }

      log.info({ responseTime, fallback, model: usedModel, tokensPerSecond: speed }, 'AI response generated');

      return {
        answer,
        reasoning,
        sources: useRag ? sources.map(source => ({
          document: source.documentName,
          documentId: source.documentId,
          chunkIndex: source.chunkIndex,
          page: source.page ?? null, // page numbers are not extracted yet; null instead of undefined
          chunk: source.content.substring(0, 200) + '...',
          relevance: round2(source.relevance)
        })) : [],
        responseTime,
        fallback,
        model: usedModel,
        tokenCount,
        tokensPerSecond: speed,
      };
    } catch (error) {
      log.error({ err: error.message }, 'Error generating AI response');
      throw new Error('Failed to generate AI response: ' + (error.message || error));
    }
  }

  /**
   * Hybrid retrieval: dense (cosine) + keyword overlap, fused with RRF.
   * Honors settings.maxRetrievalResults and settings.similarityThreshold.
   */
  async findRelevantSources(question, documentIds, options = {}) {
    const settings = safeSettings();
    const topK = clampInt(options.topK ?? settings.maxRetrievalResults ?? 5, MIN_TOP_K, MAX_TOP_K);
    const threshold = clampFloat(settings.similarityThreshold ?? 0, 0, 1);

    try {
      // Load chunks for the given documents in ONE query (no N+1 loop)
      const chunks = await DocumentChunkRepo.listByDocumentIds(documentIds || []);

      if (chunks.length === 0) {
        return [];
      }

      // Embed the question
      let questionVector = null;
      try {
        [questionVector] = await EmbeddingService.embedTexts([question]);
      } catch (e) {
        log.warn({ err: e.message }, 'Embedding question failed, using keyword search only');
      }

      // Ensure all chunks have embeddings; batch-embed missing ones and persist
      if (questionVector) {
        const missing = chunks
          .map((c, idx) => ({ idx, c }))
          .filter(({ c }) => !Array.isArray(c.embedding));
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

      // Dense ranking (only chunks that actually have a usable vector)
      let denseRanked = [];
      if (questionVector) {
        denseRanked = chunks
          .filter(c => Array.isArray(c.embedding) && c.embedding.length === questionVector.length)
          .map(c => ({ ...c, relevance: cosineSimilarity(questionVector, c.embedding) }))
          .filter(c => Number.isFinite(c.relevance) && c.relevance >= threshold)
          .sort((a, b) => b.relevance - a.relevance);
      }

      // Keyword ranking (deterministic TF-overlap, no randomness)
      const keywordRanked = keywordSearch(question, chunks);

      // Fuse with Reciprocal Rank Fusion; fall back to whichever signal exists
      let fused;
      if (denseRanked.length > 0 && keywordRanked.length > 0) {
        fused = rrfFuse(denseRanked, keywordRanked);
      } else if (denseRanked.length > 0) {
        fused = denseRanked.map(c => ({ ...c, retrievalScore: c.relevance }));
      } else {
        fused = keywordRanked.map(c => ({ ...c, retrievalScore: c.relevance }));
      }

      return fused.slice(0, topK);
    } catch (error) {
      log.error({ err: error.message }, 'Error finding relevant sources');
      return [];
    }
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
      // Honest degraded response: surface retrieved excerpts instead of inventing an answer
      return { answer: buildDegradedRagAnswer(question, sources, error), fallback: true };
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

/**
 * Resolve { provider, model } from settings.
 * Supports explicit `llmProvider` ('auto' | 'local' | 'llamacpp' | 'ollama' |
 * 'openai' | 'anthropic') and the "provider:model" prefix syntax, e.g.
 * "openai:gpt-4o-mini" or "llamacpp:qwen3-8b".
 */
function resolveProvider(settings) {
  let raw = (settings.modelName || 'llama3.1').trim();
  let provider = (settings.llmProvider || 'auto').toLowerCase();
  // llama.cpp remote models are stored as "llamacpp:<name>" or via settings.llamaCppModel
  if (raw.toLowerCase().startsWith('llamacpp:')) {
    provider = 'llamacpp';
    raw = raw.slice('llamacpp:'.length).trim() || raw;
  }
  if (provider === 'llamacpp') {
    const remote = raw && !/\.gguf$/i.test(raw)
      ? raw
      : ((settings.llamaCppModel || '').trim() || 'default');
    // External llama.cpp server uses model names/aliases, not local GGUF file paths
    if (/\.gguf$/i.test(remote)) remote = 'default';
    return { provider, model: remote };
  }

  const prefixMatch = raw.match(/^(ollama|openai|anthropic)\s*:\s*(.+)$/i);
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
  const contextText = truncateContext(
    sources.map((s, i) => `[Source ${i + 1} — ${s.documentName}]\n${s.content}`).join('\\n\\n')
  );

  return `${systemPrompt}
${historyText ? `\\nConversation history (for follow-up context only, not as factual source):\\n${historyText}\\n` : ''}
Context:
${contextText}

Question: ${question}

Answer:`;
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

/** Deterministic keyword search: token overlap ratio, tie-broken by chunk order. */
function keywordSearch(question, chunks) {
  const qTerms = tokenize(question);
  if (qTerms.length === 0 || chunks.length === 0) return [];
  const qSet = new Set(qTerms);

  return chunks
    .map(chunk => {
      const cTerms = tokenize(chunk.content);
      if (cTerms.length === 0) return { ...chunk, relevance: 0 };
      let hits = 0;
      for (const t of qSet) {
        if (cTerms.includes(t)) hits += 1;
      }
      return { ...chunk, relevance: hits / qSet.size };
    })
    .filter(c => c.relevance > 0)
    .sort((a, b) => (b.relevance - a.relevance) || (a.chunkIndex - b.chunkIndex));
}

/** Reciprocal Rank Fusion of dense + keyword rankings. */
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

/** Dot product; embeddings from the service are L2-normalized so this is cosine. */
function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return NaN;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** Unicode-aware tokenizer: keeps Persian/Arabic/Latin tokens, drops 1-char noise. */
function tokenize(text) {
  if (!text) return [];
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!matches) return [];
  return matches.filter(t => t.length > 1);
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

module.exports = new ChatService();



