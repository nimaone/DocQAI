import { useEffect, useMemo, useState } from "react"
import {
  Upload, FileText, Trash2, Eye, Download, Search, Link2, Brain, RotateCcw,
  MoreHorizontal, ArrowUp, ArrowDown, ChevronsUpDown,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { DocumentUpload } from "@/components/documents/DocumentUpload"
import { DocumentViewer } from "@/components/documents/DocumentViewer"
import { DocumentPipeline } from "@/components/documents/DocumentPipeline"
import { getDocuments, deleteDocument, checkDocumentEmbedding, createDocumentEmbeddings, downloadDocument, reprocessDocument } from "@/api/documents"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { formatDate, formatFileSize, formatNumber, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"

interface Document {
  _id: string
  name: string
  type: string
  size: number
  uploadedAt: string
  status: "processing" | "processed" | "error"
  processingProgress?: number
  chunks?: number
  errorMessage?: string
}

type SortKey = "name" | "size" | "uploadedAt" | "status"

export function DocumentsPage() {
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const [documents, setDocuments] = useState<Document[]>([])
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [selectedDocument, setSelectedDocument] = useState<Document | null>(null)
  const [showUpload, setShowUpload] = useState(false)
  const [documentToDelete, setDocumentToDelete] = useState<Document | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "uploadedAt", dir: "desc" })

  useEffect(() => {
    loadDocuments()
  }, [])

  // Keep progress bars live while any document is still processing.
  // The polling pauses in a hidden tab and refreshes as soon as it is visible again.
  useEffect(() => {
    if (!documents.some(doc => doc.status === "processing")) return
    const interval = window.setInterval(() => {
      if (document.visibilityState === "hidden") return
      void loadDocuments()
    }, 1500)
    return () => window.clearInterval(interval)
  }, [documents])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void loadDocuments()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [])

  const loadDocuments = async () => {
    try {
      const response = await getDocuments()
      setDocuments(response?.documents || [])
    } catch (error) {
      console.error("Error loading documents:", error)
      toast({
        title: t('common.error'),
        description: t('documents.loadFailed'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteDocument = async (document: Document) => {
    try {
      await deleteDocument(document._id)
      setDocuments(prev => prev.filter(doc => doc._id !== document._id))
      toast({ title: t('common.success'), description: t('documents.deleteSuccess') })
    } catch (error) {
      console.error("Error deleting document:", error)
      toast({ title: t('common.error'), description: t('documents.deleteFailed'), variant: "destructive" })
    }
  }

  const handleCheckEmbedding = async (document: Document) => {
    try {
      const res = await checkDocumentEmbedding(document._id)
      toast({
        title: t('documents.embeddingUpdate'),
        description: `${res.message} • ${res.embeddedCount}/${res.totalChunks} ${t('documents.chunks')} • dim=${res.vectorDim}`,
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast({ title: t('documents.embeddingCheckFailed'), description: msg, variant: 'destructive' })
    }
  }

  const handleCreateEmbeddings = async (documentId: string) => {
    try {
      const res = await createDocumentEmbeddings(documentId)
      toast({ title: t('documents.createEmbeddings'), description: res.message })
      await loadDocuments()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast({ title: t('documents.embeddingCreateFailed'), description: msg, variant: 'destructive' })
    }
  }

  // Authenticated download: window.open() cannot send the JWT, so we fetch a blob instead
  const handleDownload = async (document: Document) => {
    try {
      await downloadDocument(document._id, document.name)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast({ title: t('common.error'), description: msg, variant: 'destructive' })
    }
  }

  const handleReprocess = async (documentId: string) => {
    try {
      await reprocessDocument(documentId)
      toast({ title: t('common.success'), description: t('documents.processing') })
      await loadDocuments()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast({ title: t('documents.error'), description: msg, variant: 'destructive' })
    }
  }

  const filteredDocuments = documents.filter(doc => {
    const matchesSearch = doc.name.toLowerCase().includes(searchTerm.toLowerCase())
    const matchesStatus = statusFilter === "all" || doc.status === statusFilter
    return matchesSearch && matchesStatus
  })

  const sortedDocuments = useMemo(() => {
    const list = [...filteredDocuments]
    list.sort((a, b) => {
      let result = 0
      switch (sort.key) {
        case "name":
          result = a.name.localeCompare(b.name, i18n.language.startsWith("fa") ? "fa" : "en")
          break
        case "size":
          result = a.size - b.size
          break
        case "status":
          result = a.status.localeCompare(b.status)
          break
        default:
          result = new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime()
      }
      return sort.dir === "asc" ? result : -result
    })
    return list
  }, [filteredDocuments, sort, i18n.language])

  const processingCount = documents.filter(doc => doc.status === "processing").length

  const toggleSort = (key: SortKey) => {
    setSort(prev => prev.key === key
      ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
      : { key, dir: key === "name" ? "asc" : "desc" })
  }

  const sortHeader = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => toggleSort(key)}
      className={cn(
        "inline-flex items-center gap-1 transition-colors hover:text-foreground",
        sort.key === key && "text-foreground",
      )}
      aria-label={label}
    >
      {label}
      {sort.key !== key ? (
        <ChevronsUpDown className="h-3 w-3 opacity-50" />
      ) : sort.dir === "asc" ? (
        <ArrowUp className="h-3 w-3" />
      ) : (
        <ArrowDown className="h-3 w-3" />
      )}
    </button>
  )

  const statusBadgeClass = (status: string) => {
    switch (status) {
      case "processed": return "border-transparent bg-emerald-600 text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-500"
      case "processing": return "border-transparent bg-amber-500 text-white hover:bg-amber-500 dark:text-amber-950"
      case "error": return "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive"
      default: return "bg-muted text-foreground"
    }
  }

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 w-1/3 rounded bg-muted"></div>
        <div className="h-10 rounded bg-muted"></div>
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-14 rounded bg-muted"></div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('documents.title')}
          </h1>
          <p className="text-muted-foreground">
            {t('documents.uploadDescription')}
          </p>
        </div>
        <Button onClick={() => setShowUpload(true)} className="shrink-0">
          <Upload className="me-2 h-4 w-4" />
          {t('documents.uploadTitle')}
        </Button>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t('documents.searchPlaceholder')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            aria-label={t('documents.searchPlaceholder')}
            className="ps-10"
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-full sm:w-48" aria-label={t('documents.filterByStatus')}>
            <SelectValue placeholder={t('documents.filterByStatus')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('documents.allStatus')}</SelectItem>
            <SelectItem value="processed">{t('documents.processed')}</SelectItem>
            <SelectItem value="processing">{t('documents.processing')}</SelectItem>
            <SelectItem value="error">{t('documents.error')}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {filteredDocuments.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {t('documents.summary', {
              total: formatNumber(filteredDocuments.length, i18n.language),
              processing: formatNumber(processingCount, i18n.language),
            })}
          </p>

          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="text-start">{sortHeader("name", t('documents.fileName'))}</TableHead>
                  <TableHead className="hidden whitespace-nowrap text-start sm:table-cell sm:w-[9%]">{sortHeader("size", t('documents.fileSize'))}</TableHead>
                  <TableHead className="hidden whitespace-nowrap text-start lg:table-cell lg:w-[13%]">{sortHeader("uploadedAt", t('documents.uploadDate'))}</TableHead>
                  <TableHead className="w-[40%] text-start sm:w-[28%]">{sortHeader("status", t('documents.status'))}</TableHead>
                  <TableHead className="hidden whitespace-nowrap text-end md:table-cell md:w-[7%]">{t('documents.chunks')}</TableHead>
                  <TableHead className="text-end">{t('documents.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedDocuments.map((document) => (
                  <TableRow key={document._id}>
                    <TableCell className="min-w-0 sm:w-[34%] sm:min-w-[170px]">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary/10">
                          <FileText className="h-4 w-4 text-primary" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground" title={document.name}>
                            {document.name}
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground sm:hidden">
                            {document.type.toUpperCase()} · {formatFileSize(document.size, i18n.language)} · {formatDate(document.uploadedAt, i18n.language)}
                          </p>
                        </div>
                      </div>
                    </TableCell>

                    <TableCell className="hidden whitespace-nowrap text-sm tabular-nums text-muted-foreground sm:table-cell">
                      {formatFileSize(document.size, i18n.language)}
                    </TableCell>

                    <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground lg:table-cell">
                      {formatDate(document.uploadedAt, i18n.language)}
                    </TableCell>

                    <TableCell>
                      <div className="flex flex-col items-start gap-1.5">
                        <Badge className={statusBadgeClass(document.status)}>
                          {t(`documents.${document.status}`)}
                        </Badge>

                        {document.status === "processing" && (
                          <div className="flex items-center gap-2">
                            <Progress value={document.processingProgress ?? 0} className="h-1.5 w-20" />
                            <span className="text-xs tabular-nums text-muted-foreground">
                              {formatPercent(document.processingProgress ?? 0, i18n.language)}
                            </span>
                          </div>
                        )}

                        {document.status !== "processed" && (
                          <div className="hidden sm:block">
                            <DocumentPipeline status={document.status} chunks={document.chunks} />
                          </div>
                        )}

                        {document.status === "error" && document.errorMessage && (
                          <p className="line-clamp-2 max-w-56 text-xs text-destructive" title={document.errorMessage}>
                            {document.errorMessage}
                          </p>
                        )}
                      </div>
                    </TableCell>

                    <TableCell className="hidden whitespace-nowrap text-end text-sm tabular-nums text-muted-foreground md:table-cell">
                      {document.chunks ? formatNumber(document.chunks, i18n.language) : "—"}
                    </TableCell>

                    <TableCell className="w-[1%] whitespace-nowrap px-2 text-end sm:px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setSelectedDocument(document)}
                          className="hidden gap-1.5 sm:inline-flex"
                        >
                          <Eye className="h-4 w-4" />
                          <span className="hidden sm:inline">{t('documents.view')}</span>
                        </Button>

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="outline"
                              size="icon"
                              className="h-9 w-9"
                              aria-label={t('common.more')}
                              title={t('common.more')}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-56">
                            <DropdownMenuItem onClick={() => setSelectedDocument(document)} className="gap-2 sm:hidden">
                              <Eye className="h-4 w-4" />
                              {t('documents.view')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => void handleDownload(document)} className="gap-2">
                              <Download className="h-4 w-4" />
                              {t('documents.download')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => void handleCreateEmbeddings(document._id)} className="gap-2">
                              <Brain className="h-4 w-4" />
                              {t('documents.createEmbeddings')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => void handleCheckEmbedding(document)} className="gap-2">
                              <Link2 className="h-4 w-4" />
                              {t('documents.checkEmbedding')}
                            </DropdownMenuItem>
                            {document.status === "error" && (
                              <DropdownMenuItem onClick={() => void handleReprocess(document._id)} className="gap-2">
                                <RotateCcw className="h-4 w-4" />
                                {t('documents.reprocess')}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => setDocumentToDelete(document)}
                              className="gap-2 text-destructive focus:text-destructive"
                            >
                              <Trash2 className="h-4 w-4" />
                              {t('documents.delete')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-lg border border-border bg-card px-6 py-16 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-muted">
            <FileText className="h-7 w-7 text-muted-foreground" />
          </div>
          <h3 className="mb-1 text-lg font-semibold">{t('documents.noDocuments')}</h3>
          <p className="mb-5 max-w-sm text-muted-foreground">
            {searchTerm || statusFilter !== "all"
              ? t('documents.adjustSearchCriteria')
              : t('documents.uploadFirst')}
          </p>
          {!searchTerm && statusFilter === "all" && (
            <Button onClick={() => setShowUpload(true)}>
              <Upload className="me-2 h-4 w-4" />
              {t('documents.uploadTitle')}
            </Button>
          )}
        </div>
      )}

      {showUpload && (
        <DocumentUpload
          onClose={() => setShowUpload(false)}
          onUploadComplete={loadDocuments}
        />
      )}

      {selectedDocument && (
        <DocumentViewer
          document={selectedDocument}
          onClose={() => setSelectedDocument(null)}
        />
      )}

      <ConfirmDialog
        open={!!documentToDelete}
        onOpenChange={(open) => { if (!open) setDocumentToDelete(null) }}
        title={t('documents.deleteConfirmTitle')}
        description={t('documents.deleteConfirmDescription', { name: documentToDelete?.name ?? '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          if (documentToDelete) void handleDeleteDocument(documentToDelete)
          setDocumentToDelete(null)
        }}
      />
    </div>
  )
}
