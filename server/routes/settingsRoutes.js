/**
 * The settings API. The store itself (defaults, persistence, validation)
 * lives in services/settingsStore; the custom-provider, model-library and
 * llama.cpp endpoints live in their own routers mounted below.
 */

const express = require('express');
const router = express.Router();
const localModelService = require('../services/localModelService');
const rerankService = require('../services/rerankService');
const settingsStore = require('../services/settingsStore');
const modelLibraryRoutes = require('./modelLibraryRoutes');
const { samePath } = modelLibraryRoutes;
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');

// Settings are user-scoped reads; writes require auth to prevent tampering.
router.get('/', authenticate, (req, res) => {
  res.json({ settings: settingsStore.publicSettings() });
});

router.put('/', authenticate, async (req, res) => {
  try {
    const body = req.body || {};
    const incoming = body.settings;
    if (typeof incoming !== 'object' || Array.isArray(incoming) || incoming === null) {
      return res.status(400).json({ success: false, message: 'Invalid settings payload' });
    }
    const settings = settingsStore.getSettings();
    for (const [key, value] of Object.entries(incoming)) {
      // A read-only flag of the public settings: it is not a setting.
      if (key === 'customApiKeySet' || key === 'webSearchApiKeySet' || key === 'proxyEffective') continue;
      // The providers have their own endpoints: their keys must not be
      // overwritten by the public list.
      if (key === 'customProviders') continue;
      // The browser never receives the key back, so an empty value must not
      // erase the stored one: clearing it is an explicit request
      // (body.clearWebSearchApiKey).
      if (key === 'webSearchApiKey' && !String(value || '').trim()) {
        delete incoming[key];
        continue;
      }
      if (!(key in settings) && !settingsStore.isPromptKey(key)) {
        return res.status(400).json({ success: false, message: `Unknown setting: ${key}` });
      }
      if (settingsStore.isPromptKey(key) && value !== null && value !== undefined && typeof value !== 'string') {
        return res.status(400).json({ success: false, message: `${key} must be a string` });
      }
      const current = settings[key];
      if (current !== null && current !== undefined && typeof current !== typeof value) {
        return res.status(400).json({ success: false, message: `Invalid type for ${key}. Expected ${typeof current}` });
      }
      const err = settingsStore.validateSetting(key, value);
      if (err) {
        return res.status(400).json({ success: false, message: err });
      }
    }
    // Only checked when the pair itself is touched, so a legacy invalid pair
    // never blocks unrelated writes.
    if ('chunkSize' in incoming || 'chunkOverlap' in incoming) {
      const consistencyError = settingsStore.validateConsistency({ ...settings, ...incoming });
      if (consistencyError) {
        return res.status(400).json({ success: false, message: consistencyError });
      }
    }
    settingsStore.updateSettings(incoming);
    // Clearing the stored key is an explicit request, never the side effect of
    // an empty field.
    if (body.clearWebSearchApiKey === true) settingsStore.updateSettings({ webSearchApiKey: '' });
    // The clients of the providers keep the proxy they were built with: they
    // have to be built again when the proxy changes.
    if ('proxyEnabled' in incoming || 'proxyUrl' in incoming) settingsStore.resetProviderClients();
    try {
      await settingsStore.saveSettingsToDb();
    } catch (e) {
      log.error({ err: e.message }, 'Failed to persist settings');
      return res.status(500).json({ success: false, message: 'Failed to persist settings' });
    }
    res.json({ success: true, message: 'Settings updated successfully' });
  } catch (e) {
    res.status(400).json({ success: false, message: 'Invalid settings payload' });
  }
});

