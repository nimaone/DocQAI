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
  llmProvider?: "auto" | "local" | "ollama" | "openai" | "anthropic"
  embeddingModel?: string
  chunkSize?: number
  chunkOverlap?: number
  maxRetrievalResults?: number
  similarityThreshold?: number
  responseMaxLength?: number
  temperature?: number
  enableStreaming?: boolean
  enableCaching?: boolean
  storageLocation?: string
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