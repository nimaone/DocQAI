import { useMemo, useState } from "react"
import { FileText, Paperclip, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import type { DocumentViewerDocument } from "@/components/documents/DocumentViewer"

export type ChatDocument = DocumentViewerDocument

interface Props {
  documents: ChatDocument[]
  selected: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
}

/** Document scope of the conversation: searchable list with select all / none. */
export function ChatDocumentPicker({ documents, selected, onChange, disabled }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return documents
    return documents.filter((d) => d.name.toLowerCase().includes(q))
  }, [documents, query])

  const allSelected = documents.length > 0 && selected.length === documents.length

  const toggle = (id: string, checked: boolean) => {
    if (checked) {
      if (!selected.includes(id)) onChange([...selected, id])
    } else {
      onChange(selected.filter((x) => x !== id))
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          title={t("chat.selectedDocuments")}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50",
            selected.length > 0
              ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/20"
              : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
          )}
        >
          <Paperclip className="h-3.5 w-3.5" />
          {t("chat.selectedDocuments")}: {selected.length}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-0">
        <div className="space-y-2 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("chat.searchDocuments")}
              className="h-8 ps-7 text-xs"
              aria-label={t("chat.searchDocuments")}
            />
          </div>

          {documents.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{t("chat.noDocumentsUploaded")}</p>
          ) : filtered.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{t("chat.noMatchingDocuments")}</p>
          ) : (
            <ul className="max-h-56 space-y-1 overflow-y-auto">
              {filtered.map((document) => {
                const checked = selected.includes(document._id)
                return (
                  <li key={document._id} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-accent/60">
                    <Checkbox
                      id={`doc-${document._id}`}
                      checked={checked}
                      onCheckedChange={(value) => toggle(document._id, value === true)}
                    />
                    <label htmlFor={`doc-${document._id}`} className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-xs font-medium" title={document.name}>{document.name}</span>
                    </label>
                    {document.status === "error" && (
                      <Badge variant="destructive" className="shrink-0 text-[10px] py-0">{t("common.error")}</Badge>
                    )}
                    {document.status === "processing" && (
                      <Badge variant="outline" className="shrink-0 text-[10px] py-0">{t("chat.processing")}</Badge>
                    )}
                    {typeof document.chunks === "number" && document.chunks > 0 && (
                      <Badge variant="secondary" className="shrink-0 text-[10px] py-0">{document.chunks}</Badge>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <div className="flex items-center justify-between border-t border-border pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => onChange(allSelected ? [] : documents.map((d) => d._id))}
              disabled={documents.length === 0}
            >
              {allSelected ? t("chat.deselectAll") : t("chat.selectAll")}
            </Button>
            <span className="text-[11px] text-muted-foreground">
              {selected.length} {t("chat.selected")}
            </span>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
