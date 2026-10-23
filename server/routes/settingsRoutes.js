const express = require('express');
const router = express.Router();
const path = require('path');
const ollamaService = require('../services/ollamaService');
const llamaCppService = require('../services/llamaCppService');
const llamaServerManager = require('../services/llamaServerManager');
const { get, run } = require('../db/sqlite');
const localModelService = require('../services/localModelService');
const modelCatalog = require('../services/modelCatalog');
const rerankService = require('../services/rerankService');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');

const DEFAULT_SETTINGS = {
  modelName: 'llama2-7b',
  llmProvider: 'auto',
  llamaCppUrl: '',
  llamaCppModel: '',
  llamaCppEmbeddingModel: '',
  llamaCppMode: 'bundled',
  embeddingModel: 'sentence-transformers/all-MiniLM-L6-v2',
  chunkSize: 1000,
  chunkOverlap: 200,
  maxRetrievalResults: 5,
  similarityThreshold: 0.7,
  responseMaxLength: 2000,
  temperature: 0.7,
  topP: 0.95,
  topK: 40,
  minP: 0.05,
  repeatPenalty: 1.1,
  useModelDefaults: true,
  enableStreaming: true,
  enableCaching: true,
  // Semantic cache: a question similar enough to an answered one reuses the
  // answer. The scope is one session + document set, so nothing leaks between
  // documents.
  semanticCacheEnabled: true,
  semanticCacheThreshold: 0.95,
  semanticCacheTtlMinutes: 30,
  // Groundedness check: a second LLM pass that verifies the answer against
  // the retrieved chunks. It costs one more model call, so it is opt-in.
  answerVerification: false,
  answerVerificationMinConfidence: 70,
  // Query decomposition: a complex question is split into sub-questions, each
  // one is retrieved on its own. It costs one more model call.
  queryDecomposition: false,
  // Context expansion: the neighbouring chunks of the same document are added
  // to the context of every source.
  contextExpansion: false,
  contextExpansionWindow: 1,
  // Light Persian stemming in the BM25 keyword search: «کتاب» in the query
  // matches «کتاب‌ها / کتابها / کتابهایی» in the chunks (roadmap 1.5).
  bm25Stemming: false,
  // Contextual enrichment (roadmap 1.4): a short LLM-written context is
  // prepended to every chunk before embedding — ingestion-time only, one
  // batched model call per 8 chunks. Old documents need a reprocess.
  contextualEnrichment: false,
  // Cross-encoder reranker: the top of the hybrid ranking is re-scored against
  // the question by a reranker model behind a llama.cpp server (see
  // services/rerankService.js). Opt-in, failure-tolerant (the RRF order stays).
  rerankEnabled: false,
  rerankUrl: 'http://127.0.0.1:8081',
  rerankModel: 'bge-reranker-v2-m3',
  rerankCandidates: 20,
  rerankMinScore: 0,
  // Custom providers: any endpoint that speaks the OpenAI chat API.
  // Every provider has its own base URL, key and list of models. The keys
  // never leave the server (they are not part of the public settings).
  customProviders: [],
  activeCustomProviderId: '',
  // The proxy of the machine: some providers are only reachable through it.
  // An empty proxyUrl means the address of the environment (HTTPS_PROXY).
  proxyEnabled: true,
  proxyUrl: '',
  // Web search: live results for questions the documents (and the model's
  // training data) cannot answer. The key stays on the server.
  //   tavily     -> key optional (keyless mode), 1k credits/month with a key
  //   brave      -> key required, ~2k free queries/month
  //   searxng    -> an address is required (self-hosted, no quota)
  //   duckduckgo -> nothing required (scrape, may hit a CAPTCHA)
  webSearchProvider: 'tavily',
  webSearchApiKey: '',
  webSearchSearxngUrl: '',
  webSearchMaxResults: 5,
  storageLocation: 'data',
  systemPrompt: 'You are a helpful assistant that answers questions using ONLY the provided document context.\nRules:\n- Answer in the same language as the question.\n- Base your answer strictly on the Context provided. If the context does not contain the answer, say so explicitly.\n- Cite the sources you used with markers like [Source 1], [Source 2].',
  systemPromptRag: 'You are a helpful assistant that answers questions using ONLY the provided document context.\nRules:\n- Answer in the same language as the question.\n- Base your answer strictly on the Context provided. If the context does not contain the answer, say so explicitly.\n- Cite the sources you used with markers like [Source 1], [Source 2].',
  systemPromptNonRag: 'You are a helpful and smart assistant. Answer questions to the best of your ability.',
};

let settings = { ...DEFAULT_SETTINGS };