router.patch('/:key', authenticate, async (req, res) => {
  try {
    const key = req.params.key;
    const settings = settingsStore.getSettings();
    if (!(key in settings) && !settingsStore.isPromptKey(key)) {
      return res.status(404).json({ success: false, message: 'Setting not found' });
    }
    // The providers have their own endpoints: a PATCH with the public (keyless)
    // list must not wipe the stored keys (PUT skips the same key).
    if (key === 'customProviders') {
      return res.status(400).json({ success: false, message: 'Use the /custom-providers endpoints to change the providers' });
    }
    const { value } = req.body || {};
    if (value === undefined) {
      return res.status(400).json({ success: false, message: 'Missing value in request body' });
    }
    // The same rule as PUT: an empty value must not erase the stored key
    // (clearing it is an explicit request via PUT body.clearWebSearchApiKey).
    if (key === 'webSearchApiKey' && !String(value || '').trim()) {
      return res.json({ success: true, message: 'Empty key ignored — the stored key is kept', settings: settingsStore.publicSettings() });
    }
    if (settingsStore.isPromptKey(key) && value !== null && value !== undefined && typeof value !== 'string') {
      return res.status(400).json({ success: false, message: `${key} must be a string` });
    }
    const current = settings[key];
    if (current !== null && current !== undefined && typeof current !== typeof value) {
      return res.status(400).json({ success: false, message: `Invalid type for ${key}. Expected ${typeof current}` });
    }
    const err = settingsStore.validateSetting(key, value);
    if (err) {
      return res.status(400).json({ success: false, message: err });
    }
    if (key === 'chunkSize' || key === 'chunkOverlap') {
      const consistencyError = settingsStore.validateConsistency({ ...settings, [key]: value });
      if (consistencyError) {
        return res.status(400).json({ success: false, message: consistencyError });
      }
    }
    settingsStore.updateSettings({ [key]: value });
    if (key === 'proxyEnabled' || key === 'proxyUrl') settingsStore.resetProviderClients();
    try {
      await settingsStore.saveSettingsToDb();
    } catch (e) {
      log.error({ err: e.message }, 'Failed to persist setting');
      return res.status(500).json({ success: false, message: 'Failed to persist setting' });
    }
    return res.json({ success: true, message: 'Setting updated', settings: settingsStore.publicSettings() });
  } catch (e) {
    return res.status(400).json({ success: false, message: 'Invalid request' });
  }
});

// What is ACTUALLY active right now (respecting settings.modelName overrides)
router.get('/effective', authenticate, (req, res) => {
  try {
    const settings = settingsStore.getSettings();
    const current = settings.modelName || '';
    const isGguf = /\.(gguf)$/i.test(current.trim());
    res.json({
      chatModel: isGguf && localModelService.fileExistsSafe(current) ? current : localModelService.chatModelPath(),
      embeddingModel: localModelService.embedModelPath(),
      llmProvider: settings.llmProvider,
    });
  } catch (error) {
    log.error({ err: error.message }, 'Error computing effective models');
    res.json({ chatModel: null, embeddingModel: null, llmProvider: settingsStore.getSettings().llmProvider });
  }
});

// Current in-process chat model state (loaded? supports thinking?)
router.get('/model-status', authenticate, (req, res) => {
  res.json(localModelService.chatModelStatus());
});

// Warm up a specific GGUF model and report its capabilities
router.post('/load-model', authenticate, async (req, res) => {
  try {
    const value = (req.body || {}).value;
    if (!value || typeof value !== 'string') {
      return res.status(400).json({ success: false, message: 'Model path (value) is required' });
    }
    if (!localModelService.fileExistsSafe(value)) {
      return res.status(404).json({ success: false, message: 'Model file not found' });
    }
    const status = await localModelService.preloadChatModel(value);
    if (!status.loaded) {
      return res.status(500).json({ success: false, message: status.error || 'Failed to load model', status });
    }
    res.json({ success: true, status });
  } catch (error) {
    log.error({ err: error.message }, 'Error loading model');
    res.status(500).json({ success: false, message: error.message || 'Failed to load model' });
  }
});

// Unload the in-process model from memory (chat / embedding)
router.post('/unload-model', authenticate, (req, res) => {
  const kind = ((req.body || {}).kind || 'chat').toLowerCase();
  try {
    if (kind === 'embed' || kind === 'embedding') {
      return res.json({ success: true, kind, ...localModelService.unloadEmbedModel() });
    }
    return res.json({ success: true, kind: 'chat', ...localModelService.unloadChatModel() });
  } catch (error) {
    log.error({ err: error.message }, 'Error unloading model');
    res.status(500).json({ success: false, message: error.message || 'Failed to unload model' });
  }
});

/**
 * Switch the in-process model: the model that is in memory now leaves it and
 * the new one is loaded right away — one click in the settings is enough.
 */
router.post('/switch-local-model', authenticate, async (req, res) => {
  try {
    const value = (req.body || {}).value || (req.body || {}).path;
    if (!value || typeof value !== 'string') {
      return res.status(400).json({ success: false, message: 'Model path (value) is required' });
    }
    if (!localModelService.fileExistsSafe(value)) {
      return res.status(404).json({ success: false, message: 'Model file not found' });
    }
    // Free the memory of the model that is loaded now (a running chat keeps it
    // until it is finished).
    const before = localModelService.chatModelStatus();
    if (before.loaded && !samePath(before.modelPath || before.activePath || '', value)) {
      localModelService.unloadChatModel();
    }
    const status = await localModelService.preloadChatModel(value);
    if (!status.loaded) {
      return res.status(500).json({ success: false, message: status.error || 'Failed to load model', status });
    }
    // In the llama.cpp mode the server owns the name of the active model.
    // Picking a model of the local library is picking the local engine: the
    // provider moves with it, so a stale "custom" (or remote) selection can
    // never send the file path to a remote API.
    if (settingsStore.getSettings().llmProvider !== 'llamacpp') {
      settingsStore.updateSettings({ modelName: value, llmProvider: 'local' });
      await settingsStore.saveSettingsToDb();
    }
    res.json({ success: true, status, settings: settingsStore.publicSettings() });
  } catch (error) {
    log.error({ err: error.message }, 'Error switching the local model');
    res.status(500).json({ success: false, message: error.message || 'Failed to switch the model' });
  }
});

