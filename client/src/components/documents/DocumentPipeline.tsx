import { Check, CircleDashed, Loader2, TriangleAlert } from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

type DocumentStatus = "processing" | "processed" | "error"

interface DocumentPipelineProps {
  status: DocumentStatus
  chunks?: number
}

/**
 * Three-step view of how a document moves through the pipeline.
 *
 * The API only exposes `status`, `processingProgress` and the chunk count, so the
 * steps are derived from data we actually have instead of guessing percentages:
 * a non-zero chunk count means extraction + chunking finished.
 */
export function DocumentPipeline({ status, chunks = 0 }: DocumentPipelineProps) {
  const { t } = useTranslation()

  const chunked = chunks > 0 || status === "processed"
  const embedded = status === "processed"
  const failedStep = status === "error" ? (chunked ? 2 : 1) : -1

  const steps = [
    { label: t('documents.pipelineUpload'), done: true },
    { label: t('documents.pipelineChunk'), done: chunked },
    { label: t('documents.pipelineEmbed'), done: embedded },
  ]

  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {steps.map((step, index) => {
        const failed = index === failedStep
        const active = !step.done && !failed && status === "processing"
        return (
          <li
            key={step.label}
            className={cn(
              "inline-flex items-center gap-1",
              step.done && "text-foreground",
              failed && "text-destructive",
            )}
          >
            {step.done ? (
              <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
            ) : failed ? (
              <TriangleAlert className="h-3 w-3" />
            ) : active ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CircleDashed className="h-3 w-3" />
            )}
            {step.label}
          </li>
        )
      })}
    </ul>
  )
}
