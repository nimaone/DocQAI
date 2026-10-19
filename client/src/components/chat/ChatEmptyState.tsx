import { Bot, FileSearch, MessageSquarePlus } from "lucide-react"
import { useTranslation } from "react-i18next"

const SUGGESTION_KEYS = [
  "chat.suggestionSummary",
  "chat.suggestionFind",
  "chat.suggestionCompare",
  "chat.suggestionAction",
]

interface Props {
  onSuggestion: (text: string) => void
  /** Name of the model that will answer, shown as a hint. */
  modelLabel?: string
  /** How many documents are in scope. */
  documentCount: number
  ragEnabled: boolean
}

/** The welcome screen: what the assistant can do and a few ready-made questions. */
export function ChatEmptyState({ onSuggestion, modelLabel, documentCount, ragEnabled }: Props) {
  const { t } = useTranslation()

  return (
    <div className="flex h-full flex-col items-center justify-center py-8 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
        <Bot className="h-6 w-6 text-primary" />
      </div>
      <h3 className="mb-1 text-lg font-semibold text-foreground">{t("chat.startConversation")}</h3>
      <p className="max-w-md text-muted-foreground">{t("chat.askMeAnything")}</p>

      <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-[11px] text-muted-foreground">
        {modelLabel && (
          <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5">
            {t("chat.answeredBy", { model: modelLabel })}
          </span>
        )}
        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5">
          <FileSearch className="h-3 w-3" />
          {ragEnabled
            ? t("chat.documentsInScope", { count: documentCount })
            : t("chat.ragOff")}
        </span>
      </div>

      <div className="mt-6 grid w-full max-w-lg gap-2 sm:grid-cols-2">
        {SUGGESTION_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => onSuggestion(t(key))}
            className="flex items-start gap-2 rounded-lg border border-border bg-background px-3 py-2.5 text-start text-xs leading-6 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <MessageSquarePlus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
            <span>{t(key)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
