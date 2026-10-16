import { useState, useEffect, useRef } from "react"
import { Send, Bot, User, FileText, Clock, Zap, ChevronDown, ChevronUp, Brain, Database, ToggleLeft, ToggleRight, AlertTriangle } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Checkbox } from "@/components/ui/checkbox"
import { getChatSessionMessages, sendMessageToSession } from "@/api/chat"
import { getDocuments } from "@/api/documents"
import { getSettings } from "@/api/settings"
import { useSessions } from "@/context/SessionContext"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"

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
  const [expandedDocuments, setExpandedDocuments] = useState(false)
  const [settings, setSettings] = useState<{ modelName?: string; embeddingModel?: string } | null>(null)
  const [useRag, setUseRag] = useState(true)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const selectedDocumentsRef = useRef(selectedDocuments)
  selectedDocumentsRef.current = selectedDocuments

  useEffect(() => {
    loadDocuments()
    loadSettings()
  }, [])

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
      console.log("Loading documents...")
      const response = await getDocuments()
      setDocuments(response.documents)
      setSelectedDocuments(response.documents.map((doc: Document) => doc._id))
    } catch (error) {
      console.error("Error loading documents:", error)
      toast({
        title: t('common.error'),
        description: t('chat.failedToLoadDocuments'),
        variant: "destructive",
      })
    }
  }

  const loadSettings = async () => {
    try {
      console.log("Loading settings...")
      const response = await getSettings()
      setSettings(response.settings)
    } catch (error) {
      console.error("Error loading settings:", error)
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
    const docIds = selectedDocumentsRef.current
    if (docIds.length === 0) {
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

  const handleSendMessage = async () => {
    if (!input.trim() || loading) return

    const question = input.trim()
    setInput("")
    setLoading(true)

    try {
      let sessId = activeSessionId
      if (!sessId) {
        if (selectedDocuments.length === 0) {
          toast({
            title: t('common.error'),
            description: t('chat.selectAtLeastOneDocument'),
            variant: "destructive",
          })
          setLoading(false)
          return
        }
        sessId = await newSession(selectedDocuments)
        if (!sessId) throw new Error("Could not create session")
      }

      const optimistic: ChatMessage = {
        id: Date.now().toString(),
        type: "user",
        content: question,
        timestamp: new Date().toISOString(),
      }
      setMessages(prev => [...prev, optimistic])

      const response = await sendMessageToSession(sessId, {
        question,
        useRag: useRag,
      })

      // Replace optimistic message with server-confirmed pair
      setMessages(prev => [...prev.slice(0, -1), response.userMessage, response.assistantMessage])

      if (response.assistantMessage?.fallback) {
        toast({
          title: t('chat.fallbackWarningTitle'),
          description: t('chat.fallbackWarning'),
          variant: "destructive",
        })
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

  return (
    <div className="space-y-6 h-full flex flex-col">
      <div>
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {t('chat.aiChatAssistant')}
            </h1>
            <p className="text-muted-foreground">
              {t('chat.askQuestionsAboutDocuments')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={loadSettings}
              className="text-xs"
            >
              {t('common.refresh')} {t('chat.settings')}
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between mt-2 pb-4 border-b border-border">
          <div className="flex flex-wrap gap-2">
            {settings && (
              <>
                <Badge variant="secondary" className="flex items-center gap-1">
                  <Brain className="h-3 w-3" />
                  {settings.modelName}
                </Badge>
                <Badge variant="secondary" className="flex items-center gap-1">
                  <Database className="h-3 w-3" />
                  {settings.embeddingModel}
                </Badge>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">{t('chat.ragMode')}:</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setUseRag(!useRag)}
              className="flex items-center gap-2"
            >
              {useRag ? <ToggleLeft className="h-4 w-4 text-primary" /> : <ToggleRight className="h-4 w-4 text-muted-foreground" />}
              {useRag ? "ON" : "OFF"}
            </Button>
          </div>
        </div>
      </div>

      <Card className="bg-card border border-border rounded-lg">
        <CardHeader className="p-4">
          <CardTitle
            className="flex items-center justify-between cursor-pointer"
            onClick={() => setExpandedDocuments(!expandedDocuments)}
          >
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                <FileText className="h-4 w-4 text-primary" />
              </div>
              <span>{t('chat.selectedDocuments')}</span>
              <Badge variant="secondary">{selectedDocuments.length} {t('chat.selected')}</Badge>
            </div>
            {expandedDocuments ?
              <ChevronUp className="h-5 w-5 text-muted-foreground" /> :
              <ChevronDown className="h-5 w-5 text-muted-foreground" />
            }
          </CardTitle>
        </CardHeader>
        {expandedDocuments && (
          <CardContent className="p-4 pt-0">
            {documents.length > 0 ? (
              <div className="space-y-3 max-h-40 overflow-y-auto">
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
                      className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer flex-1"
                    >
                      {document.name}
                    </label>
                    <Badge variant="outline" className="text-xs">
                      {document.type}
                    </Badge>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('chat.noDocumentsUploaded')}</p>
            )}
            <div className="mt-3 pt-3 border-t border-border">
              <Button
                variant="outline"
                size="sm"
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
            </div>
          </CardContent>
        )}
      </Card>

      <Card className="flex-1 bg-card border border-border rounded-lg flex flex-col">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
              <Bot className="h-4 w-4 text-primary" />
            </div>
            {t('chat.chatWithDocuments')}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex-1 flex flex-col p-0">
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
                messages.map((message) => (
                  <div key={message.id || message._id} className="space-y-3">
                    <div className={`flex gap-3 ${message.type === "user" ? "justify-end" : "justify-start"}`}>
                      {message.type === "assistant" && (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                          <Bot className="h-4 w-4 text-primary" />
                        </div>
                      )}
                      <div className={`max-w-3xl ${message.type === "user" ? "order-first" : ""}`}>
                        <div
                          className={`p-4 rounded-lg ${
                            message.type === "user"
                              ? "bg-primary text-primary-foreground ml-auto"
                              : "bg-muted text-foreground"
                          }`}
                        >
                          <p className="whitespace-pre-wrap">{message.content}</p>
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
                      </div>
                      {message.type === "user" && (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary">
                          <User className="h-4 w-4 text-primary-foreground" />
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}

              {loading && (
                <div className="flex gap-3 justify-start">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                    <Bot className="h-4 w-4 text-primary" />
                  </div>
                  <div className="bg-muted p-4 rounded-lg">
                    <div className="flex items-center gap-2">
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
                      <span className="text-sm text-muted-foreground">{t('chat.thinking')}</span>
                    </div>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </ScrollArea>

          <div className="p-6 border-t border-border bg-muted/30">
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
}
