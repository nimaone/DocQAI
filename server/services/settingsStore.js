/**
 * The settings store: defaults, persistence, migrations and validation.
 *
 * Split out of routes/settingsRoutes so the routes only translate HTTP into
 * store operations. The rest of the app keeps reading the settings through
 * `getSettings()` of routes/settingsRoutes — the router re-exports this
 * module's accessors, so every existing require keeps working.
 */

const { get, run } = require('../db/sqlite');
const modelCatalog = require('./modelCatalog');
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
  // Agentic retrieval loop (roadmap T4): the model itself writes the search
  // queries and reads the chunks in a capped reason-act loop (LangGraph)
  // before the answer is generated. Opt-in; it replaces only the source
  // collection — everything downstream (prompt, citations, groundedness
  // check, cache) is shared with the static pipeline.
  agenticRag: false,
  agenticMaxSteps: 3,
  // Which questions enter the loop: 'adaptive' routes only the plausibly
  // multi-part ones (lexical signals, plus the decomposer verdict when that
  // setting is on — the call is shared, never doubled); 'always' sends every
  // RAG question (pre-router behaviour, kept for A/B).
  agenticRouting: 'adaptive',
  // The last resort of the loop (the corrective stage of CRAG): when it ends
  // without a single piece of evidence, a live web search rescues the answer.
  // Needs the web search service configured (provider, key, ...).
  agenticWebFallback: false,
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

/** The live settings object. Readers see the latest state on every call. */
function getSettings() {
  return settings;
}

/** The `settings = { ...settings, ...patch }` pattern of the routes. */
function updateSettings(patch) {
  settings = { ...settings, ...patch };
  return settings;
}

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
    const { clearCustomClient } = require('./llmService');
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
  // The merge of new defaults and the migrations is persisted only when it
  // really changed the stored JSON — not on every startup.
  const row = await get(`SELECT settings_json FROM settings WHERE id = 1`);
  if (!row || row.settings_json !== JSON.stringify(settings)) {
    await saveSettingsToDb();
  }
  // First run: copy the .env-configured models into the library. The flag keeps
  // a deliberately emptied library empty on the next start.
  if (!settings.modelLibrarySeeded) {
    await modelCatalog.seedDefaults();
    settings.modelLibrarySeeded = true;
    await saveSettingsToDb();
  }
}

function isPromptKey(key) {
  const k = String(key || '');
  // Anchored at the start: "systemPromptFa" or "promptTuning" are prompt keys,
  // "myPromptNote" is not (a loose /prompt/i match let any key through and
  // persisted it in the settings forever).
  return /^system\s*prompt/i.test(k) || /^prompt[\w.-]*$/i.test(k) || /system\s*(message|instruction)/i.test(k);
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
    case 'agenticRag': {
      if (typeof value !== 'boolean') {
        return 'agenticRag must be a boolean';
      }
      return null;
    }
    case 'agenticMaxSteps': {
      if (!Number.isInteger(value) || value < 1 || value > 6) {
        return 'agenticMaxSteps must be an integer between 1 and 6';
      }
      return null;
    }
    case 'agenticRouting': {
      if (typeof value !== 'string' || !['adaptive', 'always'].includes(value)) {
        return "agenticRouting must be 'adaptive' or 'always'";
      }
      return null;
    }
    case 'agenticWebFallback': {
      if (typeof value !== 'boolean') {
        return 'agenticWebFallback must be a boolean';
      }
      return null;
    }
    default: {
      // Unknown prompt-ish keys (see isPromptKey) share the system prompt rules.
      if (isPromptKey(key)) {
        if (typeof value !== 'string') return `${key} must be a string`;
        if (value.length > 10000) return `${key} must be at most 10000 characters`;
      }
      return null;
    }
  }
}

/**
 * A pair that is legal alone but nonsense together: the overlap must stay
 * below the chunk size. The chunker clamps it (db-side nothing breaks), but
 * such a configuration must not be saveable at all.
 */
function validateConsistency(next) {
  if (Number.isInteger(next.chunkSize) && Number.isInteger(next.chunkOverlap)
    && next.chunkOverlap >= next.chunkSize) {
    return 'chunkOverlap must be smaller than chunkSize';
  }
  return null;
}

/**
 * The proxy the server really uses. The field of the settings may be empty
 * while HTTPS_PROXY in the environment is set — that fallback is invisible in
 * the form, so the client is told which address is in effect and where it
 * comes from.
 */
function effectiveProxy() {
  try {
    const { proxySettings } = require('./llmService');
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

module.exports = {
  DEFAULT_SETTINGS,
  getSettings,
  updateSettings,
  saveSettingsToDb,
  initSettings,
  publicSettings,
  validateSetting,
  validateConsistency,
  isPromptKey,
  publicCustomProviders,
  resetProviderClients,
  effectiveProxy,
};
