import { useState, useEffect, useRef } from "react"
import {
  Send, Bot, User, FileText, Clock, Zap, Brain, Database, AlertTriangle,
  Paperclip, Loader2, Power, Copy, Check, RotateCcw, Square, ArrowDown, Plus,
} from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MarkdownText } from "@/components/chat/MarkdownText"
import { ReasoningBlock } from "@/components/chat/ReasoningBlock"
import { DocumentViewer } from "@/components/documents/DocumentViewer"
import { getChatSessionMessages, sendMessageToSession, sendMessageStream } from "@/api/chat"
import { getDocuments } from "@/api/documents"
import { getSettings, getAvailableModels, getEffectiveModels, getLlamaCppModels, updateSetting, getModelStatus, loadModel, unloadModel, type ModelStatus } from "@/api/settings"
import { useSessions } from "@/context/SessionContext"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import { useNavigate } from "react-router-dom"
import { formatNumber, formatTime as formatClock } from "@/lib/format"

interface Document {
  _id: string
  name: string
  type: string
  size: number
  status: "processing" | "processed" | "error"
  uploadedAt: string
  processingProgress?: number
  chunks?: number
  errorMessage?: string
}

type Source = { document: string; page?: number | null; chunk: string; relevance: number }

interface ChatMessage {
  id?: string
  _id?: string
  type: "user" | "assistant"
  content: string
  timestamp: string
  sources?: Source[]
  responseTime?: number
  fallback?: boolean
  streaming?: boolean
  /** Thinking block emitted before the answer (thinking-capable models). */
  reasoning?: string
}

interface LocalModel {
  name: string
  displayName?: string
  provider: string
  kind?: 'chat' | 'embed'
  size?: string
  quantization?: string | null
  parameterLabel?: string | null
  status?: string
}

function basename(path: string) {
  return path.split(/[\\/]/).pop() || path
}

const PREFS_KEY = 'docqai_composer_prefs'
const SUGGESTION_KEYS = [
  'chat.suggestionSummary',
  'chat.suggestionFind',
  'chat.suggestionCompare',
  'chat.suggestionAction',
]

/** Persist composer preferences (toggles + doc selection) across reloads. */
function loadComposerPrefs(): { useRag?: boolean; think?: boolean; stream?: boolean; docIds?: string[] } {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')
  } catch {
    return {}
  }
}

