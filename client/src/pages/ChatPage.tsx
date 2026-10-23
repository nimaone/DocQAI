import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, Copy, Check, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { ChatComposer } from "@/components/chat/ChatComposer"
import { ChatDocumentPicker, type ChatDocument } from "@/components/chat/ChatDocumentPicker"
import { ChatEmptyState } from "@/components/chat/ChatEmptyState"
import { ChatMessageList, type ChatMessage, type ChatSource } from "@/components/chat/ChatMessageList"
import { ChatModelPicker, type ChatEngine, type ChatModel } from "@/components/chat/ChatModelPicker"
import { DocumentViewer } from "@/components/documents/DocumentViewer"
import { getChatSessionMessages, sendMessageToSession, sendMessageStream, deleteMessagesFrom } from "@/api/chat"
import { getDocuments } from "@/api/documents"
import {
  getSettings, getAvailableModels, getEffectiveModels, getLlamaCppModels, updateSetting,
  getModelStatus, loadModel, unloadModel, switchLlamaCppModel,
  type LlamaCppModel, type ModelStatus,
} from "@/api/settings"
import { useSessions } from "@/context/SessionContext"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"

const PREFS_KEY = "docqai_composer_prefs"
const BUNDLED_URL = "http://127.0.0.1:8080"

interface ComposerPrefs {
  useRag?: boolean
  webSearch?: boolean
  think?: boolean
  stream?: boolean
  docIds?: string[]
}

function basename(path: string) {
  return path.split(/[\\/]/).pop() || path
}

function loadComposerPrefs(): ComposerPrefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")
  } catch {
    return {}
  }
}

function saveComposerPrefs(prefs: Required<ComposerPrefs>) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch { /* storage unavailable */ }
}

