import api from './api';

// Description: Get system statistics for dashboard
// Endpoint: GET /api/dashboard/stats
// Request: {}
// Response: { stats: { totalDocuments: number, totalQueries: number, modelStatus: string, storageUsed: number, storageTotal: number } }
export const getSystemStats = async () => {
  try {
    const response = await api.get('/dashboard/stats');
    return response.data;
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Get recent documents for dashboard
// Endpoint: GET /api/dashboard/recent-documents
// Request: {}
// Response: { documents: Array<{ _id: string, name: string, uploadedAt: string, status: string, size: number }> }
export const getRecentDocuments = async () => {
  try {
    const response = await api.get('/dashboard/recent-documents');
    return response.data;
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Get recent queries for dashboard
// Endpoint: GET /api/dashboard/recent-queries
// Request: {}
// Response: { queries: Array<{ _id: string, question: string, timestamp: string, responseTime: number }> }
export const getRecentQueries = async () => {
  try {
    const response = await api.get('/dashboard/recent-queries');
    return response.data;
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
  }
}