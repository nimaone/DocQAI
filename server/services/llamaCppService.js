const { log } = require('../middleware/security');
const axios = require('axios');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

/** Base URL of the external llama.cpp server (settings override .env). */
function llamaCppBaseUrl() {
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    const s = getSettings && getSettings();
    const fromSettings = s && typeof s.llamaCppUrl === 'string' && s.llamaCppUrl.trim();
    if (fromSettings) return fromSettings.replace(/\/+$/, '');
  } catch { /* settings not loaded yet */ }
  const fromEnv = (process.env.LLAMA_CPP_URL || '').trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return 'http://127.0.0.1:8080';
}

class LlamaCppService {
  baseUrl() {
    return llamaCppBaseUrl();
  }

  /**
   * List models served by the external llama.cpp server.
   * `GET /v1/models` is the OpenAI-compatible endpoint; older builds expose
   * only `/health` — then we report the single loaded model as "default".
   */
  async getAvailableModels() {
    const base = llamaCppBaseUrl();
    try {
      const res = await axios.get(`${base}/v1/models`, { timeout: 8000 });
      const list = res.data && (res.data.data || res.data.models) || [];
      return list.map((m) => ({
        name: m.id || m.name || 'default',
        displayName: m.id || m.name || 'default',
        provider: 'llamacpp',
        kind: 'chat',
        status: 'available',
        description: 'Remote llama.cpp model',
      }));
    } catch (err) {
      // Fallback: is anything listening at all?
      await axios.get(`${base}/health`, { timeout: 8000 });
      const { getSettings } = require('../routes/settingsRoutes');
      const s = getSettings && getSettings();
      const configured = (s && s.llamaCppModel && s.llamaCppModel.trim()) || 'default';
      return [{
        name: configured,
        displayName: configured,
        provider: 'llamacpp',
        kind: 'chat',
        status: 'available',
        description: 'Remote llama.cpp model (single-model server)',
      }];
    }
  }

  /** Quick connectivity probe used by the UI "test connection" button. */
  async checkConnection(url) {
    const base = String(url || llamaCppBaseUrl()).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) throw new Error('URL must start with http:// or https://');
    try {
      const models = await axios.get(`${base}/v1/models`, { timeout: 8000 });
      const list = models.data && (models.data.data || models.data.models) || [];
      return { ok: true, base, models: list.map((m) => m.id || m.name).filter(Boolean) };
    } catch {
      // /v1/models failed, try /health as fallback
      try {
        const health = await axios.get(`${base}/health`, { timeout: 8000 });
        return { ok: true, base, models: [], health: health.status === 200 ? 'ok' : String(health.status) };
      } catch {
        // Both endpoints failed
        return { ok: false, base, models: [], health: 'failed' };
      }
    }
  }

  /**
   * Generate embeddings using the external llama.cpp server (OpenAI-compatible /v1/embeddings).
   * @param {string[]} texts - Array of texts to embed
   * @param {string} [model] - Optional model name (defaults to configured llamaCppModel)
   * @returns {Promise<number[][]>} Array of embedding vectors
   */
  async embedTexts(texts, model) {
    const base = llamaCppBaseUrl();
    const embedModel = model || (() => {
      try {
        const { getSettings } = require('../routes/settingsRoutes');
        const s = getSettings && getSettings();
        const m = s && s.llamaCppModel && s.llamaCppModel.trim() ? s.llamaCppModel.trim() : 'default';
        // External llama.cpp server uses model names/aliases, not local GGUF file paths
        return /\.gguf$/i.test(m) ? 'default' : m;
      } catch { return 'default'; }
    })();

    if (!Array.isArray(texts) || texts.length === 0) return [];

    log.info(`llamaCppService: embedding ${texts.length} texts via ${base}/v1/embeddings (model=${embedModel})`);

    try {
      const response = await axios.post(
        `${base}/v1/embeddings`,
        { input: texts, model: embedModel },
        { timeout: 60000 }
      );
      const data = response.data;
      if (Array.isArray(data.data) && data.data.length === texts.length) {
        return data.data.map(d => d.embedding).filter(e => Array.isArray(e));
      }
      throw new Error('Unexpected embeddings response shape');
    } catch (err) {
      log.error({ err: err.message, base, model: embedModel }, 'llama.cpp embeddings failed');
      throw err;
    }
  }
}

module.exports = new LlamaCppService();
