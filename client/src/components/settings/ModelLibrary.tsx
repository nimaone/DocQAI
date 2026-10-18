import { useTranslation } from "react-i18next"
import { AlertTriangle, Check, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { formatFileSize, formatNumber } from "@/lib/format"
import type { ModelEntry } from "@/api/settings"

interface ModelLibraryProps {
  models: ModelEntry[]
  /** Currently selected model path (settings.modelName / settings.embeddingModel). */
  selectedPath: string
  onSelect: (path: string) => void
  onRemove: (model: ModelEntry) => void
  /** Exact thinking support of the currently loaded model, keyed by path. Overrides the name-based hint. */
  thinkingByPath?: Record<string, boolean | null>
}

/**
 * The list of models the user added: only the model name is shown — the full
 * path stays in the tooltip, where it is useful but not in the way.
 * Next to each chat model a thinking badge shows whether it supports
 * reasoning (exact value for the loaded model, name-based hint otherwise).
 */
export function ModelLibrary({ models, selectedPath, onSelect, onRemove, thinkingByPath }: ModelLibraryProps) {
  const { t, i18n } = useTranslation()
  const samePath = (a?: string, b?: string) =>
    String(a || "").replace(/\//g, "\\").toLowerCase() === String(b || "").replace(/\//g, "\\").toLowerCase()

  if (models.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center">
        <p className="text-sm font-medium">{t("settings.noModelsYet")}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t("settings.noModelsYetHint")}</p>
      </div>
    )
  }

  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
      {models.map((model) => {
        const active = samePath(model.name, selectedPath)
        const missing = model.status === "missing"
        const isChat = (model.kind || "chat") === "chat"
        const overrideKey = Object.keys(thinkingByPath || {}).find((k) => samePath(k, model.name))
        const thinking = overrideKey ? (thinkingByPath as Record<string, boolean | null>)[overrideKey] : model.supportsThinking
        return (
          <li
            key={model.id || model.path}
            className={cn("flex items-center gap-3 px-3 py-2.5", active ? "bg-primary/5" : "hover:bg-muted/40")}
          >
            <button
              type="button"
              onClick={() => onSelect(model.name)}
              className="flex min-w-0 flex-1 items-center gap-3 text-start"
              aria-pressed={active}
              title={model.path}
            >
              <span
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                  active ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
                )}
                aria-hidden
              >
                {active && <Check className="h-3 w-3" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium" dir="auto">{model.displayName}</span>
                  {active && (
                    <Badge className="bg-primary/10 text-primary border-primary/30 text-[10px] py-0">
                      {t("settings.modelInUse")}
                    </Badge>
                  )}
                  {isChat && thinking === true && (
                    <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40 text-[10px] py-0">
                      {t("settings.modelThinkingSupported")}
                    </Badge>
                  )}
                  {isChat && thinking === false && (
                    <Badge variant="outline" className="text-muted-foreground text-[10px] py-0">
                      {t("settings.modelThinkingNotSupported")}
                    </Badge>
                  )}
                  {missing && (
                    <Badge variant="outline" className="border-amber-500/40 text-amber-600 dark:text-amber-400 text-[10px] py-0 gap-1">
                      <AlertTriangle className="h-3 w-3" />
                      {t("settings.fileMissing")}
                    </Badge>
                  )}
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {model.quantization && <span dir="ltr">{model.quantization}</span>}
                  {model.parameterLabel && <span dir="ltr">{model.parameterLabel}</span>}
                  {!!model.contextLength && (
                    <span dir="ltr">
                      {t("settings.modelContextLabel")}{" "}
                      {formatNumber(model.contextLength, i18n.language, { notation: "compact", maximumFractionDigits: 1 })}
                    </span>
                  )}
                  {model.size && (
                    <span dir="ltr">{model.sizeBytes ? formatFileSize(model.sizeBytes, i18n.language) : model.size}</span>
                  )}
                </span>
              </span>
            </button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
              onClick={() => onRemove(model)}
              title={t("settings.removeModel")}
              aria-label={t("settings.removeModel")}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </li>
        )
      })}
    </ul>
  )
}
