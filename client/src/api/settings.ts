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
// Response: { models: Array<{ name: string, size: string, status: string, description: string }> }
export const getAvailableModels = async () => {
  try {
    const response = await api.get('/settings/models');
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}