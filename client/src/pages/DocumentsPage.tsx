import { useEffect, useState } from "react"
import { Upload, FileText, Trash2, Eye, Download, Search, Filter, Link2, Brain, RotateCcw } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
      console.log("Loading documents...")
      const response = await getDocuments()
      setDocuments(response.documents)
    } catch (error) {
      console.error("Error loading documents:", error)
      toast({
        title: t('common.error'),
        description: "Failed to load documents",
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteDocument = async (documentId: string) => {
    try {
      console.log("Deleting document:", documentId)
      await deleteDocument(documentId)
      setDocuments(documents.filter(doc => doc._id !== documentId))
      toast({
        title: t('common.success'),
        description: "Document deleted successfully",
      })
    } catch (error) {
      console.error("Error deleting document:", error)
      toast({
        title: t('common.error'),
        description: "Failed to delete document",
        variant: "destructive",
      })
    }
  }

  const handleCreateEmbeddings = async (documentId: string) => {
    try {
      const res = await createDocumentEmbeddings(documentId)
      toast({
        title: 'Embeddings Created',
        description: res.message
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

  const filteredDocuments = documents.filter(doc => {
    const matchesSearch = doc.name.toLowerCase().includes(searchTerm.toLowerCase())
    const matchesStatus = statusFilter === "all" || doc.status === statusFilter
    return matchesSearch && matchesStatus
  })

  const getStatusColor = (status: string) => {
    switch (status) {
      case "processed": return "bg-emerald-500"
      case "processing": return "bg-amber-500"
      case "error": return "bg-red-500"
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
      <div className="flex items-center justify-between">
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
        >
          <Upload className="h-4 w-4 mr-2" />
          {t('documents.uploadTitle')}
        </Button>
      </div>

      {/* Filters */}
      <Card className="bg-card border border-border rounded-lg">
        <CardContent className="pt-6">
          <div className="flex gap-4">
            <div className="flex-1">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t('documents.searchPlaceholder')}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-48">
                <Filter className="h-4 w-4 mr-2" />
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
        </CardContent>
      </Card>

      {/* Documents List */}
      <div className="space-y-4">
        {filteredDocuments.length > 0 ? (
          filteredDocuments.map((document) => (
            <Card key={document._id} className="bg-card border border-border rounded-lg hover:bg-accent transition-colors">
              <CardContent className="pt-6">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4 flex-1">
                    <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10">
                      <FileText className="h-6 w-6 text-primary" />
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="font-semibold text-lg">{document.name}</h3>
                        <Badge className={getStatusColor(document.status)}>
                          {document.status}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-4 text-sm text-muted-foreground">
                        <span>{document.type.toUpperCase()}</span>
                        <span>{formatFileSize(document.size)}</span>
                        <span>{new Date(document.uploadedAt).toLocaleDateString()}</span>
                        {document.chunks && (
                          <span>{document.chunks} {t('documents.chunks')}</span>
                        )}
                      </div>
                      {document.status === "processing" && document.processingProgress !== undefined && (
                        <div className="mt-3">
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-sm text-muted-foreground">{t('documents.processing')}</span>
                            <span className="text-sm text-muted-foreground">{document.processingProgress}%</span>
                          </div>
                          <Progress value={document.processingProgress} className="h-2" />
                        </div>
                      )}
                      {document.status === "error" && document.errorMessage && (
                        <div className="mt-2 p-2 bg-destructive/10 rounded text-sm text-destructive">
                          {t('documents.error')}: {document.errorMessage}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedDocument(document)}
                      className="hover:bg-accent"
                      title={t('documents.view')}
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        try {
                          const res = await checkDocumentEmbedding(document._id)
                          toast({
                            title: t('documents.embeddingUpdate'),
                            description: `${res.message} • Chunks: ${res.embeddedCount}/${res.totalChunks} embedded • dim=${res.vectorDim}`
                          })
                        } catch (e) {
                          const msg = e instanceof Error ? e.message : String(e)
                          toast({ title: t('documents.embeddingCheckFailed'), description: msg, variant: 'destructive' })
                        }
                      }}
                      className="hover:bg-accent"
                      title={t('documents.checkEmbedding')}
                    >
                      <Link2 className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleCreateEmbeddings(document._id)}
                      className="hover:bg-accent"
                      title={t('documents.createEmbeddings')}
                    >
                      <Brain className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleDownload(document)}
                      className="hover:bg-accent"
                      title={t('documents.download')}
                    >
                      <Download className="h-4 w-4" />
                    </Button>
                    {document.status === "error" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleReprocess(document._id)}
                        className="hover:bg-accent"
                        title={t('documents.processing')}
                      >
                        <RotateCcw className="h-4 w-4" />
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleDeleteDocument(document._id)}
                      className="hover:bg-destructive/10 text-destructive hover:text-destructive"
                      title={t('documents.delete')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <Card className="bg-card border border-border rounded-lg">
            <CardContent className="pt-6">
              <div className="text-center py-12">
                <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                <h3 className="text-lg font-semibold mb-2">{t('documents.noDocuments')}</h3>
                <p className="text-muted-foreground mb-4">
                  {searchTerm || statusFilter !== "all"
                    ? t('documents.adjustSearchCriteria')
                    : t('documents.uploadFirst')
                  }
                </p>
                {!searchTerm && statusFilter === "all" && (
                  <Button
                    onClick={() => setShowUpload(true)}
                    variant="default"
                  >
                    <Upload className="h-4 w-4 mr-2" />
                    {t('documents.uploadTitle')}
                  </Button>
                )}
              </div>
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
    </div>
  )
}
