import api from './api';

// Description: Get current settings
// Endpoint: GET /api/settings
// Request: {}
// Response: { settings: { modelName: string, embeddingModel: string, chunkSize: number, chunkOverlap: number, maxRetrievalResults: number, similarityThreshold: number, responseMaxLength: number, temperature: number, enableStreaming: boolean, enableCaching: boolean, storageLocation: string } }
export const getSettings = async () => {
  try {
    const response = await api.get('/settings');
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Update settings
// Endpoint: PUT /api/settings
// Request: { settings: object }
// Response: { success: boolean, message: string }
export interface SettingsPayload {
  modelName?: string
  llmProvider?: "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic" | "custom"
  llamaCppUrl?: string
  llamaCppMode?: "bundled" | "external"
  llamaCppModel?: string
  llamaCppEmbeddingModel?: string
  embeddingModel?: string
  chunkSize?: number
  chunkOverlap?: number
  maxRetrievalResults?: number
  similarityThreshold?: number
  responseMaxLength?: number
  temperature?: number
  topP?: number
  topK?: number
  minP?: number
  repeatPenalty?: number
  useModelDefaults?: boolean
  enableStreaming?: boolean
  enableCaching?: boolean
  activeCustomProviderId?: string
  webSearchProvider?: "tavily" | "langsearch" | "brave" | "searxng" | "duckduckgo" | "bing" | "googlenews" | "none"
  webSearchApiKey?: string
  webSearchSearxngUrl?: string
  webSearchMaxResults?: number
  rerankEnabled?: boolean
  rerankUrl?: string
  rerankModel?: string
  rerankCandidates?: number
  rerankMinScore?: number
  contextExpansion?: boolean
  contextExpansionWindow?: number
  storageLocation?: string
  systemPrompt?: string
  systemPromptRag?: string
  systemPromptNonRag?: string
}

// Description: Update a single setting
// Endpoint: PATCH /api/settings/:key
export const updateSetting = async (key: string, value: unknown) => {
  try {
    const response = await api.patch(`/settings/${key}`, { value });
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

export const updateSettings = async (settings: SettingsPayload) => {
  try {
    const response = await api.put('/settings', { settings });
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Get the models actually active right now (env or settings)
// Endpoint: GET /api/settings/effective
export const getEffectiveModels = async () => {
  try {
    const response = await api.get('/settings/effective');
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Current in-process chat model state (loaded + thinking capability)
// Endpoint: GET /api/settings/model-status
export interface ModelStatus {
  activePath?: string | null
  modelPath?: string | null
  loaded: boolean
  supportsThinking?: boolean | null
  info?: {
    name?: string
    arch?: string | null
    trainContextSize?: number | null
    contextLength?: number | null
  } | null
  error?: string | null
}

export const getModelStatus = async (): Promise<ModelStatus> => {
  try {
    const response = await api.get('/settings/model-status');
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Warm up (load) a GGUF model and return its capabilities
// Endpoint: POST /api/settings/load-model
export const loadModel = async (value: string): Promise<{ success: boolean; status: ModelStatus }> => {
  try {
    const response = await api.post('/settings/load-model', { value });
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Switch the in-process model — the model in memory leaves it and
// the new one is loaded right away (one click, no extra button)
// Endpoint: POST /api/settings/switch-local-model
export const switchLocalModel = async (value: string): Promise<{ success: boolean; status?: ModelStatus; message?: string }> => {
  try {
    const response = await api.post('/settings/switch-local-model', { value });
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, message: msg };
  }
}

// Description: Release a loaded model from memory (chat or embedding)
// Endpoint: POST /api/settings/unload-model
export const unloadModel = async (kind: "chat" | "embed" = "chat"): Promise<{ success: boolean; loaded?: boolean; busy?: boolean; modelPath?: string | null }> => {
  try {
    const response = await api.post('/settings/unload-model', { kind });
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Get available models
// Endpoint: GET /api/settings/models
// Request: {}
// Response: { models: Array<{ name: string, displayName: string, ... }> }
export const getAvailableModels = async () => {
  try {
    const response = await api.get('/settings/models');
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

/** One entry of the model library (a GGUF file the user added). */
export interface ModelEntry {
  /** Selection value — the absolute path (kept stable for settings.modelName). */
  name: string
  path: string
  id?: string
  displayName: string
  fileName?: string
  provider: string
  kind?: 'chat' | 'embed'
  size?: string
  sizeBytes?: number
  quantization?: string | null
  parameterLabel?: string | null
  contextLength?: number | null
  architecture?: string | null
  /** Thinking/reasoning support: heuristic from the file name, or exact value for the loaded model. null = unknown / not applicable. */
  supportsThinking?: boolean | null
  source?: string
  status?: 'available' | 'missing'
  alreadyAdded?: boolean
  error?: string | null
}

/** Error carrying the server's machine-readable code (NOT_FOUND, DRIVE_ROOT, …). */
export class ModelLibraryError extends Error {
  code: string
  constructor(message: string, code = 'ERROR') {
    super(message)
    this.name = 'ModelLibraryError'
    this.code = code
  }
}

const libraryError = (error: unknown): ModelLibraryError => {
  const data = (error as { response?: { data?: { message?: string; code?: string } } })?.response?.data
  const message = data?.message || (error instanceof Error ? error.message : String(error))
  return new ModelLibraryError(message, data?.code || 'ERROR')
}

// Description: Test connectivity to an external llama.cpp server
// Endpoint: POST /api/settings/llamacpp/test
export const testLlamaCppConnection = async (url?: string): Promise<{
  success: boolean; base?: string; models?: string[]; health?: string; message?: string
}> => {
  try {
    const response = await api.post('/settings/llamacpp/test', { url });
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, message: msg };
  }
}

// Description: List models served by the external llama.cpp server
// Endpoint: GET /api/settings/llamacpp/models
export interface LlamaCppModel {
  /** Model id used by the server (router mode) or the model name. */
  name: string
  displayName?: string
  provider: string
  kind?: 'chat' | 'embed'
  /** "available" when loaded, "unloaded" when the server keeps it on disk only. */
  status?: string
  /** Raw llama.cpp state: loaded | unloaded | loading | downloading. */
  loadState?: string
  /** Path of the GGUF file behind the model (router mode). */
  path?: string | null
  description?: string
}

export const getLlamaCppModels = async (url?: string): Promise<{
  success: boolean
  base?: string
  /** True when the server can serve several models (llama.cpp router mode). */
  router?: boolean
  maxInstances?: number | null
  models: LlamaCppModel[]
  message?: string
}> => {
  try {
    const response = await api.get('/settings/llamacpp/models', { params: url ? { url } : undefined });
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, models: [], message: msg };
  }
}

// Description: Load a model into the memory of a router llama.cpp server
// Endpoint: POST /api/settings/llamacpp/load-model
export const loadLlamaCppModel = async (model: string, url?: string): Promise<{
  success: boolean; model?: string; message?: string
}> => {
  try {
    const response = await api.post('/settings/llamacpp/load-model', { model, url });
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, message: msg };
  }
}

// Description: Unload a model from the memory of a router llama.cpp server
// Endpoint: POST /api/settings/llamacpp/unload-model
export const unloadLlamaCppModel = async (model: string, url?: string): Promise<{
  success: boolean; model?: string; message?: string
}> => {
  try {
    const response = await api.post('/settings/llamacpp/unload-model', { model, url });
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, message: msg };
  }
}

// Description: Switch the active model (load on demand, or restart the bundled server)
// Endpoint: POST /api/settings/llamacpp/switch-model
export const switchLlamaCppModel = async (model: string, url?: string): Promise<{
  success: boolean; mode?: string; model?: string; message?: string
}> => {
  try {
    const response = await api.post('/settings/llamacpp/switch-model', { model, url });
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, message: msg };
  }
}

// Description: Status of the bundled and the external llama.cpp server
// Endpoint: GET /api/settings/llamacpp/status
export const getLlamaCppStatus = async (): Promise<{
  success: boolean
  bundled?: { running?: boolean; reusedExternal?: boolean; url?: string; mode?: string; modelsMax?: number }
  external?: { base?: string; reachable?: boolean; router?: boolean; maxInstances?: number | null }
  message?: string
}> => {
  try {
    const response = await api.get('/settings/llamacpp/status');
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, message: msg };
  }
}

// Description: Test the custom (OpenAI compatible) provider
// Endpoint: POST /api/settings/test-custom-provider
/** A custom (OpenAI compatible) provider. The key never leaves the server. */
export interface CustomProvider {
  id: string
  name: string
  baseUrl: string
  models: string[]
  apiKeySet: boolean
}

/** The custom providers and the one that is active. */
export const getCustomProviders = async (): Promise<{
  success: boolean
  providers?: CustomProvider[]
  activeProviderId?: string
  message?: string
}> => {
  try {
    const response = await api.get('/settings/custom-providers')
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** Add a custom provider. */
export const addCustomProvider = async (payload: {
  id?: string
  name: string
  baseUrl: string
  apiKey: string
}): Promise<{ success: boolean; providers?: CustomProvider[]; message?: string }> => {
  try {
    const response = await api.post('/settings/custom-providers', payload)
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** Update a custom provider (the name, the address, the key, the models). */
export const updateCustomProvider = async (id: string, payload: {
  name?: string
  baseUrl?: string
  apiKey?: string
  models?: string[]
}): Promise<{ success: boolean; providers?: CustomProvider[]; message?: string }> => {
  try {
    const response = await api.put(`/settings/custom-providers/${encodeURIComponent(id)}`, payload)
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** Remove a custom provider. */
export const removeCustomProvider = async (id: string): Promise<{
  success: boolean
  providers?: CustomProvider[]
  /** When the active provider was removed, the id of the next one. */
  activeProviderId?: string
  message?: string
}> => {
  try {
    const response = await api.delete(`/settings/custom-providers/${encodeURIComponent(id)}`)
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** The models a provider serves (the cheapest way to know that it works). */
export const testCustomProviderById = async (id: string): Promise<{
  success: boolean
  models?: string[]
  added?: string[]
  message?: string
}> => {
  try {
    const response = await api.post(`/settings/custom-providers/${encodeURIComponent(id)}/test`, {})
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** Test an address and a key that are not stored yet. */
export const testCustomProvider = async (payload?: { baseUrl?: string; apiKey?: string }): Promise<{
  success: boolean
  baseUrl?: string
  models?: string[]
  added?: string[]
  message?: string
}> => {
  try {
    const response = await api.post('/settings/test-custom-provider', payload || {})
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

export type ProxyTestResult = {
  ok: boolean
  models?: number
  message?: string
  ms?: number
}

/** Is a provider reachable through the proxy? The test runs with and without it. */
export const testProxySettings = async (url?: string): Promise<{
  success: boolean
  proxyUrl?: string
  providers?: {
    id: string
    name: string
    withProxy: ProxyTestResult
    withoutProxy: ProxyTestResult
    needsProxy: boolean
  }[]
  message?: string
}> => {
  try {
    const response = await api.post('/settings/test-proxy', { url })
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** One result of the Test button of the web-search settings. */
export interface WebSearchTestResult {
  success: boolean
  provider?: string
  requestedProvider?: string
  /** True when the chosen provider was unreachable and the keyless fallback answered. */
  fallback?: boolean
  query?: string
  /** The proxy the request went through, or null for a direct request. */
  viaProxy?: string | null
  ms?: number
  results?: { title: string; url: string; snippet: string }[]
  message?: string
}

/**
 * Run one real web search with the stored configuration, or with the values the
 * user has just typed (so the settings can be proven before they are saved).
 */
export const testWebSearch = async (payload?: {
  provider?: string
  apiKey?: string
  searxngUrl?: string
  maxResults?: number
  query?: string
}): Promise<WebSearchTestResult> => {
  try {
    const response = await api.post('/settings/web-search/test', payload || {})
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const raw = error instanceof Error ? error.message : String(error)
    // "Network Error" here means the browser could not reach this app's own API,
    // which is a different problem from the search service being blocked.
    const message = data?.message || (raw === 'Network Error'
      ? 'The app could not reach its own API (Network Error). Is the backend still running?'
      : raw)
    return { success: false, message }
  }
}

/** One result of the Test button of the reranker settings. */
export interface RerankTestResult {
  success: boolean
  query?: string
  baseUrl?: string
  model?: string
  ms?: number
  /** The document the reranker put first (0 = the relevant one). */
  bestIndex?: number | null
  results?: { index: number; score: number; snippet: string }[]
  message?: string
}

/**
 * Score one canned question against two documents with the reranker server —
 * proves the endpoint answers AND that the relevant document wins.
 */
export const testRerank = async (payload?: {
  url?: string
  model?: string
  query?: string
}): Promise<RerankTestResult> => {
  try {
    const response = await api.post('/settings/rerank/test', payload || {})
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const raw = error instanceof Error ? error.message : String(error)
    const message = data?.message || (raw === 'Network Error'
      ? 'The app could not reach its own API (Network Error). Is the backend still running?'
      : raw)
    return { success: false, message }
  }
}

/** Forget the stored web-search key: the browser never receives it back. */
export const clearWebSearchApiKey = async (): Promise<{ success: boolean; message?: string }> => {
  try {
    const response = await api.put('/settings', { settings: {}, clearWebSearchApiKey: true })
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

/** Make a model of a custom provider the model of the chat (saved on the server). */
export const activateCustomProviderModel = async (providerId: string, model: string): Promise<{
  success: boolean
  modelName?: string
  message?: string
}> => {
  try {
    const response = await api.post(
      `/settings/custom-providers/${encodeURIComponent(providerId)}/activate`,
      { model },
    )
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    return { success: false, message: data?.message || (error instanceof Error ? error.message : String(error)) }
  }
}

// Description: Look inside one folder for .gguf files
// Endpoint: POST /api/settings/models/discover
export const discoverModels = async (folderPath: string): Promise<{ success: boolean; folder: string; depth: number; candidates: ModelEntry[] }> => {
  try {
    const response = await api.post('/settings/models/discover', { folderPath })
    return response.data
  } catch (error: unknown) {
    throw libraryError(error)
  }
}

// Description: Add one GGUF file to the model library
// Endpoint: POST /api/settings/models
export const addModelToLibrary = async (path: string): Promise<{ success: boolean; model: ModelEntry }> => {
  try {
    const response = await api.post('/settings/models', { path })
    return response.data
  } catch (error: unknown) {
    throw libraryError(error)
  }
}

// Description: Remove a model from the library (the file on disk is untouched)
// Endpoint: DELETE /api/settings/models/:id
export const removeModelFromLibrary = async (id: string): Promise<{
  success: boolean
  removed: string
  settings?: { modelName?: string; embeddingModel?: string }
}> => {
  try {
    const response = await api.delete(`/settings/models/${encodeURIComponent(id)}`)
    return response.data
  } catch (error: unknown) {
    throw libraryError(error)
  }
}

// Description: Switch the bundled llama.cpp server to a different model at runtime
// Endpoint: POST /api/settings/llamacpp/switch-bundled-model
export const switchBundledLlamaCppModel = async (modelPath: string): Promise<{
  success: boolean
  started?: boolean
  reused?: boolean
  base?: string
  model?: string
  message?: string
}> => {
  try {
    const response = await api.post('/settings/llamacpp/switch-bundled-model', { modelPath })
    return response.data
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error))
    return { success: false, message: msg }
  }
}