import { useState } from "react"
import { AlertTriangle, Bot, Check, ChevronDown, Clock, Copy, FileText, Gauge, Globe, Pencil, RotateCcw, Search, User, Workflow, Zap } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { MarkdownText } from "@/components/chat/MarkdownText"
import { ReasoningBlock } from "@/components/chat/ReasoningBlock"
import { useTranslation } from "react-i18next"
import type { AgentStep } from "@/api/chat"
import { formatNumber, formatTime as formatClock } from "@/lib/format"
import { cn } from "@/lib/utils"

export interface ChatSource {
  document: string
  page?: number | null
  chunk: string
  relevance: number
  /** "document" for a retrieved chunk, "web" for a live search result. */
  type?: "document" | "web"
  /** Live web results only: the page the summary came from. */
  url?: string
  /** The exact chunk the answer grounded on: the citation jump target. */
  documentId?: string | null
  chunkIndex?: number | null
}

/** The host of a url, for the source header: "www." is noise there. */
function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

export interface ChatVerification {
  /** The answer is supported by the retrieved chunks. */
  grounded: boolean
  /** How sure the judge is (0..100). */
  confidence: number
  /** SUPPORTED | NOT_SUPPORTED | NEEDS_CLARIFICATION */
  verdict?: string
  /** Why the judge decided that. */
  reasoning?: string
}

export interface ChatMessage {
  id?: string
  _id?: string
  type: "user" | "assistant"
  content: string
  timestamp: string
  sources?: ChatSource[]
  responseTime?: number
  fallback?: boolean
  streaming?: boolean
  /** Thinking block emitted before the answer (thinking-capable models). */
  reasoning?: string
  /** Model that produced the answer ("provider:model"). */
  model?: string
  /** Generation speed in tokens per second. */
  tokensPerSecond?: number
  /** Number of generated tokens. */
  tokenCount?: number
  /** The answer failed — offer a retry. */
  error?: boolean
  /** The answer came from the semantic cache (no retrieval, no model call). */
  cached?: boolean
  /** Result of the groundedness check. */
  verification?: ChatVerification
  /** Live trace of the agentic retrieval loop (opt-in feature), in order. */
  agentSteps?: AgentStep[]
}

/** One line of the agent-step log, in the user's language. */
function agentStepText(step: AgentStep, t: (k: string, o?: Record<string, unknown>) => string) {
  switch (step.kind) {
    case "search":
      return `${t("chat.agentStepSearch")}: ${step.query || ""}${typeof step.found === "number" ? ` (${t("chat.agentStepFound", { count: step.found })})` : ""}`
    case "read":
      return `${t("chat.agentStepRead")} — ${step.documentName || ""}${typeof step.chunkIndex === "number" ? ` #${step.chunkIndex}` : ""}`
    case "tool":
      return `${step.tool || ""}${step.observation ? `: ${step.observation}` : ""}`
    case "stop":
      return t("chat.agentStepCap")
    case "admit":
      return t("chat.agentStepAdmit")
    case "correct":
      return t("chat.agentStepCorrect")
    case "fallback":
      return t("chat.agentStepFallback")
    case "web": {
      const tail = typeof step.found === "number" && step.found > 0
        ? ` (${t("chat.agentStepFound", { count: step.found })})`
        : (step.failed ? ` — ${t("chat.agentStepWebFailed")}` : "")
      return `${t("chat.agentStepWeb")}: ${step.query || ""}${tail}`
    }
    default:
      return step.message || step.reason || ""
  }
}

interface Props {
  messages: ChatMessage[]
  language: string
  loading: boolean
  copiedKey: string | null
  /** The thinking block is only shown when the explicit thinking mode is on. */
  showReasoning?: boolean
  onCopy: (message: ChatMessage, key: string) => void
  /** Put a question back into the composer so it can be edited. */
  onEdit: (index: number) => void
  onRegenerate: () => void
  onRetry: (question: string) => void
  onOpenSource: (source: ChatSource) => void
  canOpenSource: (name: string) => boolean
}

