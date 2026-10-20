const axios = require('axios');
const { log } = require('../middleware/security');
const localModelService = require('./localModelService');
const llamaCppService = require('./llamaCppService');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
const MAX_CONCURRENCY = parseInt(process.env.EMBEDDING_CONCURRENCY || '4', 10);
// How many texts go into one model call / HTTP request.
const EMBED_BATCH_SIZE = parseInt(process.env.EMBEDDING_BATCH_SIZE || '16', 10);
// In-process GGUF mode: env path OR a .gguf selected in settings
const LOCAL_EMBED_ACTIVE = () => process.env.NODE_ENV !== 'test' &&
  !!localModelService.embedModelPath();

/** Check if external llama.cpp server is configured for embeddings.
 * Only use external server if explicitly configured with a dedicated embedding model name.
 * Since external llama.cpp servers typically only serve chat models, default to local GGUF embeddings. */
function EXTERNAL_LLAMACPP_EMBED_ACTIVE() {
  if (process.env.NODE_ENV === 'test') return false;
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    const s = getSettings && getSettings();
    // The server address must be explicit: settings first, then the env var.
    const url = ((s && s.llamaCppUrl) || process.env.LLAMA_CPP_URL || '').trim();
    if (!url) return false;
    // Only use external for embeddings if a dedicated embedding model is configured
    // (llamaCppModel is typically a chat model name, not an embedding model)
    const embedModel = s && s.llamaCppEmbeddingModel && s.llamaCppEmbeddingModel.trim();
    return !!embedModel && !/\.gguf$/i.test(embedModel);
  } catch { return false; }
}

/**
 * Serialize a Float32 embedding vector into a Buffer (BLOB).
 */
function encodeEmbedding(vector) {
  const arr = Float32Array.from(vector);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

/**
 * Deserialize a BLOB back into a plain array.
 * Handles Buffer, base64 string, legacy JSON string and plain arrays.
 * The vector is L2 normalized, so the dot product of two vectors is their
 * cosine similarity (old rows were stored unnormalized).
 */
function decodeEmbedding(stored) {
  if (!stored) return undefined;
  if (Array.isArray(stored)) return normalizeVector(stored);
  if (Buffer.isBuffer(stored)) {
    const len = Math.floor(stored.length / 4);
    const out = new Array(len);
    for (let i = 0; i < len; i++) out[i] = stored.readFloatLE(i * 4);
    return normalizeVector(out);
  }
  if (typeof stored === 'string') {
    // legacy JSON-encoded vector
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return normalizeVector(parsed);
    } catch (e) {
      // fall through to base64 attempt
    }
    try {
      const buf = Buffer.from(stored, 'base64');
      if (buf.length % 4 === 0 && buf.length > 0) {
        const len = Math.floor(buf.length / 4);
        const out = new Array(len);
        for (let i = 0; i < len; i++) out[i] = buf.readFloatLE(i * 4);
        return normalizeVector(out);
      }
    } catch (e) {
      // ignore
    }
    return undefined;
  }
  return undefined;
}

/** L2 normalize a vector so the dot product equals the cosine similarity. */
function normalizeVector(vector) {
  if (!Array.isArray(vector) || vector.length === 0) return vector;
  let norm = 0;
  for (const x of vector) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return vector.map((x) => x / norm);
}

class EmbeddingService {
  constructor() {
    this.ollamaUrl = process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
    this.maxConcurrency = MAX_CONCURRENCY;
    this.batchSize = EMBED_BATCH_SIZE;
  }

  /**
   * Active embedding model. Resolution order:
   * 1. OLLAMA_EMBED_MODEL env var (explicit, always wins)
   * 2. settings.embeddingModel — only when it is a real Ollama-hosted model
   *    (sentence-transformers/* names cannot run through Ollama)
   * 3. built-in default
   */
  get model() {
    if (process.env.OLLAMA_EMBED_MODEL) return process.env.OLLAMA_EMBED_MODEL;
    try {
      const { getSettings } = require('../routes/settingsRoutes');
      const s = getSettings && getSettings();
      const m = s && s.embeddingModel;
      if (typeof m === 'string' && m.trim() && !m.includes('sentence-transformers')) {
        return m.trim();
      }
    } catch (e) { /* settings not initialized yet — use default */ }
    return process.env.OLLAMA_EMBED_MODEL || 'dengcao/Qwen3-Embedding-0.6B:Q8_0';
  }

