import api from './api';

type ApiErrorShape = { response?: { status?: number; statusText?: string; data?: { message?: string } } }

/** Axios errors arrive as `unknown`; narrow once instead of casting at every call site. */
const apiError = (error: unknown): ApiErrorShape =>
  typeof error === 'object' && error !== null ? (error as ApiErrorShape) : {}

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
  } catch (error: unknown) {
    console.error('API call failed:', error);
    console.error('Error response:', apiError(error).response);
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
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
  } catch (error: unknown) {
    console.error('Upload failed with error:', error);
    console.error('Error response:', apiError(error).response);
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Get the status of one document (live processing progress)
// Endpoint: GET /api/documents/:id
// Response: { success: boolean, document: { _id: string, status: string, processingProgress: number, chunks: number, errorMessage?: string } }
export const getDocument = async (documentId: string) => {
  try {
    const response = await api.get(`/documents/${documentId}`);
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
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
  } catch (error: unknown) {
    console.error('Delete failed:', error);
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Build a download URL for the original document file
// Endpoint: GET /api/documents/:id/download
export const getDocumentDownloadUrl = (documentId: string) => {
  return `/api/documents/${documentId}/download`;
}

// Description: Download the original file with the JWT attached and save it via the browser.
// window.open() cannot send the Authorization header, so the server would reject it with 401.
export const downloadDocument = async (documentId: string, filename: string) => {
  try {
    const response = await api.get(`/documents/${documentId}/download`, { responseType: 'blob' });
    const disposition = (response.headers['content-disposition'] || '') as string;
    const match = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
    const name = match ? decodeURIComponent(match[1]) : filename;
    const url = URL.createObjectURL(response.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (error: unknown) {
    throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message
      || (error instanceof Error ? error.message : 'Download failed'));
  }
}

// Description: Queue a document for re-processing (extract → chunk → embed)
// Endpoint: POST /api/documents/:id/reprocess
// Response: { success: boolean, message: string, document: { _id: string, status: string } }
export const reprocessDocument = async (documentId: string) => {
  try {
    const response = await api.post(`/documents/${documentId}/reprocess`);
    return response.data;
  } catch (error: unknown) {
    throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message
      || (error instanceof Error ? error.message : 'Reprocess failed'));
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
  } catch (error: unknown) {
    console.error('Get content failed:', error);
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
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
  } catch (error: unknown) {
    console.error('Get chunks failed:', error);
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

export interface DocumentOutlineSection {
  title: string
  level: number
  chunkIndex: number
}

// Description: The structural outline of a document (its table of contents)
// Endpoint: GET /api/documents/:id/outline
// Response: { success: boolean, sections: Array<{ title: string, level: number, chunkIndex: number }> }
// A failure here must never break the viewer: the outline is a navigation aid.
export const getDocumentOutline = async (documentId: string): Promise<DocumentOutlineSection[]> => {
  try {
    const response = await api.get(`/documents/${documentId}/outline`);
    return response.data?.sections || [];
  } catch (error: unknown) {
    console.error('Get outline failed:', error);
    return [];
  }
}

// Description: Check embeddings for a document
// Endpoint: POST /api/documents/:id/embedding-check
// Response: { success: boolean, totalChunks: number, embeddedCount: number, vectorDim: number }
export const checkDocumentEmbedding = async (documentId: string) => {
  try {
    const response = await api.post(`/documents/${documentId}/embedding-check`);
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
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
  } catch (error: unknown) {
    const err = apiError(error);
    console.error(`Failed to create embeddings for document ID: ${documentId}`, {
      status: err.response?.status,
      statusText: err.response?.statusText,
      data: err.response?.data,
      message: error instanceof Error ? error.message : String(error),
    });
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}