async function loadSettingsFromDb() {
  try {
    const row = await get(`SELECT settings_json FROM settings WHERE id = 1`);
    if (row && row.settings_json) {
      const parsed = JSON.parse(row.settings_json);
      settings = { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch (e) {
    log.warn({ err: e.message }, 'Failed to load settings from DB, using defaults');
  }
  migrateCustomProviders();
}

/**
 * The custom providers used to be a single entry (base URL + key). They are a
 * list now: an old entry becomes the first provider of the list, so nothing
 * that was configured before is lost.
 */
function migrateCustomProviders() {
  if (!Array.isArray(settings.customProviders)) settings.customProviders = [];
  // The list of the old single provider.
  const legacyBaseUrl = String(settings.customApiBaseUrl || '').trim();
  const legacy = {
    id: providerIdFromUrl(legacyBaseUrl) || 'custom-1',
    name: providerNameFromUrl(legacyBaseUrl) || 'Custom',
    baseUrl: legacyBaseUrl,
    apiKey: String(settings.customApiKey || '').trim(),
    models: Array.isArray(settings.customModelAllowlist) ? settings.customModelAllowlist : [],
  };
  if (!settings.customProviders.length && legacy.baseUrl) {
    settings.customProviders = [legacy];
  }
  if (!settings.activeCustomProviderId && settings.customProviders.length) {
    settings.activeCustomProviderId = settings.customProviders[0].id;
  }
  // The old model name ("custom:<model>") gets the id of the provider.
  const modelName = String(settings.modelName || '');
  if (/^custom\s*:/i.test(modelName) && settings.customProviders.length) {
    const rest = modelName.slice(modelName.indexOf(':') + 1).trim();
    const known = settings.customProviders.some(p => rest.toLowerCase().startsWith(`${p.id.toLowerCase()}:`));
    if (!known) {
      settings.modelName = `custom:${settings.activeCustomProviderId}:${rest}`;
    }
  }
  // The old fields are not used anymore.
  delete settings.customApiBaseUrl;
  delete settings.customApiKey;
  delete settings.customModelName;
  delete settings.customModelAllowlist;
}

/** The id of a provider: the name of the service, e.g. "bynara". */
function providerIdFromUrl(url) {
  try {
    const host = new URL(url).hostname;
    const parts = host.split('.').filter(Boolean);
    // The service is the second name of the domain: "router.bynara.id" -> bynara
    const name = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    return String(name || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  } catch {
    return '';
  }
}

/** A readable name for a provider: the name of the service. */
function providerNameFromUrl(url) {
  try {
    const host = new URL(url).hostname;
    const parts = host.split('.').filter(Boolean);
    const name = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : '';
  } catch {
    return '';
  }
}

/** The providers without their keys: this is what the browser may see. */
function publicCustomProviders() {
  return (settings.customProviders || []).map((p) => ({
    id: p.id,
    name: p.name || p.id,
    baseUrl: p.baseUrl || '',
    models: Array.isArray(p.models) ? p.models : [],
    apiKeySet: !!p.apiKey,
  }));
}

/** The clients of the providers are built again (the proxy may have changed). */
function resetProviderClients() {
  try {
    const { clearCustomClient } = require('../services/llmService');
    clearCustomClient();
  } catch { /* the service is not loaded yet */ }
}

async function saveSettingsToDb() {
  await run(
    `INSERT INTO settings (id, settings_json, updatedAt) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updatedAt = excluded.updatedAt`,
    [JSON.stringify(settings), new Date().toISOString()]
  );
}

// Must be called AFTER initDb() has created the settings table.
async function initSettings() {
  await loadSettingsFromDb();
  await saveSettingsToDb();
  // First run: copy the .env-configured models into the library. The flag keeps
  // a deliberately emptied library empty on the next start.
  if (!settings.modelLibrarySeeded) {
    await modelCatalog.seedDefaults();
    settings.modelLibrarySeeded = true;
    await saveSettingsToDb();
  }
}

function isPromptKey(key) {
  return /prompt/i.test(String(key || '')) || /system\s*(message|instruction)/i.test(String(key || ''));
}

function validateSetting(key, value) {
  switch (key) {
    case 'temperature': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2) {
        return 'temperature must be a number between 0 and 2';
      }
      return null;
    }
    case 'topP': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        return 'topP must be a number between 0 and 1';
      }
      return null;
    }
    case 'topK': {
      if (!Number.isInteger(value) || value < 1 || value > 100) {
        return 'topK must be an integer between 1 and 100';
      }
      return null;
    }
    case 'minP': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        return 'minP must be a number between 0 and 1';
      }
      return null;
    }
    case 'repeatPenalty': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 2) {
        return 'repeatPenalty must be a number between 1 and 2';
      }
      return null;
    }
    case 'useModelDefaults': {
      if (typeof value !== 'boolean') {
        return 'useModelDefaults must be a boolean';
      }
      return null;
    }
    case 'maxRetrievalResults': {
      if (!Number.isInteger(value) || value < 1 || value > 20) {
        return 'maxRetrievalResults must be an integer between 1 and 20';
      }
      return null;
    }
    case 'similarityThreshold': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        return 'similarityThreshold must be a number between 0 and 1';
      }
      return null;
    }
    case 'responseMaxLength': {
      if (!Number.isInteger(value) || value < 100 || value > 16000) {
        return 'responseMaxLength must be an integer between 100 and 16000';
      }
      return null;
    }
    case 'chunkSize': {
      if (!Number.isInteger(value) || value < 100 || value > 8000) {
        return 'chunkSize must be an integer between 100 and 8000';
      }
      return null;
    }
    case 'chunkOverlap': {
      if (!Number.isInteger(value) || value < 0 || value > 2000) {
        return 'chunkOverlap must be an integer between 0 and 2000';
      }
      return null;
    }
    case 'llmProvider': {
      if (typeof value !== 'string' || !['auto', 'local', 'llamacpp', 'ollama', 'openai', 'anthropic', 'custom'].includes(value.toLowerCase())) {
        return "llmProvider must be one of 'auto', 'local', 'llamacpp', 'ollama', 'openai', 'anthropic', 'custom'";
      }
      return null;
    }
    case 'activeCustomProviderId': {
      if (typeof value !== 'string') {
        return 'activeCustomProviderId must be a string';
      }
      return null;
    }
    case 'proxyEnabled': {
      if (typeof value !== 'boolean') {
        return 'proxyEnabled must be a boolean';
      }
      return null;
    }
    case 'proxyUrl': {
      if (typeof value !== 'string') {
        return 'proxyUrl must be a string';
      }
      if (value.trim() && !/^https?:\/\/.+/i.test(value.trim())) {
        return 'proxyUrl must start with http:// or https://';
      }
      return null;
    }
    case 'webSearchProvider': {
      if (typeof value !== 'string' || !['tavily', 'langsearch', 'brave', 'searxng', 'duckduckgo', 'bing', 'googlenews', 'none'].includes(value.toLowerCase())) {
        return "webSearchProvider must be one of 'tavily', 'langsearch', 'brave', 'searxng', 'duckduckgo', 'bing', 'googlenews', 'none'";
      }
      return null;
    }
    case 'webSearchApiKey': {
      if (typeof value !== 'string') {
        return 'webSearchApiKey must be a string';
      }
      return null;
    }
    case 'webSearchSearxngUrl': {
      if (typeof value !== 'string') {
        return 'webSearchSearxngUrl must be a string';
      }
      if (value.trim() && !/^https?:\/\/.+/i.test(value.trim())) {
        return 'webSearchSearxngUrl must start with http:// or https://';
      }
      return null;
    }
    case 'webSearchMaxResults': {
      if (!Number.isInteger(value) || value < 1 || value > 10) {
        return 'webSearchMaxResults must be an integer between 1 and 10';
      }
      return null;
    }
    case 'modelName': {      if (typeof value !== 'string' || value.trim().length === 0) {
        return 'modelName must be a non-empty string';
      }
      return null;
    }
    case 'llamaCppUrl': {
      if (typeof value !== 'string') {
        return 'llamaCppUrl must be a string';
      }
      if (value.trim() && !/^https?:\/\/.+/i.test(value.trim())) {
        return 'llamaCppUrl must start with http:// or https://';
      }
      return null;
    }
    case 'llamaCppMode': {
      if (typeof value !== 'string' || !['bundled', 'external'].includes(value)) {
        return "llamaCppMode must be 'bundled' or 'external'";
      }
      return null;
    }
    case 'llamaCppModel': {
      if (typeof value !== 'string') {
        return 'llamaCppModel must be a string';
      }
      return null;
    }
    case 'llamaCppEmbeddingModel': {
      if (typeof value !== 'string') {
        return 'llamaCppEmbeddingModel must be a string';
      }
      if (value.trim() && /\.gguf$/i.test(value.trim())) {
        return 'llamaCppEmbeddingModel must be a model name served by the external server, not a .gguf file path';
      }
      return null;
    }
    case 'systemPrompt': {
      if (typeof value !== 'string') {
        return 'systemPrompt must be a string';
      }
      if (value.length > 10000) {
        return 'systemPrompt must be at most 10000 characters';
      }
      return null;
    }
    case 'systemPromptRag': {
      if (typeof value !== 'string') {
        return 'systemPromptRag must be a string';
      }
      if (value.length > 10000) {
        return 'systemPromptRag must be at most 10000 characters';
      }
      return null;
    }
    case 'systemPromptNonRag': {
      if (typeof value !== 'string') {
        return 'systemPromptNonRag must be a string';
      }
      if (value.length > 10000) {
        return 'systemPromptNonRag must be at most 10000 characters';
      }
      return null;
    }
    case 'semanticCacheEnabled': {
      if (typeof value !== 'boolean') {
        return 'semanticCacheEnabled must be a boolean';
      }
      return null;
    }
    case 'semanticCacheThreshold': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.5 || value > 1) {
        return 'semanticCacheThreshold must be a number between 0.5 and 1';
      }
      return null;
    }
    case 'semanticCacheTtlMinutes': {
      if (!Number.isInteger(value) || value < 1 || value > 1440) {
        return 'semanticCacheTtlMinutes must be an integer between 1 and 1440';
      }
      return null;
    }
    case 'answerVerification': {
      if (typeof value !== 'boolean') {
        return 'answerVerification must be a boolean';
      }
      return null;
    }
    case 'answerVerificationMinConfidence': {
      if (!Number.isInteger(value) || value < 0 || value > 100) {
        return 'answerVerificationMinConfidence must be an integer between 0 and 100';
      }
      return null;
    }
    case 'queryDecomposition': {
      if (typeof value !== 'boolean') {
        return 'queryDecomposition must be a boolean';
      }
      return null;
    }
    case 'contextExpansion': {
      if (typeof value !== 'boolean') {
        return 'contextExpansion must be a boolean';
      }
      return null;
    }
    case 'contextExpansionWindow': {
      if (!Number.isInteger(value) || value < 0 || value > 3) {
        return 'contextExpansionWindow must be an integer between 0 and 3';
      }
      return null;
    }
    case 'bm25Stemming': {
      if (typeof value !== 'boolean') {
        return 'bm25Stemming must be a boolean';
      }
      return null;
    }
    case 'contextualEnrichment': {
      if (typeof value !== 'boolean') {
        return 'contextualEnrichment must be a boolean';
      }
      return null;
    }
    case 'rerankEnabled': {
      if (typeof value !== 'boolean') {
        return 'rerankEnabled must be a boolean';
      }
      return null;
    }
    case 'rerankUrl': {
      if (typeof value !== 'string') {
        return 'rerankUrl must be a string';
      }
      if (value.trim() && !/^https?:\/\/.+/i.test(value.trim())) {
        return 'rerankUrl must start with http:// or https://';
      }
      return null;
    }
    case 'rerankModel': {
      if (typeof value !== 'string') {
        return 'rerankModel must be a string';
      }
      return null;
    }
    case 'rerankCandidates': {
      if (!Number.isInteger(value) || value < 2 || value > 50) {
        return 'rerankCandidates must be an integer between 2 and 50';
      }
      return null;
    }
    case 'rerankMinScore': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        return 'rerankMinScore must be a number between 0 and 1';
      }
      return null;
    }
    default:
      return null;
  }
}

