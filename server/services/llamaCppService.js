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
      const health = await axios.get(`${base}/health`, { timeout: 8000 });
      return { ok: true, base, models: [], health: health.status === 200 ? 'ok' : String(health.status) };
    }
  }
}

module.exports = new LlamaCppService();
