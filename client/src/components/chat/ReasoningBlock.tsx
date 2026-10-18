import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Brain, Check, Copy, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatNumber } from "@/lib/format"

interface ReasoningBlockProps {
  reasoning?: string
  streaming?: boolean
  hasAnswer?: boolean
}

function estimateTokens(text: string) {
  // Rough display-only estimate (~4 chars per token for Latin, ~1.5 for CJK/Arabic scripts)
  const s = text || ""
  if (!s) return 0
  const cjk = (s.match(/[\u0600-\u06FF\u0750-\u077F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/g) || []).length
  const rest = s.length - cjk
  return Math.max(1, Math.round(cjk / 1.5 + rest / 4))
}

export function ReasoningBlock({ reasoning, streaming, hasAnswer }: ReasoningBlockProps) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const text = (reasoning || "").trim()
  const live = !!streaming && !hasAnswer
  // Show while thinking, or afterwards when there is something to show
  if (!live && !text) return null
  const tokens = estimateTokens(text)

  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard unavailable */ }
  }

  return (
    <details
      className="mb-3 rounded-md border border-primary/25 bg-primary/[0.04] px-3 py-2"
      open={open || live}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="flex cursor-pointer select-none items-center gap-1.5 text-xs font-medium text-foreground">
        {live ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
        ) : (
          <Brain className="h-3.5 w-3.5 text-primary" />
        )}
        {live ? t("chat.reasoningLive") : t("chat.reasoningTitle")}
        {!live && tokens > 0 && (
          <span className="font-normal text-muted-foreground" dir="auto">
            · {t("chat.reasoningTokens", { defaultValue: "{{count}} tokens", count: formatNumber(tokens, i18n.language) })}
          </span>
        )}
        {!live && text && (
          <button
            type="button"
            onClick={copy}
            title={t("chat.reasoningCopy")}
            className="ms-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {copied ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
            {copied ? t("chat.reasoningCopied") : t("chat.reasoningCopy")}
          </button>
        )}
      </summary>
      <div
        dir="auto"
        className={cn(
          "mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap text-xs leading-6 text-muted-foreground",
          live && "animate-pulse"
        )}
      >
        {text || (live ? "…" : "")}
      </div>
    </details>
  )
}
