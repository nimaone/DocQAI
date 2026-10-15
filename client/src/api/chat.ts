import api from './api';

// Description: Create a new chat session
// Endpoint: POST /api/chat-sessions
// Request: { name: string, documentIds: string[] }
// Response: { success: boolean, message: string, session: { _id: string, name: string, documents: Array<{ _id: string, name: string }>, lastMessage: string, lastMessageAt: string, messageCount: number } }
export const createChatSession = async (data: { name: string; documentIds: string[] }) => {
  try {
    const response = await api.post('/chat-sessions', data);
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Get all chat sessions
// Endpoint: GET /api/chat-sessions
// Request: {}
// Response: { success: boolean, sessions: Array<{ _id: string, name: string, documents: Array<{ _id: string, name: string }>, lastMessage: string, lastMessageAt: string, messageCount: number }> }
export const getChatSessions = async () => {
  try {
    const response = await api.get('/chat-sessions');
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Delete a chat session
// Endpoint: DELETE /api/chat-sessions/:id
// Request: {}
// Response: { success: boolean, message: string }
export const deleteChatSession = async (sessionId: string) => {
  try {
    const response = await api.delete(`/chat-sessions/${sessionId}`);
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Get messages in a chat session
// Endpoint: GET /api/chat-sessions/:id/messages
// Request: {}
// Response: { success: boolean, messages: Array<{ _id: string, type: string, content: string, timestamp: string, sources?: Array, responseTime?: number }> }
export const getChatSessionMessages = async (sessionId: string) => {
  try {
    const response = await api.get(`/chat-sessions/${sessionId}/messages`);
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Send a message in a chat session
// Endpoint: POST /api/chat-sessions/:id/messages
// Request: { question: string, useRag?: boolean }
// Response: { success: boolean, userMessage: object, assistantMessage: object }
export const sendMessageToSession = async (sessionId: string, data: { question: string, useRag?: boolean }) => {
  try {
    const response = await api.post(`/chat-sessions/${sessionId}/messages`, data);
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Legacy functions for backward compatibility (keeping the old mocked implementations for now)

// Description: Send a query to the AI
// Endpoint: POST /api/chat-sessions/query
// Request: { question: string, documentIds?: string[], useRag?: boolean }
// Response: { answer: string, sources: Array<{ document: string, page?: number, chunk: string, relevance: number }>, responseTime: number }
export const sendQuery = async (data: { question: string, documentIds?: string[], useRag?: boolean }) => {
  try {
    console.log('Sending query to /chat-sessions/query with data:', data);
    const response = await api.post('/chat-sessions/query', data);
    console.log('Received response from /chat-sessions/query:', response);
    return response.data;
  } catch (error: unknown) {
    console.error('Error in sendQuery:', error);
    console.error('Error config:', error.config);
    console.error('Error request:', error.request);
    console.error('Error response:', error.response);
    throw new Error(error?.response?.data?.message || error.message || 'Unknown error occurred');
  }
}

// Description: Get chat history
// Endpoint: GET /api/chat/history
// Request: {}
// Response: { messages: Array<{ _id: string, type: string, content: string, timestamp: string, sources?: Array, responseTime?: number }> }
export interface HistoryMessage {
  _id: string
  type: "user" | "assistant"
  content: string
  timestamp: string
  sources?: Array<{
    document: string
    page?: number | null
    chunk: string
    relevance: number
  }>
  responseTime?: number
}

export const getChatHistory = async (): Promise<{ messages: HistoryMessage[] }> => {
  // For now, return empty history to avoid mismatch with backend sessions
  return { messages: [] };
}