function saveComposerPrefs(prefs: { useRag: boolean; think: boolean; stream: boolean; docIds: string[] }) {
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
  const [documents, setDocuments] = useState<Document[]>([])
  const [selectedDocuments, setSelectedDocuments] = useState<string[]>([])
  const [settings, setSettings] = useState<{ modelName?: string; embeddingModel?: string } | null>(null)
  const [effective, setEffective] = useState<{ chatModel?: string | null; embeddingModel?: string | null } | null>(null)
  const [localModels, setLocalModels] = useState<LocalModel[]>([])
  const [llamaCppModels, setLlamaCppModels] = useState<LocalModel[]>([])
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null)
  const [loadingModelPath, setLoadingModelPath] = useState<string | null>(null)
  const [unloadingModel, setUnloadingModel] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [showJump, setShowJump] = useState(false)
  const [viewerDocument, setViewerDocument] = useState<Document | null>(null)
  const [viewerHighlight, setViewerHighlight] = useState<string | undefined>(undefined)
  const savedPrefs = useRef(loadComposerPrefs())
  const [useRag, setUseRag] = useState(savedPrefs.current.useRag ?? true)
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
  const activeSessionRef = useRef<string | null>(activeSessionId)

  useEffect(() => {
    activeSessionRef.current = activeSessionId
  }, [activeSessionId])

  useEffect(() => {
    loadDocuments()
    loadSettings()
    loadModelList()
    loadLlamaCppModels()
    loadModelStatus()
  }, [])

  // Persist composer preferences across reloads (toggles + document selection)
  useEffect(() => {
    saveComposerPrefs({ useRag, think: thinkMode, stream: streamMode, docIds: selectedDocuments })
  }, [useRag, thinkMode, streamMode, selectedDocuments])

  useEffect(() => {
    if (sessions.length > 0 && !activeSessionId) {
      const firstId = sessions[0]._id || sessions[0].id
      if (firstId) setActiveSessionId(firstId)
    }
  }, [sessions])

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
  }, [messages])

  // Auto-grow the composer up to ~5 lines
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [input])

  const loadDocuments = async () => {
    try {
      const response = await getDocuments()
      const docs: Document[] = response?.documents || []
      setDocuments(docs)
      const ids = docs.map(doc => doc._id)
      const saved = savedPrefs.current.docIds
      if (Array.isArray(saved)) {
        setSelectedDocuments(saved.filter(id => ids.includes(id)))
      } else {
        setSelectedDocuments(ids)
      }
    } catch (error) {
      console.error("Error loading documents:", error)
      toast({
        title: t('common.error'),
        description: t('chat.failedToLoadDocuments'),
        variant: "destructive",
      })
    }
  }

  const loadModelStatus = async () => {
    try {
      const status = await getModelStatus()
      setModelStatus(status)
    } catch (error) {
      console.error("Error loading model status:", error)
    }
  }

  const loadSettings = async () => {
    try {
      const response = await getSettings()
      setSettings(response.settings)
      try {
        const eff = await getEffectiveModels()
        setEffective({ chatModel: eff.chatModel, embeddingModel: eff.embeddingModel })
      } catch { /* effective endpoint optional */ }
    } catch (error) {
      console.error("Error loading settings:", error)
    }
  }

  const loadModelList = async () => {
    try {
      const res = await getAvailableModels()
      const models = (res.models || []).filter((m: LocalModel) => m.provider === 'local')
      setLocalModels(models)
    } catch (error) {
      console.error("Error loading model list:", error)
    }
  }

  const loadLlamaCppModels = async () => {
    try {
      const res = await getLlamaCppModels()
      const models = (res.models || []).filter((m: LocalModel) => m.provider === 'llamacpp')
      setLlamaCppModels(models)
    } catch (error) {
      console.error("Error loading llama.cpp models:", error)
    }
  }

  const loadSessionMessages = async (sessionId: string) => {
    setInitialLoading(true)
    try {
      const response = await getChatSessionMessages(sessionId)
      setMessages(response.messages || [])
      atBottomRef.current = true
    } catch {
      toast({
        title: t('common.error'),
        description: t('chat.failedToLoadHistory'),
        variant: "destructive",
      })
    } finally {
      setInitialLoading(false)
    }
  }

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" })
    atBottomRef.current = true
    setShowJump(false)
  }

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    atBottomRef.current = atBottom
    setShowJump(!atBottom)
  }

  const handleNewSession = async () => {
    // Documents are only required when RAG retrieval is enabled
    const docIds = useRagRef.current ? selectedDocumentsRef.current : []
    if (useRagRef.current && docIds.length === 0) {
      toast({
        title: t('common.error'),
        description: t('chat.selectAtLeastOneDocument'),
        variant: "destructive",
      })
      return
    }
    const id = await newSession(docIds)
    if (!id) {
      toast({
        title: t('common.error'),
        description: t('chat.failedToCreateSession'),
        variant: "destructive",
      })
    }
  }

  useEffect(() => {
    return registerNewSessionHandler(handleNewSession)
  }, [])

  const applyModel = async (name: string) => {
    const isLlamaCpp = name.startsWith("llamacpp:")
    setLoadingModelPath(name)
    try {
      await updateSetting('modelName', name)
      await updateSetting('llmProvider', isLlamaCpp ? 'llamacpp' : 'local')
      setSettings(prev => prev ? { ...prev, modelName: name } : prev)
      setEffective(prev => ({ ...prev, chatModel: name }))
      if (!isLlamaCpp) {
        // Warm the local model up so the UI can show it loaded (+ its capabilities)
        try {
          const res = await loadModel(name)
          setModelStatus(res.status)
          if (res.status.supportsThinking === false) {
            setThinkMode(false)
          }
          toast({ title: t('chat.modelChanged'), description: basename(name) })
        } catch (loadErr) {
          console.error("Error loading model:", loadErr)
          await loadModelStatus()
          toast({
            title: t('common.error'),
            description: t('chat.failedToLoadModel', { defaultValue: 'Failed to load the model' }),
            variant: "destructive",
          })
        }
      } else {
        setModelStatus(null)
        toast({ title: t('chat.modelChanged'), description: basename(name) })
      }
    } catch (error) {
      console.error("Error switching model:", error)
      toast({
        title: t('common.error'),
        description: t('chat.failedToSwitchModel'),
        variant: "destructive",
      })
    } finally {
      setLoadingModelPath(null)
    }
  }

  const handleUnloadModel = async () => {
    setUnloadingModel(true)
    try {
      const res = await unloadModel("chat")
      await loadModelStatus()
      if (res.busy) {
        toast({
          title: t('chat.modelUnloadQueued', { defaultValue: t('settings.modelUnloadQueued') }),
          description: t('chat.modelUnloadQueuedDescription', { defaultValue: t('settings.modelUnloadQueuedDescription') }),
        })
      } else {
        toast({
          title: t('common.success'),
          description: t('chat.modelUnloaded', { defaultValue: t('settings.modelUnloaded') }),
        })
      }
    } catch (error) {
      console.error("Error unloading model:", error)
      toast({
        title: t('common.error'),
        description: t('settings.unloadModelFailed'),
        variant: "destructive",
      })
    } finally {
      setUnloadingModel(false)
    }
  }

  const toastFallback = () => {
    toast({
      title: t('chat.fallbackWarningTitle'),
      description: t('chat.fallbackWarning'),
      variant: "destructive",
    })
  }

  const sendNonStream = async (sessId: string, question: string, useRag: boolean, think: boolean) => {
    const response = await sendMessageToSession(sessId, { question, useRag, think: think || undefined })

    // The optimistic user bubble is already rendered; only append the answer.
    setMessages(prev => {
      const next = prev.filter(m => !m.streaming)
      return [...next, response.assistantMessage as ChatMessage]
    })

    if (response.assistantMessage?.fallback) toastFallback()
  }

  /** Sends a question: creates a session when needed and renders optimistic bubbles. */
  const ask = async (question: string) => {
    const trimmed = question.trim()
    if (!trimmed || loading) return

    setLoading(true)
    const think = thinkModeRef.current && modelStatus?.supportsThinking !== false

    try {
      let sessId = activeSessionId
      if (!sessId) {
        const docIds = useRagRef.current ? selectedDocumentsRef.current : []
        if (useRagRef.current && docIds.length === 0) {
          toast({
            title: t('common.error'),
            description: t('chat.selectAtLeastOneDocument'),
            variant: "destructive",
          })
          return
        }
        sessId = await newSession(docIds)
        if (!sessId) throw new Error("Could not create session")
      }

      setMessages(prev => [...prev, {
        id: `u_${Date.now()}`,
        type: "user",
        content: trimmed,
        timestamp: new Date().toISOString(),
      }])
      atBottomRef.current = true

      if (streamModeRef.current) {
        const controller = new AbortController()
        abortRef.current = controller
        setMessages(prev => [...prev, {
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
          { question: trimmed, useRag: useRagRef.current, think: think || undefined },
          {
            onDelta: (text) => {
              streamed = true
              if (!stillHere()) return
              setMessages(prev => {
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
              setMessages(prev => {
                const next = [...prev]
                const last = next[next.length - 1]
                if (last?.streaming) {
                  next[next.length - 1] = { ...last, reasoning: (last.reasoning || '') + text }
                }
                return next
              })
            },
            onDone: (payload) => {
              const am = (payload.assistantMessage || {}) as ChatMessage
              if (!stillHere()) return
              setMessages(prev => {
                const next = prev.filter(m => !m.streaming)
                return [...next, { ...am, fallback: !!(payload.fallback || am?.fallback) }]
              })
              if (payload.fallback) toastFallback()
            },
            onAbort: () => {
              // Keep whatever arrived before the user pressed stop.
              setMessages(prev => {
                const next = [...prev]
                const last = next[next.length - 1]
                if (last?.streaming) {
                  if (!last.content.trim()) return next.slice(0, -1)
                  next[next.length - 1] = { ...last, streaming: false }
                }
                return next
              })
            },
            onError: (msg) => {
              if (!streamed) {
                // Missed the stream: fall back to a plain round-trip.
                void sendNonStream(sessId!, trimmed, useRagRef.current, think)
                return
              }
              if (!stillHere()) return
              setMessages(prev => {
                const next = prev.filter(m => !m.streaming)
                return [...next, {
                  id: `e_${Date.now()}`,
                  type: "assistant",
                  content: t('chat.errorApology'),
                  timestamp: new Date().toISOString(),
                }]
              })
              toast({
                title: t('common.error'),
                description: msg,
                variant: "destructive",
              })
            },
          },
          controller.signal,
        )
        abortRef.current = null
      } else {
        await sendNonStream(sessId, trimmed, useRagRef.current, think)
      }
    } catch (error) {
      const aborted = (error as { name?: string })?.name === 'AbortError'
      if (!aborted) {
        toast({
          title: t('common.error'),
          description: t('chat.failedToGetResponse'),
          variant: "destructive",
        })

        setMessages(prev => [...prev.filter(m => !m.streaming), {
          id: (Date.now() + 1).toString(),
          type: "assistant",
          content: t('chat.errorApology'),
          timestamp: new Date().toISOString(),
        }])
      }
    } finally {
      abortRef.current = null
      setLoading(false)
    }
  }

  const handleSendMessage = () => {
    const question = input.trim()
    if (!question || loading) return
    setInput("")
    void ask(question)
  }

  const stopGeneration = () => {
    abortRef.current?.abort()
  }

  const regenerate = () => {
    if (loading) return
    let lastUserIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].type === 'user') {
        lastUserIndex = i
        break
      }
    }
    if (lastUserIndex === -1) return
    const question = messages[lastUserIndex].content
    setMessages(prev => prev.slice(0, lastUserIndex))
    void ask(question)
  }

  const copyMessage = async (message: ChatMessage, key: string) => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1600)
    } catch {
      toast({ title: t('common.error'), description: t('chat.copyFailed'), variant: 'destructive' })
    }
  }

  const findDocument = (name: string) =>
    documents.find(d => d.name === name) ??
    documents.find(d => basename(d.name) === basename(name)) ??
    documents.find(d => d.name.includes(name) || name.includes(d.name))

  const openSource = (source: Source) => {
    const match = findDocument(source.document)
    if (!match) {
      toast({
        title: t('common.error'),
        description: t('chat.sourceNotFound', { name: source.document }),
        variant: 'destructive',
      })
      return
    }
    setViewerHighlight(source.chunk)
    setViewerDocument(match)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      handleSendMessage()
    }
  }

  if (initialLoading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 bg-muted rounded w-1/3"></div>
        <div className="h-96 bg-muted rounded-lg"></div>
      </div>
    )
  }

  const activeChatModelName = /\.(gguf)$/i.test((settings?.modelName || '').trim())
    ? settings!.modelName!
    : (effective?.chatModel || '')
  const activeChatModel = localModels.find((m) => m.name === activeChatModelName)
  const effectiveChatLabel = activeChatModelName
    ? (activeChatModel?.displayName || basename(activeChatModelName))
    : t('chat.selectModel')
  // The picker only offers chat models; embedding models stay in Settings.
  const chatModelOptions = localModels.filter((m) => m.kind !== 'embed')
  const embeddingLabel = (() => {
    const path = effective?.embeddingModel
    if (!path) return ''
    return localModels.find((m) => m.name === path)?.displayName || basename(path)
  })()
  const thinkingSupported = modelStatus?.supportsThinking !== false
  const isModelLoaded = (path: string) => !!modelStatus?.loaded && modelStatus?.modelPath === path
  const lastAssistantIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].type === 'assistant') return i
    }
    return -1
  })()

  const statusDot = (loaded: boolean, isLoading: boolean) => {
    if (isLoading) return <Loader2 className="h-3 w-3 animate-spin text-muted-foreground shrink-0" />
    return (
      <span
        className={cn("h-2 w-2 rounded-full shrink-0", loaded ? "bg-green-500" : "bg-muted-foreground/30")}
        title={loaded ? t('chat.modelLoaded', { defaultValue: 'Model loaded' }) : undefined}
      />
    )
  }

  const togglePill = (on: boolean, onClick: () => void, label: string, title?: string, disabled = false) => (
    <button
      onClick={disabled ? undefined : onClick}
      title={disabled ? t('chat.modelNotSupportThinking', { defaultValue: 'This model does not support thinking' }) : title}
      disabled={disabled}
      aria-pressed={on}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
        disabled
          ? "cursor-not-allowed border-border/50 bg-transparent text-muted-foreground/40 line-through"
          : on
            ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/20"
            : "border-border bg-transparent text-muted-foreground hover:bg-accent",
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", on && !disabled ? "bg-primary" : "bg-muted-foreground/40")} />
      {label}
    </button>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
            {t('chat.aiChatAssistant')}
          </h1>
          <p className="hidden text-muted-foreground sm:block">
            {t('chat.askQuestionsAboutDocuments')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => { loadSettings(); loadModelList() }}
            className="text-xs"
          >
            {t('common.refresh')}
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
                <div className="flex h-full flex-col items-center justify-center py-8 text-center">
                  <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                    <Bot className="h-6 w-6 text-primary" />
                  </div>
                  <h3 className="mb-1 text-lg font-semibold text-foreground">{t('chat.startConversation')}</h3>
                  <p className="max-w-md text-muted-foreground">{t('chat.askMeAnything')}</p>

                  <div className="mt-6 grid w-full max-w-lg gap-2 sm:grid-cols-2">
                    {SUGGESTION_KEYS.map((key) => (
                      <button
                        key={key}
                        onClick={() => {
                          setInput(t(key))
                          textareaRef.current?.focus()
                        }}
                        className="rounded-lg border border-border bg-background px-3 py-2.5 text-start text-xs leading-6 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        {t(key)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  {messages.filter(m => !!m).map((message, idx) => {
                    const isUser = message.type === "user"
                    const key = message.id || message._id || `m${idx}`
                    const isLastAssistant = idx === lastAssistantIndex && !message.streaming
                    const waitingForFirstToken = message.streaming && !message.content

                    return (
                      <div key={key} className="space-y-2">
                        <div className={cn("flex gap-3", isUser ? "justify-end" : "justify-start")}>
                          {!isUser && (
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                              <Bot className="h-4 w-4 text-primary" />
                            </div>
                          )}

                          <div className="min-w-0 max-w-[85%] sm:max-w-[80%]">
                            <div
                              className={cn(
                                "rounded-2xl px-4 py-3",
                                isUser
                                  ? "rounded-se-md bg-primary text-primary-foreground"
                                  : "rounded-ss-md bg-muted text-foreground",
                              )}
                            >
                              {!isUser && (message.reasoning || (message.streaming && !message.content)) ? (
                                <ReasoningBlock
                                  reasoning={message.reasoning}
                                  streaming={message.streaming}
                                  hasAnswer={!!message.content}
                                />
                              ) : null}

                              {isUser ? (
                                <p className="whitespace-pre-wrap text-sm leading-7">{message.content}</p>
                              ) : waitingForFirstToken ? (
                                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                  {t('chat.thinking')}
                                </span>
                              ) : (
                                <MarkdownText text={message.content} />
                              )}
                              {message.streaming && message.content && (
                                <span className="ms-0.5 inline-block h-4 w-2 animate-pulse rounded-sm bg-primary/50 align-middle" />
                              )}
                            </div>

                            {!isUser && message.fallback && (
                              <div className="mt-2 flex items-center gap-2 rounded-lg border border-amber-200/60 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-700/50 dark:bg-amber-900/20 dark:text-amber-300">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span>{t('chat.fallbackWarning')}</span>
                              </div>
                            )}

                            <div className={cn(
                              "mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground",
                              isUser ? "justify-end" : "justify-start",
                            )}>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                {formatClock(message.timestamp, i18n.language)}
                              </span>

                              {message.responseTime ? (
                                <span className="inline-flex items-center gap-1">
                                  <Zap className="h-3 w-3" />
                                  {formatNumber(message.responseTime, i18n.language)} ms
                                </span>
                              ) : null}

                              {!isUser && !message.streaming && message.content && (
                                <button
                                  onClick={() => copyMessage(message, key)}
                                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-foreground"
                                  aria-label={t('chat.copy')}
                                  title={t('chat.copy')}
                                >
                                  {copiedKey === key ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                                  <span className="hidden sm:inline">
                                    {copiedKey === key ? t('chat.copied') : t('chat.copy')}
                                  </span>
                                </button>
                              )}

                              {isLastAssistant && !loading && (
                                <button
                                  onClick={regenerate}
                                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-foreground"
                                  aria-label={t('chat.regenerate')}
                                  title={t('chat.regenerate')}
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span className="hidden sm:inline">{t('chat.regenerate')}</span>
                                </button>
                              )}
                            </div>

                            {message.sources && message.sources.length > 0 && (
                              <div className="mt-3 space-y-2">
                                <p className="text-xs font-medium text-muted-foreground">
                                  {t('chat.sources')} ({message.sources.length})
                                </p>
                                <div className="grid gap-2">
                                  {message.sources.map((source, sourceIndex) => {
                                    const canOpen = !!findDocument(source.document)
                                    return (
                                      <button
                                        key={sourceIndex}
                                        type="button"
                                        onClick={() => openSource(source)}
                                        className="group rounded-lg border border-border bg-primary/5 p-3 text-start transition-colors hover:border-primary/40 hover:bg-primary/10"
                                      >
                                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                                          <span className="flex min-w-0 items-center gap-2">
                                            <FileText className="h-3.5 w-3.5 shrink-0 text-primary" />
                                            <span className="truncate text-sm font-medium text-foreground">{source.document}</span>
                                            {source.page ? (
                                              <Badge variant="outline" className="text-xs">
                                                {t('chat.page')} {formatNumber(source.page, i18n.language)}
                                              </Badge>
                                            ) : null}
                                          </span>
                                          <span className="flex shrink-0 items-center gap-2">
                                            <Badge variant="secondary" className="text-xs">
                                              {Math.round(source.relevance * 100)}%
                                            </Badge>
                                            {canOpen && (
                                              <span className="text-xs text-primary opacity-0 transition-opacity group-hover:opacity-100">
                                                {t('chat.openSource')}
                                              </span>
                                            )}
                                          </span>
                                        </div>
                                        <p className="line-clamp-2 text-xs leading-6 text-muted-foreground">
                                          {source.chunk}
                                        </p>
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </div>

                          {isUser && (
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary">
                              <User className="h-4 w-4 text-primary-foreground" />
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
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
                  {t('chat.jumpToLatest')}
                </Button>
              </div>
            )}
          </div>

          {/* Composer */}
          <div className="space-y-2 border-t border-border bg-muted/30 p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {useRag && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      title={t('chat.selectedDocuments')}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                        selectedDocuments.length > 0
                          ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/20"
                          : "border-border bg-transparent text-muted-foreground hover:bg-accent",
                      )}
                    >
                      <Paperclip className="h-3.5 w-3.5" />
                      {t('chat.selectedDocuments')}: {selectedDocuments.length}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="max-h-72 w-80 overflow-y-auto">
                    {documents.length > 0 ? (
                      <div className="space-y-2.5">
                        {documents.map((document) => (
                          <div key={document._id} className="flex items-center gap-2">
                            <Checkbox
                              id={`doc-${document._id}`}
                              checked={selectedDocuments.includes(document._id)}
                              onCheckedChange={(checked) => {
                                if (checked) {
                                  setSelectedDocuments(prev => [...prev, document._id])
                                } else {
                                  setSelectedDocuments(prev => prev.filter(id => id !== document._id))
                                }
                              }}
                            />
                            <label
                              htmlFor={`doc-${document._id}`}
                              className="flex-1 cursor-pointer truncate text-sm font-medium leading-none"
                              title={document.name}
                            >
                              {document.name}
                            </label>
                            <Badge variant="outline" className="shrink-0 text-xs">
                              {document.type}
                            </Badge>
                          </div>
                        ))}
                        <div className="flex items-center justify-between border-t border-border pt-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-xs"
                            onClick={() => {
                              if (selectedDocuments.length === documents.length) {
                                setSelectedDocuments([])
                              } else {
                                setSelectedDocuments(documents.map(doc => doc._id))
                              }
                            }}
                          >
                            {selectedDocuments.length === documents.length ? t('chat.deselectAll') : t('chat.selectAll')}
                          </Button>
                          <span className="text-xs text-muted-foreground">{selectedDocuments.length} {t('chat.selected')}</span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">{t('chat.noDocumentsUploaded')}</p>
                    )}
                  </PopoverContent>
                </Popover>
              )}

              {/* Model dropdown (local GGUF + llama.cpp external models) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    title={t('chat.chatModel')}
                    className="inline-flex max-w-52 items-center gap-1.5 rounded-full border border-border bg-transparent px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent"
                  >
                    <Brain className="h-3.5 w-3.5 shrink-0 text-primary" />
                    {activeChatModelName && statusDot(isModelLoaded(activeChatModelName), loadingModelPath === activeChatModelName)}
                    <span className="truncate">{effectiveChatLabel}</span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-h-80 w-80 overflow-y-auto">
                  {chatModelOptions.length > 0 ? (
                    chatModelOptions.map((m) => (
                      <DropdownMenuItem
                        key={m.name}
                        onClick={() => applyModel(m.name)}
                        className={cn("gap-2", settings?.modelName === m.name && "bg-accent")}
                      >
                        {statusDot(isModelLoaded(m.name), loadingModelPath === m.name)}
                        <span className="truncate">{m.displayName || basename(m.name)}</span>
                        {m.quantization && <span className="ms-auto shrink-0 text-[10px] text-muted-foreground font-english" dir="ltr">{m.quantization}</span>}
                      </DropdownMenuItem>
                    ))
                  ) : (
                    <div className="px-2 py-1.5 text-sm text-muted-foreground">{t('chat.noLocalModels')}</div>
                  )}
                  {llamaCppModels.length > 0 && (
                    <>
                      <div className="mt-1 border-t border-border pt-1">
                        <span className="px-2 py-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider">llama.cpp</span>
                      </div>
                      {llamaCppModels.map((m) => (
                        <DropdownMenuItem
                          key={m.name}
                          onClick={() => applyModel(`llamacpp:${m.name}`)}
                          className={cn("gap-2", settings?.modelName === `llamacpp:${m.name}` && "bg-accent")}
                        >
                          <span className="truncate">{m.displayName || m.name}</span>
                          <span className="ms-auto shrink-0 text-[10px] text-muted-foreground font-english" dir="ltr">remote</span>
                        </DropdownMenuItem>
                      ))}
                    </>
                  )}
                  <div className="mt-1 border-t border-border pt-1">
                    <DropdownMenuItem onClick={() => navigate('/settings?tab=models')} className="gap-2">
                      <Plus className="h-4 w-4 shrink-0" />
                      <span className="truncate">{t('settings.addModel')}</span>
                    </DropdownMenuItem>
                  </div>
                  {modelStatus?.loaded && (
                    <div className="mt-1 border-t border-border pt-1">
                      <DropdownMenuItem
                        onClick={handleUnloadModel}
                        disabled={unloadingModel}
                        className={cn("gap-2 text-amber-600 focus:text-amber-600 dark:text-amber-400 dark:focus:text-amber-400")}
                      >
                        {unloadingModel
                          ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                          : <Power className="h-4 w-4 shrink-0" />}
                        <span className="truncate">{t('chat.unloadModel')}</span>
                      </DropdownMenuItem>
                    </div>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>

              {togglePill(useRag, () => setUseRag(!useRag), "RAG", t('chat.ragMode'))}
              {togglePill(thinkMode && thinkingSupported, () => setThinkMode(!thinkMode), t('chat.think'), t('chat.thinkMode'), !thinkingSupported)}
              {togglePill(streamMode, () => setStreamMode(!streamMode), t('chat.stream'), t('chat.streamMode'))}

              {effective?.embeddingModel && useRag && (
                <span
                  title={effective.embeddingModel}
                  className="hidden max-w-52 items-center gap-1.5 rounded-full border border-border bg-transparent px-2.5 py-1 text-xs font-medium text-muted-foreground sm:flex"
                >
                  <Database className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{embeddingLabel}</span>
                </span>
              )}
            </div>

            <div className="flex items-end gap-2">
              <Textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('chat.sendMessage')}
                aria-label={t('chat.sendMessage')}
                className="max-h-40 min-h-[44px] flex-1 resize-none py-2.5"
              />
              {loading && streamMode && (
                <Button
                  variant="outline"
                  onClick={stopGeneration}
                  aria-label={t('chat.stop')}
                  title={t('chat.stop')}
                  className="h-11 w-11 shrink-0"
                >
                  <Square className="h-4 w-4" />
                </Button>
              )}
              <Button
                onClick={handleSendMessage}
                disabled={!input.trim() || loading}
                aria-label={t('chat.send')}
                title={t('chat.send')}
                className="h-11 w-11 shrink-0"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
          </div>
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