const getSettings = () => settings;

/**
 * The proxy the server really uses. The field of the settings may be empty
 * while HTTPS_PROXY in the environment is set — that fallback is invisible in
 * the form, so the client is told which address is in effect and where it
 * comes from.
 */
function effectiveProxy() {
  try {
    const { proxySettings } = require('../services/llmService');
    const config = proxySettings();
    if (!config.enabled) return { enabled: false, url: '', source: 'off' };
    const url = String(config.url || '').trim();
    if (!url) return { enabled: false, url: '', source: 'none' };
    return {
      enabled: true,
      // Credentials of the address never leave the server.
      url: url.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:***@'),
      source: String(settings.proxyUrl || '').trim() ? 'setting' : 'env',
    };
  } catch {
    return { enabled: false, url: '', source: 'none' };
  }
}

/** The settings payload clients may see (internal bookkeeping stripped). */
function publicSettings() {
  const { modelLibrarySeeded, webSearchApiKey, ...rest } = settings;
  // The keys of the custom providers are never sent back: the client only
  // learns whether one is set. The web-search key is treated the same way.
  return {
    ...rest,
    webSearchApiKeySet: !!webSearchApiKey,
    // Read-only: which proxy is actually used, and where it comes from.
    proxyEffective: effectiveProxy(),
    customProviders: publicCustomProviders(),
  };
}