/**
 * Test the custom (OpenAI compatible) providers.
 * Without an id the active provider is used; an address and a key can also be
 * given to test a provider that is not stored yet.
 */
router.post('/test-custom-provider', authenticate, async (req, res) => {
  try {
    const { baseUrl, apiKey, providerId } = req.body || {};
    // An unknown id must not silently fall back to another provider (the
    // config of the active one) and report its success as this provider's.
    if (providerId) {
      const known = (settingsStore.getSettings().customProviders || []).some(p => p.id === providerId);
      if (!known) {
        return res.status(404).json({ success: false, message: 'Provider not found' });
      }
    }
    const { customProviderConfig } = require('../services/llmService');
    const configured = customProviderConfig(providerId);

    const url = String(baseUrl || configured.baseUrl || '').trim();
    const key = String(apiKey || configured.apiKey || '').trim();
    if (!url) {
      return res.status(400).json({ success: false, message: 'The base URL of the provider is not set' });
    }
    if (!key) {
      return res.status(400).json({ success: false, message: 'The API key of the provider is not set' });
    }

    // The models endpoint is the cheapest way to know that the URL and the
    // key are right.
    const OpenAI = require('openai');
    const { proxyAgentOptions } = require('../services/llmService');
    const client = new OpenAI({ apiKey: key, baseURL: url, ...proxyAgentOptions() });
    const models = await client.models.list();
    const ids = (models && models.data ? models.data : []).map(m => m.id).filter(Boolean);
    res.json({ success: true, baseUrl: url, models: ids, added: configured.models || [] });
  } catch (error) {
    log.warn({ err: error.message }, 'Custom provider test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach the provider' });
  }
});

/** A proxy agent for one address. */
function buildProxyAgent(url) {
  try {
    const { HttpsProxyAgent } = require('https-proxy-agent');
    const agent = new HttpsProxyAgent(url);
    return { httpAgent: agent, httpsAgent: agent };
  } catch {
    return {};
  }
}

/** The address of a proxy without its credentials (the same mask as effectiveProxy). */
function maskProxy(url) {
  return String(url || '').replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:***@');
}

/**
 * The proxy: is a provider reachable through it? The same request is made
 * with and without the proxy for every provider, so the user sees which one
 * needs the proxy.
 */
router.post('/test-proxy', authenticate, async (req, res) => {
  const body = req.body || {};
  const url = String(body.url || '').trim();
  const providers = settingsStore.getSettings().customProviders || [];
  if (!providers.length) {
    return res.status(400).json({ success: false, message: 'There is no custom provider to test' });
  }
  const OpenAI = require('openai');
  const { proxyAgentOptions, proxySettings } = require('../services/llmService');
  const proxyConfig = proxySettings();

  const attempt = async (provider, withProxy) => {
    const options = { apiKey: provider.apiKey, baseURL: provider.baseUrl };
    if (withProxy) {
      const agentOptions = url ? buildProxyAgent(url) : proxyAgentOptions();
      if (!agentOptions.httpAgent) return { ok: false, message: 'No proxy address' };
      Object.assign(options, agentOptions);
    }
    const started = Date.now();
    try {
      const client = new OpenAI(options);
      const models = await client.models.list();
      const ids = (models && models.data ? models.data : []).length;
      return { ok: true, models: ids, ms: Date.now() - started };
    } catch (error) {
      return { ok: false, message: String(error.message || error).slice(0, 160), ms: Date.now() - started };
    }
  };

  const results = [];
  for (const provider of providers) {
    const withProxy = await attempt(provider, true);
    const withoutProxy = await attempt(provider, false);
    results.push({
      id: provider.id,
      name: provider.name || provider.id,
      withProxy,
      withoutProxy,
      // The proxy is what this provider needs.
      needsProxy: !withoutProxy.ok && withProxy.ok,
    });
  }
  const usable = results.find(r => r.withProxy.ok) || null;
  res.json({
    success: !!usable,
    // The credentials of the address never leave the server.
    proxyUrl: maskProxy(url || proxyConfig.url),
    providers: results,
  });
});

