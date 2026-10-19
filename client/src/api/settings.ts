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
  llmProvider?: "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic"
  llamaCppUrl?: string
  llamaCppMode?: "bundled" | "external"
  llamaCppModel?: string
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
export const getLlamaCppModels = async (): Promise<{
  success: boolean; base?: string; models: ModelEntry[]; message?: string
}> => {
  try {
    const response = await api.get('/settings/llamacpp/models');
    return response.data;
  } catch (error: unknown) {
    const data = (error as { response?: { data?: { message?: string } } })?.response?.data
    const msg = data?.message || (error instanceof Error ? error.message : String(error));
    return { success: false, models: [], message: msg };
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