/** The conversation itself: user bubbles, answers, reasoning and sources. */
export function ChatMessageList({
  messages, language, loading, copiedKey, showReasoning = true, onCopy, onEdit, onRegenerate, onRetry, onOpenSource, canOpenSource,
}: Props) {
  const { t } = useTranslation()

  let lastAssistantIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].type === "assistant" && !messages[i].error) { lastAssistantIndex = i; break }
  }

  return (
    <div className="space-y-6">
      {messages.filter(Boolean).map((message, idx) => {
        const isUser = message.type === "user"
        const key = message.id || message._id || `m${idx}`
        const isLastAssistant = idx === lastAssistantIndex && !message.streaming
        const waitingForFirstToken = message.streaming && !message.content && !message.reasoning
        const previousQuestion = (() => {
          for (let i = idx - 1; i >= 0; i--) if (messages[i].type === "user") return messages[i].content
          return ""
        })()

        return (
          <div key={key} className="space-y-2">
            {/* The row keeps a physical left-to-right layout: the question stays
                on the right and the answer on the left, in Persian as well.
                Only the text inside the bubbles follows the writing direction. */}
            <div dir="ltr" className={cn("flex gap-3", isUser ? "justify-end" : "justify-start")}>
              {!isUser && (
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                  {message.error
                    ? <AlertTriangle className="h-4 w-4 text-destructive" />
                    : <Bot className="h-4 w-4 text-primary" />}
                </div>
              )}

              <div className="min-w-0 max-w-[85%] sm:max-w-[80%]">
                <div
                  dir="auto"
                  className={cn(
                    "rounded-2xl px-4 py-3",
                    // Physical corners: the square one always points at the avatar.
                    isUser
                      ? "rounded-br-md bg-primary text-primary-foreground"
                      : message.error
                        ? "rounded-bl-md border border-destructive/40 bg-destructive/10 text-foreground"
                        : "rounded-bl-md bg-muted text-foreground",
                  )}
                >
                  {!isUser && showReasoning && (message.reasoning || (message.streaming && !message.content)) ? (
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
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
                      {t("chat.thinking")}
                    </span>
                  ) : (
                    <MarkdownText
                      text={message.content}
                      onCitation={(n) => {
                        const source = message.sources?.[n - 1]
                        if (source) onOpenSource(source)
                      }}
                    />
                  )}
                  {message.streaming && message.content && (
                    <span className="ms-0.5 inline-block h-4 w-2 animate-pulse rounded-sm bg-primary/50 align-middle" />
                  )}
                </div>

                {!isUser && message.fallback && (
                  <div className="mt-2 flex items-center gap-2 rounded-lg border border-amber-200/60 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-700/50 dark:bg-amber-900/20 dark:text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("chat.fallbackWarning")}</span>
                  </div>
                )}

                {message.error && previousQuestion && (
                  <div className="mt-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => onRetry(previousQuestion)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t("chat.retry")}
                    </Button>
                  </div>
                )}

                <div className={cn(
                  "mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground",
                  isUser ? "justify-end" : "justify-start",
                )}>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {formatClock(message.timestamp, language)}
                  </span>

                  {!!message.responseTime && (
                    <span className="inline-flex items-center gap-1">
                      <Zap className="h-3 w-3" />
                      {formatNumber(message.responseTime, language)} ms
                    </span>
                  )}

                  {!!message.tokensPerSecond && (
                    <span
                      className="inline-flex items-center gap-1"
                      title={message.tokenCount
                        ? t("chat.tokensPerSecondHint", { count: message.tokenCount })
                        : t("chat.tokensPerSecond")}
                    >
                      <Gauge className="h-3 w-3" />
                      {formatNumber(message.tokensPerSecond, language)} {t("chat.tokensPerSecondUnit")}
                    </span>
                  )}

                  {!isUser && message.model && !message.streaming && (
                    <Badge variant="outline" className="font-english text-[10px]" dir="ltr" title={t("chat.answeredBy", { model: message.model })}>
                      {message.model}
                    </Badge>
                  )}

                  {!isUser && message.cached && !message.streaming && (
                    <Badge variant="secondary" className="text-[10px]" title={t("chat.cachedAnswerHint")}>
                      {t("chat.cachedAnswer")}
                    </Badge>
                  )}

                  {!isUser && message.verification && !message.streaming && (
                    <Badge
                      variant={message.verification.grounded ? "secondary" : "destructive"}
                      className="text-[10px]"
                      title={message.verification.reasoning || t("chat.verificationHint")}
                    >
                      {message.verification.grounded
                        ? t("chat.verificationGrounded", { confidence: message.verification.confidence })
                        : t("chat.verificationNotGrounded", { confidence: message.verification.confidence })}
                    </Badge>
                  )}

                  {!isUser && !message.streaming && message.content && (
                    <button
                      type="button"
                      onClick={() => onCopy(message, key)}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-foreground"
                      aria-label={t("chat.copy")}
                      title={t("chat.copy")}
                    >
                      {copiedKey === key ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span className="hidden sm:inline">
                        {copiedKey === key ? t("chat.copied") : t("chat.copy")}
                      </span>
                    </button>
                  )}

                  {isUser && message.content && (
                    <>
                      <button
                        type="button"
                        onClick={() => onCopy(message, key)}
                        className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-foreground"
                        aria-label={t("chat.copy")}
                        title={t("chat.copy")}
                      >
                        {copiedKey === key ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span className="hidden sm:inline">
                          {copiedKey === key ? t("chat.copied") : t("chat.copy")}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onEdit(idx)}
                        className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-foreground"
                        aria-label={t("chat.editMessage")}
                        title={t("chat.editMessage")}
                      >
                        <Pencil className="h-3 w-3" />
                        <span className="hidden sm:inline">{t("chat.editMessage")}</span>
                      </button>
                    </>
                  )}

                  {isLastAssistant && !loading && (
                    <button
                      type="button"
                      onClick={onRegenerate}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:text-foreground"
                      aria-label={t("chat.regenerate")}
                      title={t("chat.regenerate")}
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span className="hidden sm:inline">{t("chat.regenerate")}</span>
                    </button>
                  )}
                </div>

                {/* The live trace of the agentic loop: what the model searched
                    and read before answering. Shown while streaming too — the
                    steps ARE the progress indicator of the loop. */}
                {!isUser && !!message.agentSteps?.length && (
                  <div
                    dir="auto"
                    className="mt-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2"
                  >
                    <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <Workflow className="h-3 w-3" />
                      {t("chat.agentSteps")} ({message.agentSteps.length})
                    </p>
                    <ol className="space-y-0.5">
                      {message.agentSteps.map((step, stepIndex) => (
                        <li key={stepIndex} className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                          {step.kind === "search"
                            ? <Search className="mt-0.5 h-3 w-3 shrink-0" />
                            : <span className="w-3 shrink-0 text-center">·</span>}
                          <span className="min-w-0 break-words">{agentStepText(step, t)}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {!!message.sources?.length && (
                  <SourcesBlock
                    sources={message.sources}
                    language={language}
                    onOpenSource={onOpenSource}
                    canOpenSource={canOpenSource}
                  />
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
  )
}

/** The per-answer sources block. Collapsed to a single line by default so a
    long answer doesn't spend the whole chat pane on its citations; the cards
    expand in place when the header is clicked. */
function SourcesBlock({
  sources, language, onOpenSource, canOpenSource,
}: {
  sources: ChatSource[]
  language: string
  onOpenSource: (source: ChatSource) => void
  canOpenSource: (name: string) => boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const docNames = [...new Set(sources.map((source) => source.document))]

  return (
    <div className="mt-3 space-y-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 text-start text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} />
        <span className="shrink-0">{t("chat.sources")} ({sources.length})</span>
        {!open && <span className="min-w-0 truncate opacity-75">· {docNames.join(" · ")}</span>}
      </button>
      {open && (
        <div className="grid gap-2">
          {sources.map((source, sourceIndex) => {
            const webUrl = source.url
            const isWeb = !!webUrl
            const canOpen = !isWeb && canOpenSource(source.document)
            const key = `${source.document}-${sourceIndex}`
            const shellClass =
              "group flex w-full flex-col rounded-lg border border-border bg-primary/5 p-3 text-start transition-colors hover:border-primary/40 hover:bg-primary/10"

            const body = (
              <>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    {/* The number the inline citations ([منبع N]) refer to. */}
                    <Badge variant="outline" className="shrink-0 text-xs tabular-nums">
                      {formatNumber(sourceIndex + 1, language)}
                    </Badge>
                    {isWeb ? (
                      <Globe className="h-3.5 w-3.5 shrink-0 text-primary" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-primary" />
                    )}
                    <span className="truncate text-sm font-medium text-foreground">{source.document}</span>
                    {webUrl && (
                      <span className="truncate text-xs text-muted-foreground">{hostOf(webUrl)}</span>
                    )}
                    {source.page ? (
                      <Badge variant="outline" className="text-xs">
                        {t("chat.page")} {formatNumber(source.page, language)}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Badge variant="secondary" className="text-xs">
                      {Math.round(source.relevance * 100)}%
                    </Badge>
                    {(isWeb || canOpen) && (
                      <span className="text-xs text-primary opacity-0 transition-opacity group-hover:opacity-100">
                        {t("chat.openSource")}
                      </span>
                    )}
                  </span>
                </div>
                <p className="line-clamp-2 text-xs leading-6 text-muted-foreground">{source.chunk}</p>
              </>
            )

            // A web source opens its page; a document source opens the viewer.
            return webUrl ? (
              <a
                key={key}
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={webUrl}
                className={shellClass}
              >
                {body}
              </a>
            ) : (
              <button
                key={key}
                type="button"
                onClick={() => onOpenSource(source)}
                className={shellClass}
              >
                {body}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
