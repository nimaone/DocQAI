import { useState, useEffect, useRef } from "react"
import { Send, Bot, User, FileText, Clock, Zap, Brain, Database, AlertTriangle, Paperclip, Loader2, Power } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Checkbox } from "@/components/ui/checkbox"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { getChatSessionMessages, sendMessageToSession, sendMessageStream } from "@/api/chat"
import { getDocuments } from "@/api/documents"
import { getSettings, getAvailableModels, getEffectiveModels, updateSetting, getModelStatus, loadModel, unloadModel, type ModelStatus } from "@/api/settings"
import { useSessions } from "@/context/SessionContext"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

interface Document {
  _id: string
  name: string
  type: string
  size: number
  status: string
  uploadedAt: string
  processingProgress?: number
  chunks?: number
  errorMessage?: string
}

interface ChatMessage {
  id?: string
  _id?: string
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
  fallback?: boolean
  streaming?: boolean
}

interface LocalModel {
  name: string
  provider: string
  size?: string
  status?: string
}

function basename(path: string) {
  return path.split(/[\\/]/).pop() || path
}

const PREFS_KEY = 'docqai_composer_prefs'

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
  const { t } = useTranslation()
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
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null)
  const [loadingModelPath, setLoadingModelPath] = useState<string | null>(null)
  const [unloadingModel, setUnloadingModel] = useState(false)
  const savedPrefs = useRef(loadComposerPrefs())
  const [useRag, setUseRag] = useState(savedPrefs.current.useRag ?? true)
  const [thinkMode, setThinkMode] = useState(savedPrefs.current.think ?? false)
  const [streamMode, setStreamMode] = useState(savedPrefs.current.stream ?? true)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const selectedDocumentsRef = useRef(selectedDocuments)
  selectedDocumentsRef.current = selectedDocuments
  const streamModeRef = useRef(streamMode)
  streamModeRef.current = streamMode
  const thinkModeRef = useRef(thinkMode)
  thinkModeRef.current = thinkMode
  const useRagRef = useRef(useRag)
  useRagRef.current = useRag

  useEffect(() => {
    loadDocuments()
    loadSettings()
    loadModelList()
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
    scrollToBottom()
  }, [messages])

  const loadDocuments = async () => {
    try {
      const response = await getDocuments()
      setDocuments(response.documents)
      const ids = response.documents.map((doc: Document) => doc._id)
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

  const loadSessionMessages = async (sessionId: string) => {
    setInitialLoading(true)
    try {
      const response = await getChatSessionMessages(sessionId)
      setMessages(response.messages || [])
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

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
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
    setLoadingModelPath(name)
    try {
      await updateSetting('modelName', name)
      await updateSetting('llmProvider', 'local')
      setSettings(prev => prev ? { ...prev, modelName: name } : prev)
      setEffective(prev => ({ ...prev, chatModel: name }))
      // Warm the model up so the UI can show it loaded (+ its capabilities)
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

  const handleSendMessage = async () => {
    if (!input.trim() || loading) return

    const question = input.trim()
    setInput("")
    setLoading(true)
    const think = thinkModeRef.current && modelStatus?.supportsThinking !== false

    try {
      let sessId = activeSessionId
      if (!sessId) {
        const docIds = useRagRef.current ? selectedDocuments : []
        if (useRagRef.current && docIds.length === 0) {
          toast({
            title: t('common.error'),
            description: t('chat.selectAtLeastOneDocument'),
            variant: "destructive",
          })
          setLoading(false)
          return
        }
        sessId = await newSession(docIds)
        if (!sessId) throw new Error("Could not create session")
      }

      setMessages(prev => [...prev, {
        id: `u_${Date.now()}`,
        type: "user",
        content: question,
        timestamp: new Date().toISOString(),
      }])

      if (streamModeRef.current) {
        setMessages(prev => [...prev, {
          id: `s_${Date.now()}`,
          type: "assistant",
          content: "",
          timestamp: new Date().toISOString(),
          streaming: true,
        }])
        let streamed = false
        await sendMessageStream(sessId, { question, useRag, think: think || undefined }, {
          onDelta: (text) => {
            streamed = true
            setMessages(prev => {
              const next = [...prev]
              const last = next[next.length - 1]
              if (last && last.streaming) {
                next[next.length - 1] = { ...last, content: last.content + text }
              }
              return next
            })
          },
          onDone: (payload) => {
            const am = (payload.assistantMessage || {}) as ChatMessage
            // The optimistic user message is already rendered; only append the answer
            setMessages(prev => {
              const next = lastIsStreamingPlaceholderIndex(prev) ? prev.slice(0, -1) : prev
              return [...next, { ...am, fallback: !!(payload.fallback || am?.fallback) }]
            })
            if (payload.fallback) toastFallback()
          },
          onError: (msg) => {
            if (!streamed) {
              // miss the stream: fall back to plain round-trip
              void sendNonStream(sessId!, question, useRag, think)
              return
            }
            setMessages(prev => {
              const next = prev.filter((m, i) => i !== prev.length - 1 || !m.streaming)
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
        })
      } else {
        await sendNonStream(sessId, question, useRag, think)
      }
    } catch {
      toast({
        title: t('common.error'),
        description: t('chat.failedToGetResponse'),
        variant: "destructive",
      })

      const errorMessage: ChatMessage = {
        id: (Date.now() + 1).toString(),
        type: "assistant",
        content: t('chat.errorApology'),
        timestamp: new Date().toISOString(),
      }

      setMessages(prev => [...prev, errorMessage])
    } finally {
      setLoading(false)
    }
  }

  function toastFallback() {
    toast({
      title: t('chat.fallbackWarningTitle'),
      description: t('chat.fallbackWarning'),
      variant: "destructive",
    })
  }

  function lastIsStreamingPlaceholderIndex(arr: ChatMessage[]) {
    const last = arr[arr.length - 1]
    return !!last && last.streaming === true
  }

  const sendNonStream = async (sessId: string, question: string, useRag: boolean, think: boolean) => {
    const response = await sendMessageToSession(sessId, { question, useRag, think: think || undefined })

    // Replace optimistic messages with server-confirmed pair
    setMessages(prev => {
      const next = lastIsStreamingPlaceholderIndex(prev) ? prev.slice(0, -1) : prev
      return [...next, response.userMessage, response.assistantMessage]
    })

    if (response.assistantMessage?.fallback) toastFallback()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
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
  const effectiveChatLabel = activeChatModelName ? basename(activeChatModelName) : t('chat.selectModel')
  const thinkingSupported = modelStatus?.supportsThinking !== false
  const isModelLoaded = (path: string) => !!modelStatus?.loaded && modelStatus?.modelPath === path

  const statusDot = (loaded: boolean, loading: boolean) => {
    if (loading) return <Loader2 className="h-3 w-3 animate-spin text-muted-foreground shrink-0" />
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
      className={cn(
        "px-2.5 py-1 rounded-full text-xs font-medium border transition-colors",
        disabled
          ? "bg-transparent text-muted-foreground/40 border-border/50 cursor-not-allowed line-through"
          : on
            ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/20"
            : "bg-transparent text-muted-foreground border-border hover:bg-accent"
      )}
    >
      {label} {on ? "ON" : "OFF"}
    </button>
  )

  return (
    <div className="space-y-4 h-full flex flex-col">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('chat.aiChatAssistant')}
          </h1>
          <p className="text-muted-foreground">
            {t('chat.askQuestionsAboutDocuments')}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => { loadSettings(); loadModelList() }}
          className="text-xs"
        >
          {t('common.refresh')}
        </Button>
      </div>

      <Card className="flex-1 bg-card border border-border rounded-lg flex flex-col min-h-0">
        <CardContent className="flex-1 flex flex-col p-0 min-h-0">
          <ScrollArea className="flex-1 p-6">
            <div className="space-y-6">
              {messages.length === 0 ? (
                <div className="text-center py-12">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10 mx-auto mb-4">
                    <Bot className="h-6 w-6 text-primary" />
                  </div>
                  <h3 className="text-lg font-semibold mb-2 text-foreground">{t('chat.startConversation')}</h3>
                  <p className="text-muted-foreground">
                    {t('chat.askMeAnything')}
                  </p>
                </div>
              ) : (
                messages.filter(m => !!m).map((message, idx) => (
                  <div key={message.id || message._id || idx} className="space-y-3">
                    <div className={`flex gap-3 ${message.type === "user" ? "justify-end" : "justify-start"}`}>
                      {message.type === "assistant" && (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                          <Bot className="h-4 w-4 text-primary" />
                        </div>
                      )}
                      <div className={`max-w-3xl ${message.type === "user" ? "order-first" : ""}`}>
                        {contentRich(message)}
                      </div>
                      {message.type === "user" && (
                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
                          <User className="h-4 w-4 text-primary-foreground" />
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}

              <div ref={messagesEndRef} />
            </div>
          </ScrollArea>

          {/* Composer: everything lives down here */}
          <div className="border-t border-border bg-muted/30 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Documents picker — only meaningful with RAG on */}
              {useRag && (
                <Popover>
                <PopoverTrigger asChild>
                  <button
                    title={t('chat.selectedDocuments')}
                    className={cn(
                      "flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors",
                      selectedDocuments.length > 0
                        ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/20"
                        : "bg-transparent text-muted-foreground border-border hover:bg-accent"
                    )}
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    {t('chat.selectedDocuments')}: {selectedDocuments.length}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 max-h-72 overflow-y-auto">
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
                            className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer flex-1 truncate"
                            title={document.name}
                          >
                            {document.name}
                          </label>
                          <Badge variant="outline" className="text-xs shrink-0">
                            {document.type}
                          </Badge>
                        </div>
                      ))}
                      <div className="pt-2 border-t border-border flex justify-between items-center">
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

              {/* Model dropdown (local GGUF models only) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    title={t('chat.chatModel')}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border border-border bg-transparent text-muted-foreground hover:bg-accent transition-colors max-w-52"
                  >
                    <Brain className="h-3.5 w-3.5 text-primary shrink-0" />
                    {activeChatModelName && statusDot(isModelLoaded(activeChatModelName), loadingModelPath === activeChatModelName)}
                    <span className="truncate">{effectiveChatLabel}</span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-80 max-h-80 overflow-y-auto">
                  {localModels.length > 0 ? (
                    localModels.map((m) => (
                      <DropdownMenuItem
                        key={m.name}
                        onClick={() => applyModel(m.name)}
                        className={cn("gap-2", settings?.modelName === m.name && "bg-accent")}
                      >
                        {statusDot(isModelLoaded(m.name), loadingModelPath === m.name)}
                        <span className="truncate">{basename(m.name)}</span>
                        {m.size && <span className="ms-auto text-xs text-muted-foreground">{m.size}</span>}
                      </DropdownMenuItem>
                    ))
                  ) : (
                    <div className="px-2 py-1.5 text-sm text-muted-foreground">{t('chat.noLocalModels')}</div>
                  )}
                  {modelStatus?.loaded && (
                    <div className="border-t border-border pt-1 mt-1">
                      <DropdownMenuItem
                        onClick={handleUnloadModel}
                        disabled={unloadingModel}
                        className={cn("gap-2 text-amber-600 dark:text-amber-400 focus:text-amber-600 dark:focus:text-amber-400")}
                      >
                        {unloadingModel
                          ? <Loader2 className="h-4 w-4 animate-spin shrink-0" />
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
                  className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border border-border bg-transparent text-muted-foreground max-w-52"
                >
                  <Database className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{basename(effective.embeddingModel)}</span>
                </span>
              )}
            </div>

            <div className="flex gap-3">
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('chat.sendMessage')}
                disabled={loading}
                className="flex-1"
              />
              <Button
                onClick={handleSendMessage}
                disabled={!input.trim() || loading}
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  )

  function contentRich(message: ChatMessage) {
    return (
      <>
        <div
          className={`p-4 rounded-lg ${
            message.type === "user"
              ? "bg-primary text-primary-foreground ml-auto"
              : "bg-muted text-foreground"
          }`}
        >
          <p className="whitespace-pre-wrap">
            {message.content}
            {message.streaming && (
              <span className="inline-block animate-pulse w-2 h-4 bg-primary/50 ml-0.5 align-middle rounded-sm" />
            )}
          </p>
        </div>

        {message.type === "assistant" && message.fallback && (
          <div className="mt-2 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200/60 dark:border-amber-700/50 rounded-lg px-3 py-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{t('chat.fallbackWarning')}</span>
          </div>
        )}

        <div className={`flex items-center gap-2 mt-2 text-xs text-muted-foreground ${
          message.type === "user" ? "justify-end" : "justify-start"
        }`}>
          <Clock className="h-3 w-3" />
          <span>{new Date(message.timestamp).toLocaleTimeString()}</span>
          {message.responseTime && (
            <>
              <Separator orientation="vertical" className="h-3" />
              <Zap className="h-3 w-3" />
              <span>{message.responseTime}ms</span>
            </>
          )}
        </div>

        {message.sources && message.sources.length > 0 && (
          <div className="mt-3 space-y-2">
            <p className="text-sm font-medium text-muted-foreground">{t('chat.sources')}:</p>
            <div className="space-y-2">
              {message.sources.map((source, index) => (
                <div
                  key={index}
                  className="p-3 bg-primary/5 rounded-lg border border-border"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-primary" />
                      <span className="text-sm font-medium text-foreground">{source.document}</span>
                      {source.page && (
                        <Badge variant="outline" className="text-xs">
                          {t('chat.page')} {source.page}
                        </Badge>
                      )}
                    </div>
                    <Badge variant="secondary" className="text-xs">
                      {Math.round(source.relevance * 100)}% {t('chat.match')}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground line-clamp-2">
                    {source.chunk}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </>
    )
  }
}