/**
 * Web search: run one real query with the stored configuration (or with the
 * values the user has just typed), so the Settings page can prove that the
 * search works before it is used in a chat.
 */
router.post('/web-search/test', authenticate, async (req, res) => {
  const body = req.body || {};
  const overrides = {};
  if (body.provider) overrides.provider = String(body.provider);
  // An empty field means "use the stored key": the browser never sends it back.
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) overrides.apiKey = body.apiKey.trim();
  if (typeof body.searxngUrl === 'string') overrides.searxngUrl = body.searxngUrl.trim();
  if (body.maxResults !== undefined) overrides.maxResults = Number(body.maxResults);

  const webSearch = require('../services/webSearchService');
  const config = webSearch.readConfig(overrides);
  if (!webSearch.isAvailable(overrides)) {
    // Say what is actually missing for THIS provider: blaming "provider: none"
    // sent the user looking in the wrong place.
    const needsKey = config.provider === 'brave' || config.provider === 'langsearch';
    const message = needsKey
      ? `${config.provider === 'langsearch' ? 'LangSearch' : 'Brave Search'} needs an API key: paste it in the key field of this card, save, then test again`
      : config.provider === 'searxng'
        ? 'The address of the SearXNG instance is missing'
        : 'Web search is turned off (provider: none)';
    return res.status(400).json({ success: false, provider: config.provider, message });
  }

  const query = String(body.query || '').trim() || 'آخرین رئیس جمهور ایران';
  // Which route the request takes: the direct one, or a proxy.
  const proxy = webSearch.activeProxy();
  const viaProxy = proxy ? webSearch.maskProxy(proxy) : null;
  const started = Date.now();
  try {
    // noCache: a test must always be a real request, not a cached result.
    const results = await webSearch.searchWeb(query, { config: overrides, noCache: true });
    const usedProvider = (results && results.provider) || config.provider;
    return res.json({
      success: true,
      provider: usedProvider,
      requestedProvider: config.provider,
      // True when the chosen provider could not be reached and the keyless
      // fallback answered instead.
      fallback: usedProvider !== config.provider,
      query,
      viaProxy,
      ms: Date.now() - started,
      results: results.map(r => ({ title: r.title, url: r.url, snippet: r.snippet.slice(0, 200) })),
    });
  } catch (error) {
    log.warn({ err: error.message, provider: config.provider }, 'Web search test failed');
    return res.status(502).json({
      success: false,
      provider: config.provider,
      query,
      viaProxy,
      ms: Date.now() - started,
      message: webSearch.explainError(error),
    });
  }
});

/**
 * Reranker: score one canned query against two documents, so the Settings
 * page can prove that the llama.cpp rerank server answers — and that the
 * relevant document really wins.
 */
router.post('/rerank/test', authenticate, async (req, res) => {
  const body = req.body || {};
  const overrides = {};
  if (typeof body.url === 'string' && body.url.trim()) overrides.baseUrl = body.url.trim();
  if (typeof body.model === 'string' && body.model.trim()) overrides.model = body.model.trim();

  const query = String(body.query || '').trim() || 'پایتخت ایران کدام شهر است؟';
  const documents = [
    'تهران پایتخت ایران است و بزرگ‌ترین شهر این کشور به شمار می‌رود.',
    'شیراز شهر شعر و ادب ایران است و برای باغ‌های تاریخی‌اش معروف است.',
  ];
  const started = Date.now();
  try {
    const results = await rerankService.rerank(query, documents, { ...overrides, topN: 2 });
    const config = rerankService.readConfig(overrides);
    return res.json({
      success: true,
      query,
      baseUrl: config.baseUrl,
      model: config.model,
      ms: Date.now() - started,
      // The relevant document (index 0) has to be on top.
      bestIndex: results.length ? results[0].index : null,
      results: results.map(r => ({ index: r.index, score: r.score, snippet: documents[r.index].slice(0, 80) })),
    });
  } catch (error) {
    log.warn({ err: error.message }, 'Rerank test failed');
    return res.status(502).json({
      success: false,
      query,
      ms: Date.now() - started,
      message: rerankService.explainError(error),
    });
  }
});

// The heavier endpoint families live in their own files.
router.use('/custom-providers', require('./customProviderRoutes'));
router.use('/llamacpp', require('./llamacppRoutes'));
router.use('/models', modelLibraryRoutes);

// The facade the rest of the app requires: the same names as before the
// split, delegated to the store.
module.exports = router;
module.exports.getSettings = settingsStore.getSettings;
module.exports.initSettings = settingsStore.initSettings;
module.exports.publicSettingsForTest = settingsStore.publicSettings;
module.exports.samePath = samePath;
