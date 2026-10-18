import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { AlertCircle, FolderOpen, Loader2, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { addModelToLibrary, discoverModels, ModelLibraryError, type ModelEntry } from "@/api/settings"
import { formatFileSize, formatNumber } from "@/lib/format"

const LAST_FOLDER_KEY = "docqai_last_model_folder"

interface AddModelDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdded: (model: ModelEntry) => void
}

/** Meta chips shared by the candidate list (name is shown separately). */
function ModelMeta({ model }: { model: ModelEntry }) {
  const { t, i18n } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
      {(model.kind || "chat") === "chat" && model.supportsThinking === true && (
        <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40 px-1.5 py-0 text-[10px]">
          {t("settings.modelThinkingSupported")}
        </Badge>
      )}
      {(model.kind || "chat") === "chat" && model.supportsThinking === false && (
        <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
          {t("settings.modelThinkingNotSupported")}
        </Badge>
      )}
      {model.quantization && (
        <Badge variant="outline" className="font-english px-1.5 py-0 text-[10px]" dir="ltr">
          {model.quantization}
        </Badge>
      )}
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
    </div>
  )
}

export function AddModelDialog({ open, onOpenChange, onAdded }: AddModelDialogProps) {
  const { t, i18n } = useTranslation()
  const [folder, setFolder] = useState("")
  const [scanning, setScanning] = useState(false)
  const [addingPath, setAddingPath] = useState<string | null>(null)
  const [candidates, setCandidates] = useState<ModelEntry[]>([])
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setCandidates([])
    setError(null)
    setScanning(false)
    setAddingPath(null)
    setFolder(localStorage.getItem(LAST_FOLDER_KEY) || "")
    // Focus after the dialog animation settles
    const id = window.setTimeout(() => inputRef.current?.focus(), 60)
    return () => window.clearTimeout(id)
  }, [open])

  const errorMessage = (err: unknown) => {
    if (err instanceof ModelLibraryError) {
      switch (err.code) {
        case "NOT_FOUND": return t("settings.folderNotFound")
        case "NOT_DIRECTORY": return t("settings.folderInvalid")
        case "DRIVE_ROOT": return t("settings.driveRootHint")
        case "NOT_GGUF": return t("settings.noModelsInFolder")
        default: return err.message
      }
    }
    return err instanceof Error ? err.message : String(err)
  }

  const addCandidate = async (model: ModelEntry) => {
    setAddingPath(model.path)
    setError(null)
    try {
      const res = await addModelToLibrary(model.path)
      localStorage.setItem(LAST_FOLDER_KEY, folder)
      onAdded(res.model)
      onOpenChange(false)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setAddingPath(null)
    }
  }

  const scan = async () => {
    const value = folder.trim()
    if (!value) return
    setScanning(true)
    setError(null)
    setCandidates([])
    try {
      const res = await discoverModels(value)
      const found = res.candidates || []
      localStorage.setItem(LAST_FOLDER_KEY, value)
      if (found.length === 0) {
        setError(t("settings.noModelsInFolder"))
        return
      }
      // Unambiguous: exactly one model and it is new → add it right away.
      if (found.length === 1 && !found[0].alreadyAdded) {
        setCandidates(found)
        await addCandidate(found[0])
        return
      }
      setCandidates(found)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setScanning(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-primary" />
            {t("settings.addModelTitle")}
          </DialogTitle>
          <DialogDescription>{t("settings.addModelDescription")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="model-folder">{t("settings.folderPath")}</Label>
            <div className="flex gap-2">
              <Input
                id="model-folder"
                ref={inputRef}
                dir="ltr"
                className="font-english text-start"
                placeholder={t("settings.folderPathPlaceholder")}
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    void scan()
                  }
                }}
              />
              <Button type="button" onClick={() => void scan()} disabled={scanning || !folder.trim()} className="shrink-0">
                {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderOpen className="h-4 w-4" />}
                <span className="ms-1 hidden sm:inline">{scanning ? t("settings.scanning") : t("settings.scanFolder")}</span>
              </Button>
            </div>
          </div>

          {error && (
            <p className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </p>
          )}

          {candidates.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                {candidates.length === 1 ? t("settings.detectedModel") : t("settings.foundInFolder", { count: formatNumber(candidates.length, i18n.language) })}
              </p>
              <ul className="max-h-64 space-y-2 overflow-y-auto pe-1">
                {candidates.map((model) => (
                  <li
                    key={model.path}
                    className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 p-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="truncate text-sm font-medium" title={model.path}>{model.displayName}</p>
                      <ModelMeta model={model} />
                    </div>
                    {model.alreadyAdded ? (
                      <Badge variant="outline" className="shrink-0 text-muted-foreground">{t("settings.alreadyInLibrary")}</Badge>
                    ) : (
                      <Button
                        size="sm"
                        className="shrink-0"
                        disabled={!!addingPath}
                        onClick={() => void addCandidate(model)}
                      >
                        {addingPath === model.path ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                        <span className="ms-1">{t("settings.addToLibrary")}</span>
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!error && candidates.length === 0 && (
            <p className="text-xs text-muted-foreground">{t("settings.addModelHint")}</p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
