import { useEffect, useRef, useState } from "react"
import { FileText, Download, Eye, Calendar, Database } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { getDocumentContent, getDocumentChunks, downloadDocument } from "@/api/documents"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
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

interface DocumentChunk {
  _id: string
  content: string
  chunkIndex: number
  metadata?: {
    page?: number
    section?: string
  }
}

interface DocumentViewerProps {
  document: Document
  onClose: () => void
  /** When set, the matching chunk is highlighted and scrolled into view. */
  highlight?: string
}

export function DocumentViewer({ document, onClose, highlight }: DocumentViewerProps) {
  const { toast } = useToast()
  const { t } = useTranslation()
  const [content, setContent] = useState<string>("")
  const [chunks, setChunks] = useState<DocumentChunk[]>([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<"content" | "chunks">(highlight ? "chunks" : "content")
  const [downloading, setDownloading] = useState(false)
  const chunksRef = useRef<HTMLDivElement>(null)
  const scrolledRef = useRef(false)
  const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase()
  const highlightKey = highlight ? normalizeText(highlight).slice(0, 80) : ""
  const isMatch = (content: string) => !!highlightKey && normalizeText(content).includes(highlightKey)

  useEffect(() => {
    if (!highlightKey || loading || scrolledRef.current) return
    const el = chunksRef.current?.querySelector('[data-highlighted="true"]')
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: "center" })
      scrolledRef.current = true
    }
  }, [highlightKey, loading, chunks])

  useEffect(() => {
    loadDocumentData()
  }, [document._id])

  const loadDocumentData = async () => {
    try {
      const [contentResponse, chunksResponse] = await Promise.all([
        getDocumentContent(document._id),
        getDocumentChunks(document._id)
      ])

      setContent(contentResponse?.content || "")
      setChunks(chunksResponse?.chunks || [])
    } catch (error) {
      console.error("Error loading document data:", error)
      toast({
        title: t('common.error'),
        description: t('documents.noContent'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const handleDownload = async () => {
    setDownloading(true)
    try {
      await downloadDocument(document._id, document.name)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast({ title: t('common.error'), description: msg, variant: 'destructive' })
    } finally {
      setDownloading(false)
    }
  }

  const formatFileSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes'
    const k = 1024
    const sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
  }

  const statusBadgeClass = (status: string) => {
    switch (status) {
      case "processed": return "border-transparent bg-emerald-600 text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-emerald-950"
      case "processing": return "border-transparent bg-amber-500 text-white hover:bg-amber-500 dark:text-amber-950"
      case "error": return "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive"
      default: return "bg-muted text-foreground"
    }
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[90vh] max-w-4xl overflow-hidden bg-card">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3 pe-6">
            <FileText className="h-5 w-5 shrink-0 text-primary" />
            <span className="truncate">{document.name}</span>
            <Badge className={statusBadgeClass(document.status)}>
              {t(`documents.${document.status}`)}
            </Badge>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 rounded-lg border bg-muted/50 p-4 text-sm md:grid-cols-4">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{t('documents.typeLabel')}:</span>
              <span className="font-medium">{document.type.toUpperCase()}</span>
            </div>
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{t('documents.sizeLabel')}:</span>
              <span className="font-medium">{formatFileSize(document.size)}</span>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{t('documents.uploadedLabel')}:</span>
              <span className="font-medium">{new Date(document.uploadedAt).toLocaleDateString()}</span>
            </div>
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{t('documents.chunks')}:</span>
              <span className="font-medium">{document.chunks || 0}</span>
            </div>
          </div>

          <div className="flex gap-1 border-b border-border" role="tablist">
            <Button
              variant={activeTab === "content" ? "default" : "ghost"}
              size="sm"
              role="tab"
              aria-selected={activeTab === "content"}
              onClick={() => setActiveTab("content")}
            >
              <FileText className="me-2 h-4 w-4" />
              {t('documents.content')}
            </Button>
            <Button
              variant={activeTab === "chunks" ? "default" : "ghost"}
              size="sm"
              role="tab"
              aria-selected={activeTab === "chunks"}
              onClick={() => setActiveTab("chunks")}
            >
              <Database className="me-2 h-4 w-4" />
              {t('documents.chunk')} ({chunks.length})
            </Button>
          </div>

          <div className="h-[55vh]">
            {loading ? (
              <div className="flex h-full items-center justify-center">
                <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary" />
              </div>
            ) : (
              <ScrollArea ref={chunksRef} className="h-full pe-3">
                {activeTab === "content" ? (
                  <div className="rounded-lg bg-muted p-4">
                    {content ? (
                      <p className="whitespace-pre-wrap text-sm leading-7">{content}</p>
                    ) : (
                      <p className="py-8 text-center text-muted-foreground">
                        {t('documents.noContent')}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {chunks.length > 0 ? (
                      chunks.map((chunk) => {
                        const matched = isMatch(chunk.content)
                        return (
                        <Card
                          key={chunk._id}
                          data-highlighted={matched || undefined}
                          className={cn("border-border bg-muted/50", matched && "ring-2 ring-primary/50")}
                        >
                          <CardHeader className="pb-2">
                            <CardTitle className="flex items-center justify-between text-sm">
                              <span className="font-medium">
                                {t('documents.chunk')} {chunk.chunkIndex + 1}
                              </span>
                              <div className="flex items-center gap-2">
                                {chunk.metadata?.page && (
                                  <Badge variant="outline" className="text-xs">
                                    {t('chat.page')} {chunk.metadata.page}
                                  </Badge>
                                )}
                                {chunk.metadata?.section && (
                                  <Badge variant="outline" className="text-xs">
                                    {chunk.metadata.section}
                                  </Badge>
                                )}
                              </div>
                            </CardTitle>
                          </CardHeader>
                          <CardContent>
                            <p className="line-clamp-4 text-sm text-muted-foreground">
                              {chunk.content}
                            </p>
                          </CardContent>
                        </Card>
                        )
                      })
                    ) : (
                      <p className="py-8 text-center text-muted-foreground">
                        {t('documents.noChunks')}
                      </p>
                    )}
                  </div>
                )}
              </ScrollArea>
            )}
          </div>

          <div className="flex justify-end gap-3 border-t border-border pt-4">
            <Button variant="outline" onClick={onClose}>
              {t('documents.close')}
            </Button>
            <Button onClick={handleDownload} disabled={downloading}>
              <Download className="me-2 h-4 w-4" />
              {t('documents.download')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
