import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { FileText, Upload, RotateCcw, Trash2, Download, RefreshCw, Eye } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useToast } from "@/hooks/useToast"
import { formatFileSize, formatNumber, formatPercent, formatDate } from "@/lib/format"
import { deleteDocument, downloadDocument, getDocuments, reprocessDocument } from "@/api/documents"
import { DocumentUpload } from "@/components/documents/DocumentUpload"
import { DocumentViewer, type DocumentViewerDocument } from "@/components/documents/DocumentViewer"

interface DocumentItem {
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

interface DocumentManagerProps {
  /** Title of the block (the settings page adds its own heading). */
  className?: string
  /** Called when a document was added, removed or re-processed. */
  onChanged?: () => void
}

/**
 * A compact list of the documents with their live processing progress.
 * Used in the settings, where the full documents page is too much.
 */
export function DocumentManager({ className, onChanged }: DocumentManagerProps) {
  const { t, i18n } = useTranslation()
  const { toast } = useToast()
  const [documents, setDocuments] = useState<DocumentItem[]>([])
  const [loading, setLoading] = useState(true)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [reprocessAllOpen, setReprocessAllOpen] = useState(false)
  const [viewerDoc, setViewerDoc] = useState<DocumentItem | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await getDocuments()
      const list: DocumentItem[] = res?.documents || []
      setDocuments(list)
      return list
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      toast({ title: t("common.error"), description: msg, variant: "destructive" })
      return []
    } finally {
      setLoading(false)
    }
  }, [t, toast])

  useEffect(() => {
    void load()
  }, [load])

  // Keep the progress bars alive while a document is being processed.
  useEffect(() => {
    if (!documents.some((doc) => doc.status === "processing")) return
    const interval = window.setInterval(() => {
      if (document.visibilityState === "hidden") return
      void load()
    }, 1500)
    return () => window.clearInterval(interval)
  }, [documents, load])

  const handleReprocess = async (documentId: string) => {
    setBusyId(documentId)
    try {
      await reprocessDocument(documentId)
      toast({ title: t("common.success"), description: t("documents.processing") })
      await load()
      onChanged?.()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      toast({ title: t("documents.error"), description: msg, variant: "destructive" })
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (document: DocumentItem) => {
    setBusyId(document._id)
    try {
      await deleteDocument(document._id)
      toast({ title: t("documents.deleteSuccess") })
      await load()
      onChanged?.()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      toast({ title: t("common.error"), description: msg, variant: "destructive" })
    } finally {
      setBusyId(null)
    }
  }

  const handleDownload = async (document: DocumentItem) => {
    try {
      await downloadDocument(document._id, document.name)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      toast({ title: t("common.error"), description: msg, variant: "destructive" })
    }
  }

  const handleReprocessAll = async () => {
    setReprocessAllOpen(false)
    setBusyId("__all__")
    const targets = documents.filter((doc) => doc.status !== "processing")
    let failed = 0
    for (const doc of targets) {
      try {
        await reprocessDocument(doc._id)
      } catch {
        failed += 1
      }
    }
    setBusyId(null)
    if (failed > 0) {
      toast({
        title: t("common.error"),
        description: t("settings.reprocessAllPartial", { count: failed }),
        variant: "destructive",
      })
    } else {
      toast({ title: t("common.success"), description: t("settings.reprocessAllStarted") })
    }
    await load()
    onChanged?.()
  }

  const statusBadgeClass = (status: string) => {
    switch (status) {
      case "processed": return "border-transparent bg-emerald-600 text-white dark:bg-emerald-500 dark:text-emerald-950"
      case "processing": return "border-transparent bg-amber-500 text-white dark:text-amber-950"
      case "error": return "border-transparent bg-destructive text-destructive-foreground"
      default: return "bg-muted text-foreground"
    }
  }

  const processingCount = documents.filter((doc) => doc.status === "processing").length
  const totalChunks = documents.reduce((sum, doc) => sum + (doc.chunks || 0), 0)

  return (
    <div className={className}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-medium text-foreground">{t("settings.documentsTitle")}</p>
          <p className="text-xs text-muted-foreground">
            {t("documents.summary", { total: formatNumber(documents.length, i18n.language), processing: formatNumber(processingCount, i18n.language) })}
            {totalChunks > 0 && ` • ${formatNumber(totalChunks, i18n.language)} ${t("documents.chunks")}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} title={t("settings.refreshDocuments")}>
            <RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setReprocessAllOpen(true)}
            disabled={documents.length === 0 || processingCount > 0}
            title={t("settings.reprocessAll")}
          >
            <RotateCcw className="me-2 h-4 w-4" />
            {t("settings.reprocessAll")}
          </Button>
          <Button size="sm" onClick={() => setUploadOpen(true)}>
            <Upload className="me-2 h-4 w-4" />
            {t("documents.uploadTitle")}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="mt-4 space-y-2">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-14 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
      ) : documents.length === 0 ? (
        <div className="mt-4 flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center">
          <FileText className="h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">{t("documents.noDocuments")}</p>
          <p className="text-xs text-muted-foreground">{t("documents.uploadFirst")}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => setUploadOpen(true)}>
            <Upload className="me-2 h-4 w-4" />
            {t("documents.uploadTitle")}
          </Button>
        </div>
      ) : (
        <ul className="mt-4 space-y-2">
          {documents.map((doc) => (
            <li
              key={doc._id}
              className="flex flex-col gap-3 rounded-lg border border-border bg-background/40 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <FileText className="h-4 w-4 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground" title={doc.name}>{doc.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {doc.type.toUpperCase()} • {formatFileSize(doc.size, i18n.language)} • {formatDate(doc.uploadedAt, i18n.language)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 sm:justify-end">
                <div className="flex flex-col items-start gap-1">
                  <div className="flex items-center gap-2">
                    <Badge className={statusBadgeClass(doc.status)}>{t(`documents.${doc.status}`)}</Badge>
                    {doc.status === "processed" && doc.chunks ? (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {formatNumber(doc.chunks, i18n.language)} {t("documents.chunks")}
                      </span>
                    ) : null}
                  </div>
                  {doc.status === "processing" && (
                    <div className="flex items-center gap-2">
                      <Progress value={doc.processingProgress ?? 0} className="h-1.5 w-24" />
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {formatPercent(doc.processingProgress ?? 0, i18n.language)}
                      </span>
                    </div>
                  )}
                  {doc.status === "error" && doc.errorMessage && (
                    <p className="line-clamp-1 max-w-56 text-xs text-destructive" title={doc.errorMessage}>{doc.errorMessage}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    title={t("documents.viewDocument")}
                    onClick={() => setViewerDoc(doc)}
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                  {doc.status === "error" && (
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8"
                      disabled={busyId === doc._id}
                      title={t("documents.reprocess")}
                      onClick={() => void handleReprocess(doc._id)}
                    >
                      <RotateCcw className="h-4 w-4" />
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    title={t("documents.download")}
                    onClick={() => void handleDownload(doc)}
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={busyId === doc._id}
                    title={t("documents.delete")}
                    onClick={() => void handleDelete(doc)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {uploadOpen && (
        <DocumentUpload
          onClose={() => setUploadOpen(false)}
          onUploadComplete={() => {
            setUploadOpen(false)
            void load()
            onChanged?.()
          }}
        />
      )}

      {viewerDoc && (
        <DocumentViewer
          document={{ ...viewerDoc, status: viewerDoc.status as DocumentViewerDocument["status"] }}
          onClose={() => setViewerDoc(null)}
        />
      )}

      <AlertDialog open={reprocessAllOpen} onOpenChange={setReprocessAllOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.reprocessAllTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.reprocessAllDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("upload.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleReprocessAll()}>{t("settings.reprocessAll")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