  /**
   * Embed a list of texts.
   * The texts go through the model in batches (one model call / one HTTP
   * request per batch) instead of one request per text — this is what made
   * processing a document slow.
   * @param {string[]} texts
   * @param {{batchSize?: number, onProgress?: (done: number, total: number) => void}} [options]
   * @returns {Promise<number[][]>} one (normalized) vector per text
   */
  async embedTexts(texts, options = {}) {
    // Short-circuit during tests to avoid external dependency on Ollama
    if (process.env.NODE_ENV === 'test' || process.env.EMBEDDINGS_FAKE === '1') {
      log.info('EmbeddingService: Using fake embeddings for testing');
      const dim = 8;
      const unit = new Array(dim).fill(0);
      unit[0] = 1;
      return texts.map(() => unit);
    }

    if (!Array.isArray(texts) || texts.length === 0) {
      return [];
    }

    const batchSize = Math.max(1, options.batchSize || this.batchSize);
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const results = new Array(texts.length);
    let done = 0;
    const started = Date.now();

    for (let start = 0; start < texts.length; start += batchSize) {
      const batch = texts.slice(start, start + batchSize);
      const batchStart = Date.now();
      const vectors = await this.embedBatch(batch);
      for (let i = 0; i < batch.length; i++) {
        results[start + i] = normalizeVector(vectors[i]);
      }
      done += batch.length;
      log.info({ texts: batch.length, ms: Date.now() - batchStart }, 'EmbeddingService: batch embedded');
      if (onProgress) {
        try { onProgress(done, texts.length); } catch { /* progress must not break the pipeline */ }
      }
    }

    log.info({ texts: texts.length, ms: Date.now() - started }, 'EmbeddingService: all texts embedded');
    return results;
  }

  /** One batch through the active provider. */
  async embedBatch(batch) {
    if (!Array.isArray(batch) || batch.length === 0) return [];

    // Priority 1: External llama.cpp server (if configured)
    if (EXTERNAL_LLAMACPP_EMBED_ACTIVE()) {
      log.info(`EmbeddingService: using external llama.cpp for ${batch.length} texts`);
      try {
        return await llamaCppService.embedTexts(batch, llamaCppService.embeddingModelName());
      } catch (err) {
        log.warn({ err: err.message }, 'External llama.cpp embeddings failed, falling back');
        // Fall through to local/Ollama
      }
    }

    // Priority 2: In-process GGUF embeddings (one context for the whole batch)
    if (LOCAL_EMBED_ACTIVE()) {
      log.info(`EmbeddingService: in-process GGUF embeddings for ${batch.length} texts`);
      return await localModelService.embedTexts(batch);
    }

    // Priority 3: Ollama embeddings (fallback)
    log.info(`EmbeddingService: embedding ${batch.length} texts via Ollama`);
    return await this.embedBatchViaOllama(batch);
  }

  /**
   * Ollama: `/api/embed` takes the whole array in one request. Older builds
   * only know the single-text endpoint, so that is the fallback.
   */
  async embedBatchViaOllama(batch) {
    try {
      const response = await axios.post(
        `${this.ollamaUrl}/api/embed`,
        { model: this.model, input: batch },
        { timeout: 120_000 }
      );
      const embeddings = response.data && response.data.embeddings;
      if (Array.isArray(embeddings) && embeddings.length === batch.length) {
        return embeddings;
      }
      throw new Error('Unexpected batch embedding response shape');
    } catch (err) {
      log.warn({ err: err.message }, 'Ollama batch embeddings failed, falling back to one request per text');
      // Fallback: one request per text, with bounded concurrency.
      const results = new Array(batch.length);
      let cursor = 0;
      const worker = async () => {
        while (true) {
          const i = cursor++;
          if (i >= batch.length) break;
          results[i] = await this.embedSingle(batch[i]);
        }
      };
      const workers = Array.from(
        { length: Math.min(this.maxConcurrency, batch.length) },
        () => worker()
      );
      await Promise.all(workers);
      return results;
    }
  }

  async embedSingle(text) {
    const url = `${this.ollamaUrl}/api/embeddings`;
    const response = await axios.post(
      url,
      { model: this.model, prompt: text },
      { timeout: 60_000 }
    );
    const data = response.data;
    if (Array.isArray(data.embedding)) {
      return data.embedding;
    }
    throw new Error('Unexpected embedding response shape');
  }
}

module.exports = new EmbeddingService();
module.exports.encodeEmbedding = encodeEmbedding;
module.exports.decodeEmbedding = decodeEmbedding;
