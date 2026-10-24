import { useState, useEffect, useRef, createContext, useContext } from "react"
import { createChatSession, getChatSessions, deleteChatSession } from "@/api/chat"

export interface Session {
  _id?: string
  id?: string
  name: string
  /** The documents the session retrieves over (server-provided). */
  documents?: Array<{ id: string; name: string }>
}

interface SessionContextValue {
  sessions: Session[]
  activeSessionId: string | null
  setActiveSessionId: (id: string | null) => void
  refreshSessions: () => Promise<void>
  newSession: (documentIds: string[]) => Promise<string | null>
  removeSession: (sessionId: string) => Promise<void>
  registerNewSessionHandler: (fn: () => void) => () => void
  requestNewSession: () => void
}

const SessionContext = createContext<SessionContextValue | null>(null)

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<Session[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const newSessionHandler = useRef<(() => void) | null>(null)

  const registerNewSessionHandler = (fn: () => void) => {
    newSessionHandler.current = fn
    return () => { if (newSessionHandler.current === fn) newSessionHandler.current = null }
  }

  const requestNewSession = () => {
    newSessionHandler.current?.()
  }

  const refreshSessions = async () => {
    try {
      const response = await getChatSessions()
      const list = (response as { sessions?: Session[] }).sessions || []
      setSessions(list)
    } catch {
      setSessions([])
    }
  }

  const newSession = async (documentIds: string[]): Promise<string | null> => {
    try {
      const created = await createChatSession({
        name: `Chat ${new Date().toLocaleString()}`,
        documentIds,
      })
      const newId = (created as { session?: { _id?: string; id?: string } }).session?._id || created.session?.id
      await refreshSessions()
      if (newId) setActiveSessionId(newId)
      return newId || null
    } catch {
      return null
    }
  }

  const removeSession = async (sessionId: string) => {
    try {
      await deleteChatSession(sessionId)
      const list = await getChatSessions()
      const remaining = (list as { sessions?: Session[] }).sessions || []
      setSessions(remaining)
      if (activeSessionId === sessionId) {
        setActiveSessionId(remaining.length > 0 ? (remaining[0]._id || remaining[0].id) || null : null)
      }
    } catch {
      // keep current state on failure
    }
  }

  useEffect(() => {
    refreshSessions()
  }, [])

  return (
    <SessionContext.Provider value={{ sessions, activeSessionId, setActiveSessionId, refreshSessions, newSession, removeSession, registerNewSessionHandler, requestNewSession }}>
      {children}
    </SessionContext.Provider>
  )
}

export function useSessions() {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error("useSessions must be used inside SessionProvider")
  return ctx
}
