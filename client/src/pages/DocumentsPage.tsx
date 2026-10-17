import { useEffect, useState } from "react"
import { Upload, FileText, Trash2, Eye, Download, Search, Link2, Brain, RotateCcw, MoreHorizontal } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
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
import { getDocuments, deleteDocument, checkDocumentEmbedding, createDocumentEmbeddings, downloadDocument, reprocessDocument } from "@/api/documents"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"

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

export function DocumentsPage() {
  const { toast } = useToast()
  const { t } = useTranslation()
  const [documents, setDocuments] = useState<Document[]>([])
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [selectedDocument, setSelectedDocument] = useState<Document | null>(null)
  const [showUpload, setShowUpload] = useState(false)
  const [documentToDelete, setDocumentToDelete] = useState<Document | null>(null)

  useEffect(() => {
    loadDocuments()
  }, [])

  // Keep progress bars live while any document is still processing
  useEffect(() => {
    if (!documents.some(doc => doc.status === "processing")) return
    const interval = setInterval(() => {
      loadDocuments()
    }, 3000)
    return () => clearInterval(interval)
  }, [documents])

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
      toast({
        title: t('common.success'),
        description: t('documents.deleteSuccess'),
      })
    } catch (error) {
      console.error("Error deleting document:", error)
      toast({
        title: t('common.error'),
        description: t('documents.deleteFailed'),
        variant: "destructive",
      })
    }
  }

  const handleCreateEmbeddings = async (documentId: string) => {
    try {
      const res = await createDocumentEmbeddings(documentId)
      toast({
        title: t('documents.createEmbeddings'),
        description: res.message,
      })
      // Refresh the document list to show updated status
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

  const filteredDocuments = documents.filter(doc => {
    const matchesSearch = doc.name.toLowerCase().includes(searchTerm.toLowerCase())
    const matchesStatus = statusFilter === "all" || doc.status === statusFilter
    return matchesSearch && matchesStatus
  })

  const statusBadgeClass = (status: string) => {
    switch (status) {
      case "processed": return "border-transparent bg-emerald-600 text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-500"
      case "processing": return "border-transparent bg-amber-500 text-white hover:bg-amber-500 dark:text-amber-950"
      case "error": return "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive"
      default: return "bg-muted text-foreground"
    }
  }

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes'
    const k = 1024
    const sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
  }

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 bg-muted rounded w-1/3"></div>
        <div className="grid gap-4">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-24 bg-muted rounded-lg"></div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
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
        <Button
          onClick={() => setShowUpload(true)}
          variant="default"
          className="shrink-0"
        >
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

      {/* Documents List */}
      <div className="space-y-3">
        {filteredDocuments.length > 0 ? (
          filteredDocuments.map((document) => (
            <Card key={document._id} className="border border-border bg-card transition-colors hover:bg-accent/40">
              <CardContent className="p-4 sm:p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                      <FileText className="h-5 w-5 text-primary" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex flex-wrap items-center gap-2">
                        <h3 className="min-w-0 truncate font-semibold text-foreground">{document.name}</h3>
                        <Badge className={statusBadgeClass(document.status)}>
                          {t(`documents.${document.status}`)}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                        <span>{document.type.toUpperCase()}</span>
                        <span>{formatFileSize(document.size)}</span>
                        <span>{new Date(document.uploadedAt).toLocaleDateString()}</span>
                        {document.chunks ? (
                          <span>{document.chunks} {t('documents.chunks')}</span>
                        ) : null}
                      </div>
                      {document.status === "processing" && document.processingProgress !== undefined && (
                        <div className="mt-3">
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-sm text-muted-foreground">{t('documents.processing')}</span>
                            <span className="text-sm text-muted-foreground">{document.processingProgress}%</span>
                          </div>
                          <Progress value={document.processingProgress} className="h-2" />
                        </div>
                      )}
                      {document.status === "error" && document.errorMessage && (
                        <div className="mt-2 rounded border border-destructive/30 bg-destructive/10 p-2 text-sm text-destructive">
                          {t('documents.error')}: {document.errorMessage}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 sm:justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedDocument(document)}
                      className="gap-1.5"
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
                        <DropdownMenuItem onClick={() => handleDownload(document)} className="gap-2">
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
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <Card className="border border-border bg-card">
            <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-muted">
                <FileText className="h-7 w-7 text-muted-foreground" />
              </div>
              <h3 className="mb-1 text-lg font-semibold">{t('documents.noDocuments')}</h3>
              <p className="mb-5 max-w-sm text-muted-foreground">
                {searchTerm || statusFilter !== "all"
                  ? t('documents.adjustSearchCriteria')
                  : t('documents.uploadFirst')
                }
              </p>
              {!searchTerm && statusFilter === "all" && (
                <Button onClick={() => setShowUpload(true)} variant="default">
                  <Upload className="me-2 h-4 w-4" />
                  {t('documents.uploadTitle')}
                </Button>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Upload Modal */}
      {showUpload && (
        <DocumentUpload
          onClose={() => setShowUpload(false)}
          onUploadComplete={loadDocuments}
        />
      )}

      {/* Document Viewer Modal */}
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
