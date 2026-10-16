const axios = require('axios');
const { log } = require('../middleware/security');
const localModelService = require('./localModelService');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
const MAX_CONCURRENCY = parseInt(process.env.EMBEDDING_CONCURRENCY || '4', 10);
// In-process GGUF mode: env path OR a .gguf selected in settings
const LOCAL_EMBED_ACTIVE = () => process.env.NODE_ENV !== 'test' &&
  !!localModelService.embedModelPath();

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
 */
function decodeEmbedding(stored) {
  if (!stored) return undefined;
  if (Array.isArray(stored)) return stored;
  if (Buffer.isBuffer(stored)) {
    const len = Math.floor(stored.length / 4);
    const out = new Array(len);
    for (let i = 0; i < len; i++) out[i] = stored.readFloatLE(i * 4);
    return out;
  }
  if (typeof stored === 'string') {
    // legacy JSON-encoded vector
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {
      // fall through to base64 attempt
    }
    try {
      const buf = Buffer.from(stored, 'base64');
      if (buf.length % 4 === 0 && buf.length > 0) {
        const len = Math.floor(buf.length / 4);
        const out = new Array(len);
        for (let i = 0; i < len; i++) out[i] = buf.readFloatLE(i * 4);
        return out;
      }
    } catch (e) {
      // ignore
    }
    return undefined;
  }
  return undefined;
}

class EmbeddingService {
  constructor() {
    this.ollamaUrl = process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
    this.maxConcurrency = MAX_CONCURRENCY;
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

  async embedTexts(texts) {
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

    if (LOCAL_EMBED_ACTIVE()) {
      log.info(`EmbeddingService: in-process GGUF embeddings for ${texts.length} texts`);
      const results = await localModelService.embedTexts(texts);
      return results;
    }

    log.info(`EmbeddingService: embedding ${texts.length} texts (concurrency=${this.maxConcurrency})`);

    // Process with bounded concurrency instead of serial axios.post loop
    const results = new Array(texts.length);
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const i = cursor++;
        if (i >= texts.length) break;
        results[i] = await this.embedSingle(texts[i]);
      }
    };

    const workers = Array.from(
      { length: Math.min(this.maxConcurrency, texts.length) },
      () => worker()
    );
    await Promise.all(workers);

    return results;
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