// Settings are user-scoped reads; writes require auth to prevent tampering.
router.get('/', authenticate, (req, res) => {
  res.json({ settings: publicSettings() });
});

router.put('/', authenticate, async (req, res) => {
  try {
    const body = req.body || {};
    const incoming = body.settings;
    if (typeof incoming !== 'object' || Array.isArray(incoming) || incoming === null) {
      return res.status(400).json({ success: false, message: 'Invalid settings payload' });
    }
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
      if (!(key in settings) && !isPromptKey(key)) {
        return res.status(400).json({ success: false, message: `Unknown setting: ${key}` });
      }
      if (isPromptKey(key) && value !== null && value !== undefined && typeof value !== 'string') {
        return res.status(400).json({ success: false, message: `${key} must be a string` });
      }
      const current = settings[key];
      if (current !== null && current !== undefined && typeof current !== typeof value) {
        return res.status(400).json({ success: false, message: `Invalid type for ${key}. Expected ${typeof current}` });
      }
      const err = validateSetting(key, value);
      if (err) {
        return res.status(400).json({ success: false, message: err });
      }
    }
    settings = { ...settings, ...incoming };
    // Clearing the stored key is an explicit request, never the side effect of
    // an empty field.
    if (body.clearWebSearchApiKey === true) settings = { ...settings, webSearchApiKey: '' };
    // The clients of the providers keep the proxy they were built with: they
    // have to be built again when the proxy changes.
    if ('proxyEnabled' in incoming || 'proxyUrl' in incoming) resetProviderClients();
    try {
      await saveSettingsToDb();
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
    if (!(key in settings) && !isPromptKey(key)) {
      return res.status(404).json({ success: false, message: 'Setting not found' });
    }
    const { value } = req.body || {};
    if (value === undefined) {
      return res.status(400).json({ success: false, message: 'Missing value in request body' });
    }
    if (isPromptKey(key) && value !== null && value !== undefined && typeof value !== 'string') {
      return res.status(400).json({ success: false, message: `${key} must be a string` });
    }
    const current = settings[key];
    if (current !== null && current !== undefined && typeof current !== typeof value) {
      return res.status(400).json({ success: false, message: `Invalid type for ${key}. Expected ${typeof current}` });
    }
    const err = validateSetting(key, value);
    if (err) {
      return res.status(400).json({ success: false, message: err });
    }
    settings = { ...settings, [key]: value };
    if (key === 'proxyEnabled' || key === 'proxyUrl') resetProviderClients();
    try {
      await saveSettingsToDb();
    } catch (e) {
      log.error({ err: e.message }, 'Failed to persist setting');
      return res.status(500).json({ success: false, message: 'Failed to persist setting' });
    }
    return res.json({ success: true, message: 'Setting updated', settings: publicSettings() });
  } catch (e) {
    return res.status(400).json({ success: false, message: 'Invalid request' });
  }
});