export function ChatPage() {
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { sessions, activeSessionId, setActiveSessionId, newSession, registerNewSessionHandler } = useSessions()

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [initialLoading, setInitialLoading] = useState(false)
  const [documents, setDocuments] = useState<ChatDocument[]>([])
  const [selectedDocuments, setSelectedDocuments] = useState<string[]>([])
  const [settings, setSettings] = useState<{
    modelName?: string
    embeddingModel?: string
    llmProvider?: string
    llamaCppMode?: "bundled" | "external"
    llamaCppUrl?: string
  } | null>(null)
  const [effective, setEffective] = useState<{ chatModel?: string | null; embeddingModel?: string | null } | null>(null)
  const [localModels, setLocalModels] = useState<ChatModel[]>([])
  const [ollamaModels, setOllamaModels] = useState<ChatModel[]>([])
  const [serverModels, setServerModels] = useState<LlamaCppModel[]>([])
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null)
  const [switchingModel, setSwitchingModel] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [conversationCopied, setConversationCopied] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const [viewerDocument, setViewerDocument] = useState<ChatDocument | null>(null)
  const [viewerHighlight, setViewerHighlight] = useState<string | undefined>(undefined)
  const [editIndex, setEditIndex] = useState<number | null>(null)

  const savedPrefs = useRef(loadComposerPrefs())
  const [useRag, setUseRag] = useState(savedPrefs.current.useRag ?? true)
  const [webSearch, setWebSearch] = useState(savedPrefs.current.webSearch ?? false)
  const [thinkMode, setThinkMode] = useState(savedPrefs.current.think ?? false)
  const [streamMode, setStreamMode] = useState(savedPrefs.current.stream ?? true)

  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const atBottomRef = useRef(true)
  const selectedDocumentsRef = useRef(selectedDocuments)
  selectedDocumentsRef.current = selectedDocuments
  const streamModeRef = useRef(streamMode)
  streamModeRef.current = streamMode
  const thinkModeRef = useRef(thinkMode)
  thinkModeRef.current = thinkMode
  const useRagRef = useRef(useRag)
  useRagRef.current = useRag
  const webSearchRef = useRef(webSearch)
  webSearchRef.current = webSearch
  const activeSessionRef = useRef<string | null>(activeSessionId)

  useEffect(() => { activeSessionRef.current = activeSessionId }, [activeSessionId])

  useEffect(() => {
    loadDocuments()
    loadSettings()
    loadModelLists()
    loadModelStatus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Persist composer preferences across reloads (toggles + document selection)
  useEffect(() => {
    saveComposerPrefs({ useRag, webSearch, think: thinkMode, stream: streamMode, docIds: selectedDocuments })
  }, [useRag, webSearch, thinkMode, streamMode, selectedDocuments])

  // The llama.cpp server the chat talks to (bundled one or the external URL).
  const llamaCppUrl = useMemo(() => {
    if (settings?.llamaCppMode === "external") return settings.llamaCppUrl?.trim() || ""
    return BUNDLED_URL
  }, [settings?.llamaCppMode, settings?.llamaCppUrl])

  useEffect(() => {
    if (sessions.length > 0 && !activeSessionId) {
      const firstId = sessions[0]._id || sessions[0].id
      if (firstId) setActiveSessionId(firstId)
    }
  }, [sessions, activeSessionId, setActiveSessionId])

  useEffect(() => {
    if (activeSessionId) {
      loadSessionMessages(activeSessionId)
    } else {
      setMessages([])
    }
  }, [activeSessionId])

  useEffect(() => {
    // Markdown tables/code blocks change height after paint, so pin the view twice.
    if (!atBottomRef.current) return
    const frame = requestAnimationFrame(() => scrollToBottom(false))
    const timer = window.setTimeout(() => {
      if (atBottomRef.current) scrollToBottom(false)
    }, 120)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages])

  // ---------------------------------------------------------------- loading

  const loadDocuments = useCallback(async () => {
    try {
      const response = await getDocuments()
      const docs = (response?.documents || []) as ChatDocument[]
      setDocuments(docs)
      const ids = docs.map((doc) => doc._id)
      const saved = savedPrefs.current.docIds
      if (Array.isArray(saved)) {
        setSelectedDocuments(saved.filter((id) => ids.includes(id)))
      } else {
        setSelectedDocuments(ids)
      }
    } catch {
      toast({
        title: t("common.error"),
        description: t("chat.failedToLoadDocuments"),
        variant: "destructive",
      })
    }
  }, [t, toast])

  const loadModelStatus = useCallback(async () => {
    try {
      setModelStatus(await getModelStatus())
    } catch {
      /* the status endpoint is optional */
    }
  }, [])

  const loadServerModels = useCallback(async (url?: string) => {
    try {
      const res = await getLlamaCppModels(url)
      setServerModels(res.success ? res.models || [] : [])
    } catch {
      setServerModels([])
    }
  }, [])

  // The llama.cpp models depend on the configured server (bundled or external).
  useEffect(() => {
    if (!settings) return
    void loadServerModels(llamaCppUrl || undefined)
  }, [settings, llamaCppUrl, loadServerModels])

  const loadSettings = useCallback(async () => {
    try {
      const response = await getSettings()
      setSettings(response.settings)
      try {
        const eff = await getEffectiveModels()
        setEffective({ chatModel: eff.chatModel, embeddingModel: eff.embeddingModel })
      } catch { /* effective endpoint optional */ }
    } catch {
      /* keep the current state */
    }
  }, [])

  const loadModelLists = useCallback(async () => {
    try {
      const res = await getAvailableModels()
      const models = (res.models || []) as ChatModel[]
      setLocalModels(models.filter((m) => m.provider === "local"))
      setOllamaModels(models.filter((m) => m.provider === "ollama"))
    } catch {
      /* the model list is optional */
    }
  }, [])

  const loadSessionMessages = useCallback(async (sessionId: string) => {
    setInitialLoading(true)
    try {
      const response = await getChatSessionMessages(sessionId)
      setMessages((response.messages || []) as ChatMessage[])
      atBottomRef.current = true
    } catch {
      toast({
        title: t("common.error"),
        description: t("chat.failedToLoadHistory"),
        variant: "destructive",
      })
    } finally {
      setInitialLoading(false)
    }
  }, [t, toast])

  // ---------------------------------------------------------------- scrolling

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" })
    atBottomRef.current = true
    setShowJump(false)
  }, [])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    atBottomRef.current = atBottom
    setShowJump(!atBottom)
  }

  // ---------------------------------------------------------------- model

  const engine: ChatEngine = (settings?.llmProvider as ChatEngine) || "auto"

  /** The chat model that is currently configured. */
  const activeModel = settings?.modelName || effective?.chatModel || ""

  /** Does the active model support "thinking"? */
  const thinkSupported = useMemo(() => {
    if (modelStatus?.loaded && modelStatus?.supportsThinking !== undefined && modelStatus?.supportsThinking !== null) {
      return modelStatus.supportsThinking !== false
    }
    const id = activeModel.includes(":") ? activeModel.slice(activeModel.indexOf(":") + 1) : activeModel
    const serverEntry = serverModels.find((m) => m.name === id)
    if (serverEntry?.path) {
      const lib = localModels.find((m) => m.path && serverEntry.path && m.path.toLowerCase() === serverEntry.path.toLowerCase())
      if (lib && typeof lib.supportsThinking === "boolean") return lib.supportsThinking
    }
    const local = localModels.find((m) => m.name === activeModel)
    if (local && typeof local.supportsThinking === "boolean") return local.supportsThinking
    return true
  }, [activeModel, modelStatus, serverModels, localModels])

  const activeModelLabel = useMemo(() => {
    if (!activeModel) return t("chat.selectModel")
    const id = activeModel.includes(":") ? activeModel.slice(activeModel.indexOf(":") + 1) : activeModel
    if (engine === "llamacpp") {
      const entry = serverModels.find((m) => m.name === id)
      return entry?.name || id
    }
    if (engine === "ollama") {
      return ollamaModels.find((m) => m.name === id)?.displayName || id
    }
    const local = localModels.find((m) => m.name === activeModel)
    return local?.displayName || basename(activeModel)
  }, [activeModel, engine, serverModels, ollamaModels, localModels, t])

  const embeddingLabel = useMemo(() => {
    const path = effective?.embeddingModel
    if (!path) return ""
    return localModels.find((m) => m.name === path)?.displayName || basename(path)
  }, [effective?.embeddingModel, localModels])

  /**
   * Activate a model.
   * llama.cpp models are loaded on the server (the previous one leaves the
   * memory), local models are warmed up in-process.
   */
  const applyModel = async (model: string) => {
    if (!model || switchingModel) return
    setSwitchingModel(true)
    try {
      if (model.startsWith("llamacpp:")) {
        const id = model.slice("llamacpp:".length)
        const res = await switchLlamaCppModel(id, llamaCppUrl || undefined)
        if (!res.success) {
          toast({
            title: t("common.error"),
            description: res.message || t("chat.failedToSwitchModel"),
            variant: "destructive",
          })
          return
        }
        await loadServerModels(llamaCppUrl || undefined)
        await loadSettings()
        toast({ title: t("chat.modelChanged"), description: id })
        return
      }

      const isOllama = model.startsWith("ollama:")
      await updateSetting("modelName", model)
      await updateSetting("llmProvider", isOllama ? "ollama" : "local")
      setSettings((prev) => (prev ? { ...prev, modelName: model, llmProvider: isOllama ? "ollama" : "local" } : prev))
      setEffective((prev) => ({ ...prev, chatModel: model }))

      if (!isOllama) {
        // Warm the local model up so the UI can show it loaded (+ its capabilities)
        try {
          const res = await loadModel(model)
          setModelStatus(res.status)
          if (res.status?.supportsThinking === false) setThinkMode(false)
          toast({ title: t("chat.modelChanged"), description: basename(model) })
        } catch {
          await loadModelStatus()
          toast({
            title: t("common.error"),
            description: t("chat.failedToLoadModel"),
            variant: "destructive",
          })
        }
      } else {
        setModelStatus(null)
        toast({ title: t("chat.modelChanged"), description: basename(model) })
      }
    } catch {
      toast({
        title: t("common.error"),
        description: t("chat.failedToSwitchModel"),
        variant: "destructive",
      })
    } finally {
      setSwitchingModel(false)
    }
  }

  const handleUnloadModel = async () => {
    try {
      const res = await unloadModel("chat")
      await loadModelStatus()
      toast({
        title: res.busy ? t("chat.modelUnloadQueued") : t("common.success"),
        description: res.busy ? t("chat.modelUnloadQueuedDescription") : t("chat.modelUnloaded"),
      })
    } catch {
      toast({
        title: t("common.error"),
        description: t("settings.unloadModelFailed"),
        variant: "destructive",
      })
    }
  }

  // ---------------------------------------------------------------- sending

  const toastFallback = () => {
    toast({
      title: t("chat.fallbackWarningTitle"),
      description: t("chat.fallbackWarning"),
      variant: "destructive",
    })
  }

  /** A web search the user asked for and got nothing from must not pass silently. */
  const notifyWebSearch = (info?: { requested?: boolean; results?: number; failed?: boolean } | null) => {
    if (!info?.requested || (info.results ?? 0) > 0) return
    toast({
      title: t("chat.search"),
      description: info.failed ? t("chat.searchFailed") : t("chat.searchNoResults"),
      variant: info.failed ? "destructive" : undefined,
    })
  }

  const sendNonStream = async (
    sessId: string,
    question: string,
    useRag: boolean,
    think: boolean,
    signal: AbortSignal
  ) => {
    const response = await sendMessageToSession(
      sessId,
      { question, useRag, think: think || undefined, webSearch: webSearchRef.current },
      signal,
    )

    // The optimistic user bubble is already rendered; only append the answer.
    setMessages((prev) => {
      const next = prev.filter((m) => !m.streaming)
      // Swap the optimistic bubble for the stored one (it carries the real id,
      // which is needed to edit or delete it later).
      const index = next.findIndex((m) => m.type === "user" && String(m.id || "").startsWith("u_"))
      if (index !== -1 && response.userMessage) {
        next[index] = { ...next[index], ...response.userMessage }
      }
      return [...next, { ...(response.assistantMessage as ChatMessage), cached: !!response.cached }]
    })

    if (response.assistantMessage?.fallback) toastFallback()
    notifyWebSearch(response.webSearch)
  }

  /** Sends a question: creates a session when needed and renders optimistic bubbles. */
  const ask = async (question: string, replaceFrom?: number | null) => {
    const trimmed = question.trim()
    if (!trimmed || loading) return

    setLoading(true)
    const think = thinkModeRef.current && thinkSupported

    try {
      let sessId = activeSessionId
      if (!sessId) {
        const docIds = useRagRef.current ? selectedDocumentsRef.current : []
        // With the web search on, an empty document set is a valid session:
        // the answer is then built from the live results only.
        if (useRagRef.current && docIds.length === 0 && !webSearchRef.current) {
          toast({
            title: t("common.error"),
            description: t("chat.selectAtLeastOneDocument"),
            variant: "destructive",
          })
          return
        }
        sessId = await newSession(docIds)
        if (!sessId) throw new Error("Could not create session")
      }

      // Editing a previous question replaces everything after it
      if (typeof replaceFrom === "number") {
        const edited = messages[replaceFrom]
        setMessages((prev) => prev.slice(0, replaceFrom))
        // The server keeps the old turn as context — remove it there as well.
        const editedId = edited?.id || edited?._id
        if (sessId && editedId) {
          try {
            await deleteMessagesFrom(sessId, editedId)
          } catch {
            // the local view is already correct; a stale server history is not fatal
          }
        }
      }

      setMessages((prev) => [...prev, {
        id: `u_${Date.now()}`,
        type: "user",
        content: trimmed,
        timestamp: new Date().toISOString(),
      }])
      atBottomRef.current = true
      setEditIndex(null)

      const controller = new AbortController()
      abortRef.current = controller

      if (streamModeRef.current) {
        setMessages((prev) => [...prev, {
          id: `s_${Date.now()}`,
          type: "assistant",
          content: "",
          timestamp: new Date().toISOString(),
          streaming: true,
        }])

        const stillHere = () => activeSessionRef.current === sessId
        let streamed = false

        await sendMessageStream(
          sessId,
          { question: trimmed, useRag: useRagRef.current, webSearch: webSearchRef.current, think: think || undefined },
          {
            onDelta: (text) => {
              streamed = true
              if (!stillHere()) return
              setMessages((prev) => {
                const next = [...prev]
                const last = next[next.length - 1]
                if (last && last.streaming) {
                  next[next.length - 1] = { ...last, content: last.content + text }
                }
                return next
              })
            },
            onReasoning: (text) => {
              if (!stillHere()) return
              setMessages((prev) => {
                const next = [...prev]
                const last = next[next.length - 1]
                if (last?.streaming) {
                  next[next.length - 1] = { ...last, reasoning: (last.reasoning || "") + text }
                }
                return next
              })
            },
            onDone: (payload) => {
              const am = (payload.assistantMessage || {}) as ChatMessage
              if (!stillHere()) return
              setMessages((prev) => {
                const next = prev.filter((m) => !m.streaming)
                // Swap the optimistic bubble for the stored one (real id).
                const index = next.findIndex((m) => m.type === "user" && String(m.id || "").startsWith("u_"))
                if (index !== -1 && payload.userMessage) {
                  next[index] = { ...next[index], ...payload.userMessage }
                }
                return [...next, { ...am, fallback: !!(payload.fallback || am?.fallback), cached: !!(payload.cached || am?.cached) }]
              })
              if (payload.fallback) toastFallback()
              notifyWebSearch(payload.webSearch)
            },
            onAbort: () => {
              // Keep whatever arrived before the user pressed stop.
              setMessages((prev) => {
                const next = [...prev]
                const last = next[next.length - 1]
                if (last?.streaming) {
                  if (!last.content.trim() && !last.reasoning) return next.slice(0, -1)
                  next[next.length - 1] = { ...last, streaming: false }
                }
                return next
              })
            },
            onError: (msg) => {
              if (!streamed) {
                // Missed the stream: fall back to a plain round-trip.
                void sendNonStream(sessId!, trimmed, useRagRef.current, think, controller.signal).catch(() => undefined)
                return
              }
              if (!stillHere()) return
              setMessages((prev) => {
                const next = prev.filter((m) => !m.streaming)
                return [...next, {
                  id: `e_${Date.now()}`,
                  type: "assistant",
                  content: t("chat.errorApology"),
                  timestamp: new Date().toISOString(),
                  error: true,
                }]
              })
              toast({
                title: t("common.error"),
                description: msg,
                variant: "destructive",
              })
            },
          },
          controller.signal
        )
      } else {
        await sendNonStream(sessId, trimmed, useRagRef.current, think, controller.signal)
      }
    } catch (error) {
      const aborted = (error as { name?: string })?.name === "AbortError"
      if (!aborted) {
        toast({
          title: t("common.error"),
          description: t("chat.failedToGetResponse"),
          variant: "destructive",
        })
        setMessages((prev) => [...prev.filter((m) => !m.streaming), {
          id: `e_${Date.now()}`,
          type: "assistant",
          content: t("chat.errorApology"),
          timestamp: new Date().toISOString(),
          error: true,
        }])
      }
    } finally {
      abortRef.current = null
      setLoading(false)
    }
  }

  const handleSend = () => {
    const question = input.trim()
    if (!question || loading) return
    setInput("")
    void ask(question, editIndex)
  }

  const stopGeneration = () => abortRef.current?.abort()

  const regenerate = () => {
    if (loading) return
    let lastUserIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].type === "user") { lastUserIndex = i; break }
    }
    if (lastUserIndex === -1) return
    const question = messages[lastUserIndex].content
    setMessages((prev) => prev.slice(0, lastUserIndex))
    void ask(question)
  }

  /** Put the last question back into the composer so it can be edited. */
  const editLastQuestion = () => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].type === "user") {
        editMessage(i)
        return
      }
    }
  }

  /** Put a question back into the composer so it can be edited. */
  const editMessage = (index: number) => {
    const message = messages[index]
    if (!message || message.type !== "user") return
    setInput(message.content)
    setEditIndex(index)
    textareaRef.current?.focus()
  }

  const canEditLast = useMemo(
    () => messages.some((m) => m.type === "user") && !loading,
    [messages, loading]
  )

  const copyMessage = async (message: ChatMessage, key: string) => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600)
    } catch {
      toast({ title: t("common.error"), description: t("chat.copyFailed"), variant: "destructive" })
    }
  }

  /** Copy the whole conversation as markdown. */
  const copyConversation = async () => {
    const text = messages
      .filter((m) => m.content?.trim())
      .map((m) => (m.type === "user" ? `**${t("chat.user")}:** ${m.content}` : `**${t("chat.assistant")}:** ${m.content}`))
      .join("\n\n")
    try {
      await navigator.clipboard.writeText(text)
      setConversationCopied(true)
      window.setTimeout(() => setConversationCopied(false), 1800)
      toast({ title: t("chat.conversationCopied") })
    } catch {
      toast({ title: t("common.error"), description: t("chat.copyFailed"), variant: "destructive" })
    }
  }

  // ---------------------------------------------------------------- sources

  const findDocument = useCallback(
    (name: string) =>
      documents.find((d) => d.name === name) ??
      documents.find((d) => basename(d.name) === basename(name)) ??
      documents.find((d) => d.name.includes(name) || name.includes(d.name)),
    [documents]
  )

  const openSource = (source: ChatSource) => {
    const match = findDocument(source.document)
    if (!match) {
      toast({
        title: t("common.error"),
        description: t("chat.sourceNotFound", { name: source.document }),
        variant: "destructive",
      })
      return
    }
    setViewerHighlight(source.chunk)
    setViewerDocument(match)
  }

  // ---------------------------------------------------------------- session

  const handleNewSession = async () => {
    // Documents are only required when RAG retrieval is enabled and the answer
    // is not allowed to come from the web alone
    const docIds = useRagRef.current ? selectedDocumentsRef.current : []
    if (useRagRef.current && docIds.length === 0 && !webSearchRef.current) {
      toast({
        title: t("common.error"),
        description: t("chat.selectAtLeastOneDocument"),
        variant: "destructive",
      })
      return
    }
    const id = await newSession(docIds)
    if (!id) {
      toast({
        title: t("common.error"),
        description: t("chat.failedToCreateSession"),
        variant: "destructive",
      })
    }
  }

  useEffect(() => registerNewSessionHandler(handleNewSession), [])

  // ---------------------------------------------------------------- render

  if (initialLoading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 w-1/3 rounded bg-muted" />
        <div className="h-96 rounded-lg bg-muted" />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
            {t("chat.aiChatAssistant")}
          </h1>
          <p className="hidden text-muted-foreground sm:block">{t("chat.askQuestionsAboutDocuments")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {messages.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyConversation()}
              className="gap-1.5 text-xs"
            >
              {conversationCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">
                {conversationCopied ? t("chat.copied") : t("chat.copyConversation")}
              </span>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => { void loadSettings(); void loadModelLists(); void loadModelStatus() }}
            className="text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("common.refresh")}</span>
          </Button>
        </div>
      </div>

      <Card className="flex min-h-0 flex-1 flex-col rounded-lg border border-border bg-card">
        <CardContent className="flex min-h-0 flex-1 flex-col p-0">
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={scrollRef}
              onScroll={handleScroll}
              role="log"
              className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
            >
              {messages.length === 0 ? (
                <ChatEmptyState
                  onSuggestion={(text) => { setInput(text); textareaRef.current?.focus() }}
                  modelLabel={activeModelLabel}
                  documentCount={selectedDocuments.length}
                  ragEnabled={useRag}
                />
              ) : (
                <ChatMessageList
                  messages={messages}
                  language={i18n.language}
                  loading={loading}
                  copiedKey={copiedKey}
                  showReasoning={thinkMode}
                  onCopy={copyMessage}
                  onEdit={editMessage}
                  onRegenerate={regenerate}
                  onRetry={(question) => void ask(question)}
                  onOpenSource={openSource}
                  canOpenSource={(name) => !!findDocument(name)}
                />
              )}
            </div>

            {showJump && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => scrollToBottom()}
                  className="pointer-events-auto h-8 gap-1.5 rounded-full text-xs shadow-md"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                  {t("chat.jumpToLatest")}
                </Button>
              </div>
            )}
          </div>

          <ChatComposer
            value={input}
            onChange={setInput}
            onSend={handleSend}
            onStop={stopGeneration}
            onEditLast={editLastQuestion}
            canEditLast={canEditLast}
            loading={loading}
            textareaRef={textareaRef}
            toolbar={
              <div className="flex flex-wrap items-center gap-1.5">
                {useRag && (
                  <ChatDocumentPicker
                    documents={documents}
                    selected={selectedDocuments}
                    onChange={setSelectedDocuments}
                    disabled={documents.length === 0}
                  />
                )}
                <ChatModelPicker
                  engine={engine}
                  activeModel={activeModel}
                  localModels={localModels}
                  ollamaModels={ollamaModels}
                  serverModels={serverModels}
                  loadedPath={modelStatus?.loaded ? modelStatus.modelPath : null}
                  busy={switchingModel}
                  onSelect={(model) => void applyModel(model)}
                  onUnload={modelStatus?.loaded ? () => void handleUnloadModel() : undefined}
                  onOpenSettings={() => navigate("/settings?tab=models")}
                />
              </div>
            }
            useRag={useRag}
            onUseRagChange={setUseRag}
            webSearch={webSearch}
            onWebSearchChange={setWebSearch}
            think={thinkMode}
            onThinkChange={setThinkMode}
            thinkSupported={thinkSupported}
            stream={streamMode}
            onStreamChange={setStreamMode}
            embeddingLabel={embeddingLabel}
            embeddingTitle={effective?.embeddingModel || undefined}
          />
        </CardContent>
      </Card>

      {viewerDocument && (
        <DocumentViewer
          document={viewerDocument}
          highlight={viewerHighlight}
          onClose={() => {
            setViewerDocument(null)
            setViewerHighlight(undefined)
          }}
        />
      )}
    </div>
  )
}
