import api from './api';

// Description: Get a list of documents
// Endpoint: GET /api/documents
// Request: {}
// Response: { success: boolean, documents: Array<{ _id: string, name: string, type: string, size: number, status: string, uploadedAt: string, processedAt?: string, chunkCount?: number }> }
export const getDocuments = async () => {
  try {
    console.log('Making API call to /api/documents');
    const response = await api.get('/documents');
    console.log('API response received:', response.data);
    return response.data;
  } catch (error: any) {
    console.error('API call failed:', error);
    console.error('Error response:', error.response);
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Upload a new document
// Endpoint: POST /api/documents/upload
// Request: FormData with file
// Response: { success: boolean, message: string, document: { _id: string, name: string, type: string, size: number, status: string } }
export const uploadDocument = async (data: FormData | File, onProgress?: (progress: number) => void) => {
  try {
    const formData = data instanceof FormData ? data : (() => { const fd = new FormData(); fd.append('document', data); return fd; })();
    
    console.log('Uploading document with formData:', {
      hasFile: formData.has('document'),
      fileName: formData.get('document') instanceof File ? (formData.get('document') as File).name : 'Unknown'
    });
    
    const response = await api.post('/documents/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: (progressEvent) => {
        if (!onProgress) return;
        const total = progressEvent.total || 0;
        const loaded = progressEvent.loaded || 0;
        const pct = total ? Math.round((loaded / total) * 100) : 0;
        console.log('Upload progress:', pct + '%');
        onProgress(pct);
      }
    });
    
    console.log('Upload response:', response.data);
    return response.data;
  } catch (error: any) {
    console.error('Upload failed with error:', error);
    console.error('Error response:', error.response);
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Delete a document
// Endpoint: DELETE /api/documents/:id
// Request: {}
// Response: { success: boolean, message: string }
export const deleteDocument = async (documentId: string) => {
  try {
    console.log('Deleting document:', documentId);
    const response = await api.delete(`/documents/${documentId}`);
    console.log('Delete response:', response.data);
    return response.data;
  } catch (error: any) {
    console.error('Delete failed:', error);
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Get document content
// Endpoint: GET /api/documents/:id/content
// Request: {}
// Response: { success: boolean, content: string, document: { _id: string, name: string, type: string } }
export const getDocumentContent = async (documentId: string) => {
  try {
    console.log('Getting document content:', documentId);
    const response = await api.get(`/documents/${documentId}/content`);
    console.log('Content response received');
    return response.data;
  } catch (error: any) {
    console.error('Get content failed:', error);
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Get document chunks
// Endpoint: GET /api/documents/:id/chunks
// Request: {}
// Response: { success: boolean, chunks: Array<{ _id: string, content: string, chunkIndex: number, metadata?: object }> }
export const getDocumentChunks = async (documentId: string) => {
  try {
    console.log('Getting document chunks:', documentId);
    const response = await api.get(`/documents/${documentId}/chunks`);
    console.log('Chunks response received');
    return response.data;
  } catch (error: any) {
    console.error('Get chunks failed:', error);
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Check embeddings for a document
// Endpoint: POST /api/documents/:id/embedding-check
// Response: { success: boolean, totalChunks: number, embeddedCount: number, vectorDim: number }
export const checkDocumentEmbedding = async (documentId: string) => {
  try {
    const response = await api.post(`/documents/${documentId}/embedding-check`);
    return response.data;
  } catch (error: any) {
    throw new Error(error?.response?.data?.message || error.message);
  }
}

// Description: Create embeddings for all chunks of a document
// Endpoint: POST /api/documents/:id/create-embeddings
// Response: { success: boolean, message: string, totalChunks: number, processedChunks: number }
export const createDocumentEmbeddings = async (documentId: string) => {
  try {
    console.log(`Making API call to create embeddings for document ID: ${documentId}`);
    const response = await api.post(`/documents/${documentId}/create-embeddings`);
    console.log(`Successfully created embeddings for document ID: ${documentId}`, response.data);
    return response.data;
  } catch (error: any) {
    console.error(`Failed to create embeddings for document ID: ${documentId}`, {
      status: error.response?.status,
      statusText: error.response?.statusText,
      data: error.response?.data,
      message: error.message
    });
    throw new Error(error?.response?.data?.message || error.message);
  }
}