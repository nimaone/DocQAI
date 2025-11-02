import api from './api';

// Description: Get current settings
// Endpoint: GET /api/settings
// Request: {}
// Response: { settings: { modelName: string, embeddingModel: string, chunkSize: number, chunkOverlap: number, maxRetrievalResults: number, similarityThreshold: number, responseMaxLength: number, temperature: number, enableStreaming: boolean, enableCaching: boolean, storageLocation: string } }
export const getSettings = async () => {
  try {
    const response = await api.get('/settings');
    return response.data;
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Update settings
// Endpoint: PUT /api/settings
// Request: { settings: object }
// Response: { success: boolean, message: string }
export const updateSettings = async (settings: any) => {
  try {
    const response = await api.put('/settings', { settings });
    return response.data;
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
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
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
  }
}