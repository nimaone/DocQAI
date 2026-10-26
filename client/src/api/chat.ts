import api from './api';

const BASE = (api as { defaults?: { baseURL?: string } }).defaults?.baseURL || '';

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

// Description: Replace the document scope of a chat session (picker sync)
// Endpoint: PATCH /api/chat-sessions/:id/documents
// Request: { documentIds: string[] }
export const updateChatSessionDocuments = async (sessionId: string, documentIds: string[]) => {
  try {
    const response = await api.patch(`/chat-sessions/${sessionId}/documents`, { documentIds });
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

// Description: Delete a message and everything after it (used when a question is edited)
// Endpoint: DELETE /api/chat-sessions/:id/messages/:messageId
export const deleteMessagesFrom = async (sessionId: string, messageId: string) => {
  try {
    const response = await api.delete(`/chat-sessions/${sessionId}/messages/${messageId}`);
    return response.data as { success: boolean; removed?: number };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Non-streaming send (existing behaviour, used when the Stream toggle is off)
export const sendMessageToSession = async (
  sessionId: string,
  data: { question: string; useRag?: boolean; think?: boolean; webSearch?: boolean },
  signal?: AbortSignal
) => {
  try {
    const response = await api.post(`/chat-sessions/${sessionId}/messages`, data, { signal });
    return response.data;
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error); throw new Error((error as { response?: { data?: { message?: string } } })?.response?.data?.message || msg);
  }
}

// Description: Send a message with streaming response (NDJSON events)
// Events: {type:'user'|'agentStep'|'delta'|'reasoning'|'done'|'error'}

/** One step of the agentic retrieval loop (opt-in): a tool call the model made. */
export interface AgentStep {
  /** 1-based order within the answer. */
  index?: number
  kind: "search" | "read" | "tool" | "stop" | "admit" | "correct" | "fallback" | "web" | "error"
  /** search: the query the model wrote; web: the question asked to the search engine. */
  query?: string
  /** search: how many previews came back. */
  found?: number
  /** web: the live search came up empty or failed. */
  failed?: boolean
  /** read: which chunk was opened. */
  chunkId?: string
  documentName?: string
  chunkIndex?: number
  /** tool: the custom tool name; stop/fallback/admit: why. */
  tool?: string
  observation?: string
  reason?: string
  message?: string
}

export interface StreamCallbacks {
  onDelta?: (text: string) => void
  /** Model thinking block, streamed separately from the answer. */
  onReasoning?: (text: string) => void
  /** Live progress of the agentic retrieval loop, before the first token. */
  onAgentStep?: (step: AgentStep) => void
  onDone?: (payload: {
    assistantMessage: unknown
    fallback?: boolean
    cached?: boolean
    userMessage: unknown
    /** Set when the web search was requested: how many live sources arrived. */
    webSearch?: { requested: boolean; results: number; failed: boolean } | null
  }) => void
  onError?: (message: string) => void
  onAbort?: () => void
}

export async function sendMessageStream(
  sessionId: string,
  data: { question: string; useRag?: boolean; think?: boolean; webSearch?: boolean },
  cb: StreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const token = localStorage.getItem('docqai_token')
  const isAbort = (e: unknown) => (e as { name?: string })?.name === 'AbortError'
  let res: Response
  try {
    res = await fetch(`${BASE}/chat-sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ ...data, stream: true }),
      signal,
    })
  } catch (e) {
    if (isAbort(e)) {
      cb.onAbort?.()
      return
    }
    cb.onError?.(e instanceof Error ? e.message : 'Network error')
    return
  }

  if (!res.ok || !res.body) {
    cb.onError?.(`HTTP ${res.status}`)
    return
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        try {
          const evt = JSON.parse(line)
          if (evt.type === 'delta' && evt.text) cb.onDelta?.(evt.text)
          else if (evt.type === 'reasoning' && evt.text) cb.onReasoning?.(evt.text)
          else if (evt.type === 'agentStep' && evt.step) cb.onAgentStep?.(evt.step)
          else if (evt.type === 'done') cb.onDone?.(evt)
          else if (evt.type === 'error') cb.onError?.(evt.message || 'Stream error')
        } catch {
          // skip malformed line
        }
      }
    }
  } catch (e) {
    if (isAbort(e)) {
      cb.onAbort?.()
      return
    }
    throw e
  } finally {
    reader.releaseLock()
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
    const err = error as { config?: unknown; request?: unknown; response?: { data?: { message?: string } } };
    console.error('Error in sendQuery:', error);
    console.error('Error config:', err.config);
    console.error('Error request:', err.request);
    console.error('Error response:', err.response);
    throw new Error(err.response?.data?.message || (error instanceof Error ? error.message : 'Unknown error occurred'));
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
  /** Model that produced the answer ("provider:model"). */
  model?: string
  /** The answer was served from the semantic cache. */
  cached?: boolean
  /** Generation speed in tokens per second. */
  tokensPerSecond?: number
  /** Number of generated tokens. */
  tokenCount?: number
  /** Thinking block of a thinking-capable model. */
  reasoning?: string
}

export const getChatHistory = async (): Promise<{ messages: HistoryMessage[] }> => {
  // For now, return empty history to avoid mismatch with backend sessions
  return { messages: [] };
}
