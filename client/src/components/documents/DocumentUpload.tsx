import { useState, useCallback, useEffect, useRef } from "react"
import { Upload, X, FileText, AlertCircle, CheckCircle } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Badge } from "@/components/ui/badge"
import { uploadDocument, getDocument } from "@/api/documents"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { formatFileSize } from "@/lib/format"

interface DocumentUploadProps {
  onClose: () => void
  onUploadComplete: () => void
}

interface UploadFile {
  file: File
  id: string
  status: "pending" | "uploading" | "processing" | "completed" | "error"
  progress: number
  error?: string
}

export function DocumentUpload({ onClose, onUploadComplete }: DocumentUploadProps) {
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const [files, setFiles] = useState<UploadFile[]>([])
  const [dragActive, setDragActive] = useState(false)
  // The polling of the server progress stops when the dialog is closed.
  const closedRef = useRef(false)

  useEffect(() => {
    closedRef.current = false
    return () => { closedRef.current = true }
  }, [])

  const handleDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true)
    } else if (e.type === "dragleave") {
      setDragActive(false)
    }
  }, [])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragActive(false)

    const droppedFiles = Array.from(e.dataTransfer.files)
    addFiles(droppedFiles)
  }, [])

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const selectedFiles = Array.from(e.target.files)
      addFiles(selectedFiles)
    }
  }

  const addFiles = (newFiles: File[]) => {
    const validTypes = ['.pdf', '.txt', '.docx', '.doc', '.rtf']
    const maxSize = 50 * 1024 * 1024 // 50MB

    const processedFiles = newFiles
      .filter(file => {
        const extension = '.' + file.name.split('.').pop()?.toLowerCase()
        if (!validTypes.includes(extension)) {
          toast({
            title: t('upload.invalidFileType'),
            description: t('upload.fileNotSupported', { fileName: file.name }),
            variant: "destructive",
          })
          return false
        }
        if (file.size > maxSize) {
          toast({
            title: t('upload.fileTooLarge'),
            description: t('upload.fileExceedsLimit', { fileName: file.name }),
            variant: "destructive",
          })
          return false
        }
        return true
      })
      .map(file => ({
        file,
        id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
        status: "pending" as const,
        progress: 0,
      }))

    setFiles(prev => [...prev, ...processedFiles])
  }

  const removeFile = (id: string) => {
    setFiles(prev => prev.filter(f => f.id !== id))
  }

  /**
   * Follow the real server progress of a document (extract → chunk → embed)
   * until it is done or has failed.
   */
  const waitForProcessing = async (fileId: string, documentId: string) => {
    const deadline = Date.now() + 10 * 60 * 1000
    while (Date.now() < deadline && !closedRef.current) {
      await new Promise((r) => setTimeout(r, 1200))
      if (closedRef.current) return
      try {
        const res = await getDocument(documentId)
        const doc = res?.document
        if (!doc) continue
        if (doc.status === "processed") {
          setFiles(prev => prev.map(f => f.id === fileId ? { ...f, status: "completed", progress: 100 } : f))
          return
        }
        if (doc.status === "error") {
          setFiles(prev => prev.map(f => f.id === fileId
            ? { ...f, status: "error", progress: 0, error: doc.errorMessage || t('upload.uploadFailed') }
            : f))
          return
        }
        setFiles(prev => prev.map(f => f.id === fileId
          ? { ...f, status: "processing", progress: doc.processingProgress ?? f.progress }
          : f))
      } catch {
        // A hiccup while polling must not cancel the upload.
      }
    }
  }

  const uploadFiles = async () => {
    const pendingFiles = files.filter(f => f.status === "pending")

    for (const uploadFile of pendingFiles) {
      try {
        console.log("Uploading file:", uploadFile.file.name)

        setFiles(prev => prev.map(f =>
          f.id === uploadFile.id
            ? { ...f, status: "uploading", progress: 0 }
            : f
        ))

        const formData = new FormData()
        formData.append('document', uploadFile.file)

        const response = await uploadDocument(formData, (progress) => {
          setFiles(prev => prev.map(f =>
            f.id === uploadFile.id
              ? { ...f, progress }
              : f
          ))
        })

        const documentId = response?.document?._id
        setFiles(prev => prev.map(f =>
          f.id === uploadFile.id
            ? { ...f, status: "processing", progress: 0 }
            : f
        ))

        if (documentId) {
          await waitForProcessing(uploadFile.id, documentId)
        }

      } catch (error) {
        console.error("Upload error:", error)
        setFiles(prev => prev.map(f =>
          f.id === uploadFile.id
            ? { ...f, status: "error", error: error instanceof Error ? error.message : t('upload.uploadFailed') }
            : f
        ))
      }
    }

    setTimeout(() => {
      onUploadComplete()
    }, 500)
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case "completed": return <CheckCircle className="h-4 w-4 text-emerald-600" />
      case "error": return <AlertCircle className="h-4 w-4 text-destructive" />
      case "uploading":
      case "processing": return <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
      default: return <FileText className="h-4 w-4 text-muted-foreground" />
    }
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case "completed": return "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
      case "error": return "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300"
      case "uploading": return "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
      case "processing": return "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
      default: return "bg-muted text-muted-foreground"
    }
  }

  const allCompleted = files.length > 0 && files.every(f => f.status === "processing" || f.status === "completed" || f.status === "error")
  const hasUploading = files.some(f => f.status === "uploading")

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-hidden bg-card">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5 text-primary" />
            {t('upload.title')}
          </DialogTitle>
          <DialogDescription>
            {t('upload.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div
            className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
              dragActive
                ? "border-primary bg-primary/5"
                : "border-border hover:border-primary/50"
            }`}
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
          >
            <Upload className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
            <p className="text-lg font-medium mb-2">{t('upload.dropFiles')}</p>
            <p className="text-sm text-muted-foreground mb-4">
              {t('upload.fileSupport')}
            </p>
            <input
              type="file"
              multiple
              accept=".pdf,.txt,.docx,.doc,.rtf"
              onChange={handleFileSelect}
              className="hidden"
              id="file-upload"
            />
            <Button asChild variant="outline">
              <label htmlFor="file-upload" className="cursor-pointer">
                {t('upload.selectFiles')}
              </label>
            </Button>
          </div>

          {files.length > 0 && (
            <div className="space-y-3 max-h-60 overflow-y-auto">
              {files.map((uploadFile) => (
                <div key={uploadFile.id} className="flex items-center gap-3 p-3 bg-muted rounded-lg">
                  <div className="flex-shrink-0">
                    {getStatusIcon(uploadFile.status)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-sm font-medium truncate">{uploadFile.file.name}</p>
                      <div className="flex items-center gap-2">
                        <Badge className={getStatusColor(uploadFile.status)}>
                          {t(`upload.${uploadFile.status}`)}
                        </Badge>
                        {uploadFile.status === "pending" && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => removeFile(uploadFile.id)}
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{formatFileSize(uploadFile.file.size, i18n.language)}</span>
                      {(uploadFile.status === "uploading" || uploadFile.status === "processing") && (
                        <span>{uploadFile.progress}%</span>
                      )}
                    </div>
                    {(uploadFile.status === "uploading" || uploadFile.status === "processing") && (
                      <Progress value={uploadFile.progress} className="h-1 mt-2" />
                    )}
                    {uploadFile.error && (
                      <p className="text-xs text-destructive mt-1">{uploadFile.error}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t border-border">
            <Button variant="outline" onClick={onClose} disabled={hasUploading}>
              {allCompleted ? t('upload.close') : t('upload.cancel')}
            </Button>
            {files.length > 0 && !allCompleted && (
              <Button
                onClick={uploadFiles}
                disabled={hasUploading || files.filter(f => f.status === "pending").length === 0}
              >
                <Upload className="h-4 w-4 mr-2" />
                {t('upload.uploadFiles')}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
