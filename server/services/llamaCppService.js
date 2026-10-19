const { log } = require('../middleware/security');
const axios = require('axios');
const path = require('path');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

/** Pull the model path out of the router preset text of a `/models` entry. */
function modelPathFromPreset(preset) {
  if (typeof preset !== 'string') return null;
  const match = preset.match(/^\s*model\s*=\s*(.+)$/m);
  return match ? match[1].trim() : null;
}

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

/** Normalise a server address (falls back to the configured one). */
function resolveBase(url) {
  const raw = String(url || '').trim();
  return (raw || llamaCppBaseUrl()).replace(/\/+$/, '');
}

/** Wait a bit (ms). */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class LlamaCppService {
  baseUrl() {
    return llamaCppBaseUrl();
  }

  /** Current settings (empty object when settings are not loaded yet). */
  settings() {
    try {
      const { getSettings } = require('../routes/settingsRoutes');
      const s = getSettings && getSettings();
      return s && typeof s === 'object' ? s : {};
    } catch { return {}; }
  }

  /**
   * List models served by the external llama.cpp server.
   * `GET /v1/models` is the OpenAI-compatible endpoint; older builds expose
   * only `/health` — then we report the single loaded model as "default".
   */
  async getAvailableModels(base) {
    const url = resolveBase(base);
    try {
      const res = await axios.get(`${url}/v1/models`, { timeout: 8000 });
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
      const health = await axios.get(`${url}/health`, {
        timeout: 8000,
        validateStatus: () => true,
      });
      if (health.status !== 200) throw err;
      const s = this.settings();
      const configured = (s.llamaCppModel && s.llamaCppModel.trim()) || 'default';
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
        const health = await axios.get(`${base}/health`, {
          timeout: 8000,
          validateStatus: () => true,
        });
        if (health.status !== 200) {
          return { ok: false, base, models: [], health: `http_${health.status}` };
        }
        // llama.cpp reports {"status":"ok"} when the model is loaded and
        // {"status":"loading model"} (HTTP 503) while it is still loading.
        const body = health.data;
        const reported = body && typeof body === 'object' && typeof body.status === 'string'
          ? body.status.trim()
          : null;
        if (reported && reported.toLowerCase() !== 'ok') {
          return { ok: false, base, models: [], health: reported };
        }
        return { ok: true, base, models: [], health: reported || 'ok' };
      } catch {
        // Both endpoints failed
        return { ok: false, base, models: [], health: 'failed' };
      }
    }
  }

  /**
   * Server properties (llama.cpp `/props`).
   * `role: "router"` means the server can serve several models and load them
   * on demand; anything else is a single-model server.
   */
  async getProps(base) {
    const url = resolveBase(base);
    try {
      const res = await axios.get(`${url}/props`, { timeout: 8000, validateStatus: () => true });
      if (res.status !== 200 || !res.data || typeof res.data !== 'object') return null;
      return res.data;
    } catch {
      return null;
    }
  }

  /** True when the server runs in llama.cpp router (multi-model) mode. */
  async isRouter(base) {
    const props = await this.getProps(base);
    return !!props && props.role === 'router';
  }

  /**
   * Models the server knows about, with their load state.
   * Router servers expose `GET /models` with a status per model; a plain
   * server only serves one model and is reported as a single entry.
   */
  async listServerModels(base) {
    const url = resolveBase(base);
    try {
      const res = await axios.get(`${url}/models`, { timeout: 8000, validateStatus: () => true });
      if (res.status === 200 && res.data && Array.isArray(res.data.data)) {
        return res.data.data.map((m) => {
          const status = m.status && typeof m.status === 'object' ? m.status.value : (m.status || null);
          const preset = (m.status && typeof m.status === 'object' && m.status.preset) || m.preset;
          return {
            name: m.id || m.name || 'default',
            displayName: m.id || m.name || 'default',
            provider: 'llamacpp',
            kind: 'chat',
            status: status === 'loaded' ? 'available' : 'unloaded',
            loadState: status || 'unloaded',
            path: modelPathFromPreset(preset) || null,
            description: `Router model (${status || 'unloaded'})`,
          };
        });
      }
    } catch {
      // fall through to the OpenAI-compatible listing
    }

    const legacy = await this.getAvailableModels(base);
    return legacy.map((m) => ({ ...m, loadState: 'loaded', status: 'available' }));
  }

  /** Load a model into memory (router servers only). */
  async loadModel(model, base) {
    const url = resolveBase(base);
    let lastError = null;
    // The router frees the slot of the previous model in the background: a load
    // that comes too early is refused, so we wait and try again.
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await axios.post(
        `${url}/models/load`,
        { model },
        { timeout: 300000, validateStatus: () => true }
      );
      if (res.status === 200) return res.data;
      if (res.status === 400) {
        // The server refuses a model that is already in memory — that is not an error.
        const models = await this.listServerModels(url).catch(() => []);
        const entry = models.find((m) => m.name === model);
        if (entry && entry.loadState === 'loaded') return { success: true, alreadyLoaded: true };
      }
      lastError = new Error(`The server refused to load "${model}" (HTTP ${res.status})`);
      if (res.status === 500 || res.status === 503 || res.status === 429) {
        await delay(800 * (attempt + 1));
        continue;
      }
      break;
    }
    throw lastError || new Error(`Could not load "${model}"`);
  }

  /** Unload a model from memory (router servers only). */
  async unloadModel(model, base) {
    const url = resolveBase(base);
    const res = await axios.post(
      `${url}/models/unload`,
      { model },
      { timeout: 60000, validateStatus: () => true }
    );
    if (res.status !== 200) {
      throw new Error(`The server refused to unload "${model}" (HTTP ${res.status})`);
    }
    return res.data;
  }

  /**
   * Generate embeddings using the external llama.cpp server (OpenAI-compatible /v1/embeddings).
   * @param {string[]} texts - Array of texts to embed
   * @param {string} [model] - Optional model name (defaults to the configured embedding model)
   * @returns {Promise<number[][]>} Array of embedding vectors
   */
  async embedTexts(texts, model) {
    const base = llamaCppBaseUrl();
    const embedModel = model || this.embeddingModelName();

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

  /**
   * Name of the embedding model served by the external llama.cpp server.
   * Falls back to the chat model when no dedicated embedding model is set.
   */
  embeddingModelName() {
    const s = this.settings();
    const configured = (s.llamaCppEmbeddingModel && s.llamaCppEmbeddingModel.trim())
      || (s.llamaCppModel && s.llamaCppModel.trim())
      || 'default';
    // External llama.cpp server uses model names/aliases, not local GGUF file paths
    return /\.gguf$/i.test(configured) ? 'default' : configured;
  }

  /**
   * The model name to put in a request.
   * A router server only knows its own model ids, so "default" (or a local
   * GGUF path) is replaced by the configured model or by the first model the
   * server offers.
   */
  async resolveModelName(model) {
    const name = String(model || '').trim();
    if (name && name !== 'default' && !/\.gguf$/i.test(name)) return name;

    const s = this.settings();
    const configured = (s.llamaCppModel && s.llamaCppModel.trim()) || '';
    if (configured && configured !== 'default') {
      // A GGUF path becomes the router id (the file name without extension)
      return /\.gguf$/i.test(configured)
        ? path.basename(configured).replace(/\.gguf$/i, '')
        : configured;
    }

    try {
      const models = await this.listServerModels();
      const loaded = models.find((m) => m.loadState === 'loaded');
      if (loaded) return loaded.name;
      // The model configured for the bundled server wins over an arbitrary one
      const envModel = (process.env.LLAMA_SERVER_MODEL || '').trim();
      if (envModel) {
        const id = path.basename(envModel).replace(/\.gguf$/i, '');
        if (models.some((m) => m.name === id)) return id;
      }
      const first = models[0];
      if (first) return first.name;
    } catch (err) {
      log.warn({ err: err.message }, 'Could not list the llama.cpp models');
    }
    return 'default';
  }
}

module.exports = new LlamaCppService();
