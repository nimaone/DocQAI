import { useEffect, useRef } from "react"
import { Database, Globe, Loader2, Send, Square, Zap } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

interface Props {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  onEditLast: () => void
  canEditLast: boolean
  loading: boolean
  /** Toolbar: the model picker (rendered by the page so it owns the data). */
  toolbar?: React.ReactNode
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>
  useRag: boolean
  onUseRagChange: (value: boolean) => void
  /** Also search the web and add the live pages as sources. */
  webSearch: boolean
  onWebSearchChange: (value: boolean) => void
  think: boolean
  onThinkChange: (value: boolean) => void
  thinkSupported: boolean
  stream: boolean
  onStreamChange: (value: boolean) => void
  embeddingLabel?: string
  embeddingTitle?: string
}

/** A pill toggle used in the composer toolbar. */
function Toggle({
  on, onClick, label, title, disabled, icon,
}: { on: boolean; onClick: () => void; label: string; title?: string; disabled?: boolean; icon?: React.ReactNode }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      title={disabled ? t("chat.modelNotSupportThinking") : title}
      disabled={disabled}
      aria-pressed={on}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
        disabled
          ? "cursor-not-allowed border-border/50 text-muted-foreground/40 line-through"
          : on
            ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/20"
            : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", on && !disabled ? "bg-primary" : "bg-muted-foreground/40")} />
      {icon}
      {label}
    </button>
  )
}

/** The input area: toolbar, text field and the send/stop button. */
export function ChatComposer({
  value, onChange, onSend, onStop, onEditLast, canEditLast, loading, toolbar, textareaRef: externalRef,
  useRag, onUseRagChange, webSearch, onWebSearchChange,
  think, onThinkChange, thinkSupported, stream, onStreamChange,
  embeddingLabel, embeddingTitle,
}: Props) {
  const { t } = useTranslation()
  const localRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = externalRef || localRef

  // Auto-grow up to ~5 lines
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [value, textareaRef])

  useEffect(() => {
    textareaRef.current?.focus()
  }, [textareaRef])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      onSend()
      return
    }
    if (e.key === "Escape" && loading) {
      e.preventDefault()
      onStop()
      return
    }
    // Edit the previous question: ↑ on an empty box
    if (e.key === "ArrowUp" && value === "" && canEditLast) {
      e.preventDefault()
      onEditLast()
    }
  }

  return (
    <div className="space-y-2 border-t border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {toolbar}

        <Toggle
          on={useRag}
          onClick={() => onUseRagChange(!useRag)}
          label="RAG"
          title={t("chat.ragMode")}
        />
        <Toggle
          on={webSearch}
          onClick={() => onWebSearchChange(!webSearch)}
          label={t("chat.search")}
          title={t("chat.searchMode")}
          icon={<Globe className="h-3 w-3" />}
        />
        <Toggle
          on={think}
          onClick={() => onThinkChange(!think)}
          label={t("chat.think")}
          title={t("chat.thinkMode")}
          disabled={!thinkSupported}
        />
        <Toggle
          on={stream}
          onClick={() => onStreamChange(!stream)}
          label={t("chat.stream")}
          title={t("chat.streamMode")}
          icon={<Zap className="h-3 w-3" />}
        />

        {embeddingLabel && useRag && (
          <span
            title={embeddingTitle}
            className="hidden max-w-52 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground sm:flex"
          >
            <Database className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{embeddingLabel}</span>
          </span>
        )}
      </div>

      <div className="flex items-end gap-2">
        <Textarea
          ref={textareaRef as React.RefObject<HTMLTextAreaElement>}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("chat.sendMessage")}
          aria-label={t("chat.sendMessage")}
          className="max-h-40 min-h-[44px] flex-1 resize-none py-2.5"
        />
        {loading && (
          <Button
            type="button"
            variant="outline"
            onClick={onStop}
            aria-label={t("chat.stop")}
            title={t("chat.stop")}
            className="h-11 w-11 shrink-0"
          >
            <Square className="h-4 w-4" />
          </Button>
        )}
        <Button
          type="button"
          onClick={onSend}
          disabled={!value.trim() || loading}
          aria-label={t("chat.send")}
          title={t("chat.send")}
          className="h-11 w-11 shrink-0"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </div>

      <p className="hidden text-[11px] text-muted-foreground sm:block">
        {t("chat.composerHint")}
      </p>
    </div>
  )
}