// What is ACTUALLY active right now (respecting settings.modelName overrides)
router.get('/effective', authenticate, (req, res) => {
  try {
    const current = settings.modelName || '';
    const isGguf = /\.(gguf)$/i.test(current.trim());
    res.json({
      chatModel: isGguf && localModelService.fileExistsSafe(current) ? current : localModelService.chatModelPath(),
      embeddingModel: localModelService.embedModelPath(),
      llmProvider: settings.llmProvider,
    });
  } catch (error) {
    log.error({ err: error.message }, 'Error computing effective models');
    res.json({ chatModel: null, embeddingModel: null, llmProvider: settings.llmProvider });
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

/**
 * Unload every model of a router server except the one we are about to load.
 * Only one model stays in the RAM: switching is a single click.
 */
async function freeRouterMemory(base, keep) {
  let models = [];
  try {
    models = await llamaCppService.listServerModels(base);
  } catch (error) {
    log.warn({ err: error.message }, 'Could not read the model list of the llama.cpp server');
    return;
  }
  for (const m of models) {
    if (!['loaded', 'loading'].includes(m.loadState) || m.name === keep) continue;
    try {
      await llamaCppService.unloadModel(m.name, base);
      log.info({ model: m.name }, 'Unloaded the previous llama.cpp model from memory');
      await waitUntilUnloaded(base, m.name);
    } catch (error) {
      log.warn({ err: error.message, model: m.name }, 'Could not unload the previous llama.cpp model');
    }
  }
}

/**
 * The router stops an instance in the background: wait until the model is
 * really gone, otherwise the next load is refused (no free slot).
 */
async function waitUntilUnloaded(base, model, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const models = await llamaCppService.listServerModels(base).catch(() => []);
    const entry = models.find((m) => m.name === model);
    if (!entry || !['loaded', 'loading'].includes(entry.loadState)) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  log.warn({ model }, 'The llama.cpp server still reports the model as loaded');
  return false;
}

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

const samePath = (a, b) =>
  String(a || '').replace(/\//g, '\\').trim().toLowerCase() ===
  String(b || '').replace(/\//g, '\\').trim().toLowerCase();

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
    if (settings.llmProvider !== 'llamacpp') {
      settings = { ...settings, modelName: value };
      await saveSettingsToDb();
    }
    res.json({ success: true, status, settings: publicSettings() });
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

/**
 * The proxy: is a provider reachable through it? The same request is made
 * with and without the proxy for every provider, so the user sees which one
 * needs the proxy.
 */
router.post('/test-proxy', authenticate, async (req, res) => {
  const body = req.body || {};
  const url = String(body.url || '').trim();
  const providers = settings.customProviders || [];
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
    proxyUrl: url || proxyConfig.url,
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

/**
 * The custom providers: a list of endpoints, each with its own key and its
 * own list of models. The keys stay on the server.
 */
router.get('/custom-providers', authenticate, (req, res) => {
  res.json({ success: true, providers: publicCustomProviders(), activeProviderId: settings.activeCustomProviderId || '' });
});

/** Add a provider. The id is generated when it is not given. */
router.post('/custom-providers', authenticate, async (req, res) => {
  const body = req.body || {};
  const baseUrl = String(body.baseUrl || '').trim();
  if (!baseUrl) {
    return res.status(400).json({ success: false, message: 'baseUrl is required' });
  }
  if (!/^https?:\/\/.+/i.test(baseUrl)) {
    return res.status(400).json({ success: false, message: 'baseUrl must start with http:// or https://' });
  }
  const apiKey = String(body.apiKey || '').trim();
  if (!apiKey) {
    return res.status(400).json({ success: false, message: 'apiKey is required' });
  }
  const id = String(body.id || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || `custom-${(settings.customProviders || []).length + 1}`;
  if ((settings.customProviders || []).some(p => p.id === id)) {
    return res.status(409).json({ success: false, message: `A provider with the id "${id}" already exists` });
  }
  const provider = {
    id,
    name: String(body.name || '').trim() || id,
    baseUrl,
    apiKey,
    models: Array.isArray(body.models) ? body.models.filter(m => typeof m === 'string') : [],
  };
  settings.customProviders = [...(settings.customProviders || []), provider];
  if (!settings.activeCustomProviderId) settings.activeCustomProviderId = id;
  await saveSettingsToDb();
  res.json({ success: true, providers: publicCustomProviders(), activeProviderId: settings.activeCustomProviderId });
});

/** Update a provider: its name, its address, its key and its list of models. */
router.put('/custom-providers/:id', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const providers = settings.customProviders || [];
  const provider = providers.find(p => p.id === id);
  if (!provider) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  const body = req.body || {};
  if (body.name !== undefined) provider.name = String(body.name).trim() || provider.id;
  if (body.baseUrl !== undefined) {
    const baseUrl = String(body.baseUrl).trim();
    if (baseUrl && !/^https?:\/\/.+/i.test(baseUrl)) {
      return res.status(400).json({ success: false, message: 'baseUrl must start with http:// or https://' });
    }
    provider.baseUrl = baseUrl;
  }
  // An empty key keeps the stored one: the browser never receives it.
  if (body.apiKey !== undefined && String(body.apiKey).trim()) provider.apiKey = String(body.apiKey).trim();
  if (body.models !== undefined) {
    if (!Array.isArray(body.models) || body.models.some(m => typeof m !== 'string')) {
      return res.status(400).json({ success: false, message: 'models must be an array of strings' });
    }
    provider.models = Array.from(new Set(body.models.map(m => m.trim()).filter(Boolean)));
  }
  await saveSettingsToDb();
  res.json({ success: true, providers: publicCustomProviders(), activeProviderId: settings.activeCustomProviderId });
});

/** Remove a provider. */
router.delete('/custom-providers/:id', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const providers = settings.customProviders || [];
  if (!providers.some(p => p.id === id)) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  settings.customProviders = providers.filter(p => p.id !== id);
  if (settings.activeCustomProviderId === id) {
    settings.activeCustomProviderId = settings.customProviders.length ? settings.customProviders[0].id : '';
  }
  await saveSettingsToDb();
  res.json({ success: true, providers: publicCustomProviders(), activeProviderId: settings.activeCustomProviderId });
});

/** The models a provider serves: the cheapest way to know that it works. */
router.post('/custom-providers/:id/test', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const provider = (settings.customProviders || []).find(p => p.id === id);
  if (!provider) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  try {
    const OpenAI = require('openai');
    const { proxyAgentOptions } = require('../services/llmService');
    const client = new OpenAI({ apiKey: provider.apiKey, baseURL: provider.baseUrl, ...proxyAgentOptions() });
    const models = await client.models.list();
    const ids = (models && models.data ? models.data : []).map(m => m.id).filter(Boolean);
    res.json({ success: true, baseUrl: provider.baseUrl, models: ids, added: provider.models || [] });
  } catch (error) {
    log.warn({ err: error.message }, 'Custom provider test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach the provider' });
  }
});

/** Test an address and a key that are not stored yet (before adding the provider). */
router.post('/custom-providers/test', authenticate, async (req, res) => {
  const body = req.body || {};
  const baseUrl = String(body.baseUrl || '').trim();
  const apiKey = String(body.apiKey || '').trim();
  if (!baseUrl) return res.status(400).json({ success: false, message: 'baseUrl is required' });
  if (!apiKey) return res.status(400).json({ success: false, message: 'apiKey is required' });
  try {
    const OpenAI = require('openai');
    const { proxyAgentOptions } = require('../services/llmService');
    const client = new OpenAI({ apiKey, baseURL: baseUrl, ...proxyAgentOptions() });
    const models = await client.models.list();
    const ids = (models && models.data ? models.data : []).map(m => m.id).filter(Boolean);
    res.json({ success: true, baseUrl, models: ids });
  } catch (error) {
    log.warn({ err: error.message }, 'Custom provider test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach the provider' });
  }
});

/**
 * Activate a model of a custom provider: it becomes the model of the chat.
 * The name of the model carries the id of the provider, so the model of every
 * provider can be used at the same time.
 */
router.post('/custom-providers/:id/activate', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const model = String((req.body || {}).model || '').trim();
  const provider = (settings.customProviders || []).find(p => p.id === id);
  if (!provider) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  if (!model) {
    return res.status(400).json({ success: false, message: 'model is required' });
  }
  settings.activeCustomProviderId = id;
  settings.modelName = `custom:${id}:${model}`;
  settings.llmProvider = 'custom';
  await saveSettingsToDb();
  res.json({ success: true, modelName: settings.modelName, activeProviderId: id });
});

/** Models the user added to the library (plus Ollama, when it happens to run). */
router.get('/models', authenticate, async (req, res) => {
  try {
    const localModels = (await modelCatalog.listModels()).map((m) => ({
      // `name` remains the value the settings store (the full path) so existing
      // selections keep working; the UI renders `displayName`.
      name: m.path,
      path: m.path,
      id: m.id,
      displayName: m.displayName,
      fileName: m.fileName,
      provider: 'local',
      kind: m.kind,
      supportsThinking: m.supportsThinking ?? null,
      size: m.size,
      sizeBytes: m.sizeBytes,
      quantization: m.quantization,
      parameterLabel: m.parameterLabel,
      contextLength: m.contextLength,
      architecture: m.architecture,
      source: m.source,
      status: m.exists ? 'available' : 'missing',
      description: 'In-process GGUF model (no external service)',
    }));

    let ollamaModels = [];
    try {
      ollamaModels = (await ollamaService.getAvailableModels()).map(m => ({ ...m, provider: 'ollama', kind: 'chat' }));
    } catch (error) {
      log.warn({ err: error.message }, 'Ollama not reachable, listing local models only');
    }

    let llamaCppModels = [];
    try {
      llamaCppModels = await llamaCppService.getAvailableModels();
    } catch (error) {
      log.warn({ err: error.message }, 'llama.cpp server not reachable, skipping remote models');
    }

    res.json({ models: [...localModels, ...llamaCppModels, ...ollamaModels] });
  } catch (error) {
    log.error({ err: error.message }, 'Error fetching models');
    res.json({ models: [] });
  }
});

// Test connectivity to an external llama.cpp server (UI button).
router.post('/llamacpp/test', authenticate, async (req, res) => {
  try {
    const url = (req.body || {}).url;
    const result = await llamaCppService.checkConnection(url);
    res.json({ success: true, ...result });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp connection test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach llama.cpp server' });
  }
});

// List models served by a llama.cpp server (the configured one, or ?url=...).
router.get('/llamacpp/models', authenticate, async (req, res) => {
  try {
    const url = (req.query && req.query.url) || '';
    const [props, models] = await Promise.all([
      llamaCppService.getProps(url),
      llamaCppService.listServerModels(url),
    ]);
    res.json({
      success: true,
      base: url ? String(url).replace(/\/+$/, '') : llamaCppService.baseUrl(),
      router: !!props && props.role === 'router',
      maxInstances: props && typeof props.max_instances === 'number' ? props.max_instances : null,
      models,
    });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp models fetch failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach llama.cpp server', models: [] });
  }
});

// Status of the bundled and the external llama.cpp server.
router.get('/llamacpp/status', authenticate, async (req, res) => {
  const bundled = llamaServerManager.status();
  const external = { base: llamaCppService.baseUrl(), reachable: false, router: false, maxInstances: null };
  try {
    const props = await llamaCppService.getProps();
    external.reachable = !!props;
    external.router = !!props && props.role === 'router';
    external.maxInstances = props && typeof props.max_instances === 'number' ? props.max_instances : null;
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp status probe failed');
  }
  res.json({ success: true, bundled, external });
});

/** Make a llama.cpp model the active chat model. */
async function activateLlamaCppModel(model) {
  settings = { ...settings, llamaCppModel: model, modelName: `llamacpp:${model}`, llmProvider: 'llamacpp' };
  await saveSettingsToDb();
  return publicSettings();
}

// Load a model into the memory of a router server (llama.cpp "models/load").
router.post('/llamacpp/load-model', authenticate, async (req, res) => {
  try {
    const { model, url } = req.body || {};
    if (!model || typeof model !== 'string' || !model.trim()) {
      return res.status(400).json({ success: false, message: 'model is required' });
    }
    const name = model.trim();
    if (!(await llamaCppService.isRouter(url))) {
      return res.status(400).json({
        success: false,
        message: 'The server serves a single model. Restart it with another model to switch.',
      });
    }
    // Only one model stays in the memory of the server.
    await freeRouterMemory(url, name);
    await llamaCppService.loadModel(name, url);
    const updated = await activateLlamaCppModel(name);
    return res.json({ success: true, model: name, settings: updated });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp model load failed');
    return res.status(502).json({ success: false, message: error.message || 'Could not load the model' });
  }
});

// Unload a model from the memory of a router server (llama.cpp "models/unload").
router.post('/llamacpp/unload-model', authenticate, async (req, res) => {
  try {
    const { model, url } = req.body || {};
    if (!model || typeof model !== 'string' || !model.trim()) {
      return res.status(400).json({ success: false, message: 'model is required' });
    }
    const name = model.trim();
    if (!(await llamaCppService.isRouter(url))) {
      return res.status(400).json({
        success: false,
        message: 'The server serves a single model and cannot unload it.',
      });
    }
    await llamaCppService.unloadModel(name, url);
    return res.json({ success: true, model: name });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp model unload failed');
    return res.status(502).json({ success: false, message: error.message || 'Could not unload the model' });
  }
});

const sameServer = (a, b) => {
  const norm = (u) => String(u || '').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
};

/**
 * Switch the active model.
 * - A router server loads the model on demand (the previous one leaves RAM).
 * - The bundled server that the app manages is restarted with the new model.
 * - A single-model external server cannot be switched from here.
 */
router.post('/llamacpp/switch-model', authenticate, async (req, res) => {
  try {
    const { model, url } = req.body || {};
    if (!model || typeof model !== 'string' || !model.trim()) {
      return res.status(400).json({ success: false, message: 'model is required' });
    }
    const name = model.trim();
    const target = String(url || llamaCppService.baseUrl()).replace(/\/+$/, '');

    // 1) Router server: load on demand, no restart, the old model leaves RAM.
    if (await llamaCppService.isRouter(target)) {
      // Only one model stays in the memory of the server.
      await freeRouterMemory(target, name);
      await llamaCppService.loadModel(name, target);
      const updated = await activateLlamaCppModel(name);
      return res.json({ success: true, mode: 'router', model: name, settings: updated });
    }

    // 2) The bundled server the app manages: restart it with the new model.
    const bundled = llamaServerManager.status();
    const isPath = /\.gguf$/i.test(name) || /[\\/]/.test(name);
    if (!bundled.reusedExternal && isPath && sameServer(target, bundled.url)) {
      const result = await llamaServerManager.switchModel(name);
      const updated = await activateLlamaCppModel(path.basename(name).replace(/\.gguf$/i, ''));
      return res.json({ success: true, mode: 'bundled', model: name, result, settings: updated });
    }

    // 3) Single-model external server: nothing we can do from here.
    return res.status(400).json({
      success: false,
      message: 'This llama.cpp server serves a single model. Restart it with another model, or start it with --models-dir / --models-preset to switch models at runtime.',
    });
  } catch (error) {
    log.error({ err: error.message }, 'Failed to switch the llama.cpp model');
    return res.status(500).json({ success: false, message: error.message || 'Could not switch the model' });
  }
});

// Switch the bundled llama.cpp server to a different model at runtime.
router.post('/llamacpp/switch-bundled-model', authenticate, async (req, res) => {
  try {
    const modelPath = (req.body || {}).modelPath;
    if (typeof modelPath !== 'string' || !modelPath.trim()) {
      return res.status(400).json({ success: false, message: 'modelPath is required' });
    }
    const result = await llamaServerManager.switchModel(modelPath);
    const updated = await activateLlamaCppModel(path.basename(modelPath).replace(/\.gguf$/i, ''));
    res.json({ success: true, ...result, model: path.basename(modelPath), settings: updated });
  } catch (error) {
    log.error({ err: error.message }, 'Failed to switch bundled llama.cpp model');
    res.status(500).json({ success: false, message: error.message || 'Could not switch model' });
  }
});

// Inspect ONE folder and report the GGUF model(s) inside it.
router.post('/models/discover', authenticate, async (req, res) => {
  try {
    const folderPath = (req.body || {}).folderPath;
    if (typeof folderPath !== 'string' || !folderPath.trim()) {
      return res.status(400).json({ success: false, code: 'EMPTY', message: 'folderPath is required' });
    }
    const result = await modelCatalog.discover(folderPath);
    if (!result.ok) {
      return res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({ success: false, code: result.code, message: result.message });
    }
    return res.json({ success: true, folder: result.folder, depth: result.depth, candidates: result.candidates });
  } catch (error) {
    log.error({ err: error.message }, 'Error discovering models');
    return res.status(500).json({ success: false, message: error.message || 'Could not scan that folder' });
  }
});

// Add a single model to the library.
router.post('/models', authenticate, async (req, res) => {
  try {
    const modelPath = (req.body || {}).path;
    if (!modelPath || typeof modelPath !== 'string' || !modelPath.trim()) {
      return res.status(400).json({ success: false, code: 'EMPTY', message: 'path is required' });
    }
    const result = await modelCatalog.addModel(modelPath);
    if (!result.ok) {
      return res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({ success: false, code: result.code, message: result.message });
    }
    // The bundled llama.cpp server serves the library — pick the new model up.
    await llamaServerManager.refreshPreset().catch(() => []);
    return res.status(201).json({ success: true, model: result.model });
  } catch (error) {
    log.error({ err: error.message }, 'Error adding model');
    return res.status(500).json({ success: false, message: error.message || 'Could not add that model' });
  }
});

// Remove a model from the library. The file itself is never touched.
router.delete('/models/:id', authenticate, async (req, res) => {
  try {
    const result = await modelCatalog.removeModel(req.params.id);
    if (!result.ok) {
      return res.status(404).json({ success: false, message: result.message });
    }
    const removedPath = result.model.path;
    let changed = false;
    if (samePath(settings.modelName, removedPath)) {
      const remaining = (await modelCatalog.listModels()).filter(m => m.kind === 'chat' && m.exists);
      settings.modelName = remaining.length ? remaining[0].path : '';
      changed = true;
    }
    if (samePath(settings.embeddingModel, removedPath)) {
      const remaining = (await modelCatalog.listModels()).filter(m => m.kind === 'embed' && m.exists);
      settings.embeddingModel = remaining.length ? remaining[0].path : '';
      changed = true;
    }
    if (changed) await saveSettingsToDb();
    // Keep the bundled llama.cpp server in sync with the library.
    await llamaServerManager.refreshPreset().catch(() => []);
    return res.json({ success: true, removed: removedPath, settings: publicSettings() });
  } catch (error) {
    log.error({ err: error.message }, 'Error removing model');
    return res.status(500).json({ success: false, message: error.message || 'Could not remove that model' });
  }
});

module.exports = router;
module.exports.getSettings = getSettings;
module.exports.initSettings = initSettings;
module.exports.publicSettingsForTest = publicSettings;
