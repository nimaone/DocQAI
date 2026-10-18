import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Check, Loader2, PlugZap, Server, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { testLlamaCppConnection } from "@/api/settings"

interface P {
  serverUrl: string
  onUrlChange: (url: string) => void
  selectedModel?: string
  onModelChange?: (model: string) => void
  onUseServer?: (model: string) => void
}

export function LlamaCppPanel({ serverUrl, onUrlChange, selectedModel, onModelChange, onUseServer }: P) {
  const { t } = useTranslation()
  const [url, setUrl] = useState(serverUrl || "http://127.0.0.1:8080")
  const [testing, setTesting] = useState(false)
  const [status, setStatus] = useState<"idle" | "ok" | "fail">("idle")
  const [msg, setMsg] = useState<string | null>(null)
  const [models, setModels] = useState<string[]>([])
  const dirty = url.trim() !== (serverUrl || "").trim()
  const activeModel = selectedModel || ""

  const test = async (next?: string) => {
    const target = (next ?? url).trim()
    if (!target) return
    setTesting(true); setStatus("idle"); setMsg(null)
    try {
      const res = await testLlamaCppConnection(target)
      if (res.success) {
        setStatus("ok"); setModels(res.models || [])
        if (target !== serverUrl) onUrlChange(target)
      } else { setStatus("fail"); setMsg(res.message || "fail") }
    } catch (e) { setStatus("fail"); setMsg(e instanceof Error ? e.message : String(e)) }
    finally { setTesting(false) }
  }

  const handleSelect = (model: string) => {
    setMsg(null)
    if (onModelChange) onModelChange(model)
  }

  const handleUse = () => {
    const model = activeModel || (models.length === 1 ? models[0] : "")
    if (!model) { setMsg(t("settings.llamaCppNoModel")); return }
    if (onUseServer) onUseServer(model)
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex items-center gap-2">
        <Server className="h-4 w-4 text-primary" />
        <p className="text-sm font-medium">{t("settings.llamaCppTitle")}</p>
        {status === "ok" && (
          <Badge className="bg-emerald-500/15 text-emerald-600 text-[10px] py-0">
            <Check className="h-3 w-3 me-1" />{t("settings.llamaCppConnected")}
          </Badge>
        )}
        {status === "fail" && (
          <Badge variant="destructive" className="text-[10px] py-0">
            <X className="h-3 w-3 me-1" />{t("settings.llamaCppConnectFailed")}
          </Badge>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("settings.llamaCppDescription")}</p>
      <div className="space-y-2">
        <Label htmlFor="llamacpp-url">{t("settings.llamaCppUrl")}</Label>
        <div className="flex gap-2">
          <Input id="llamacpp-url" dir="ltr" className="font-english text-start"
            placeholder="http://192.168.1.50:8080" value={url}
            onChange={(e) => { setUrl(e.target.value); setStatus("idle") }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void test() } }} />
          <Button type="button" variant="outline" size="sm" className="shrink-0"
            disabled={testing || !url.trim()} onClick={() => void test()}>
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            <span className="ms-1 hidden sm:inline">{t("settings.llamaCppTest")}</span>
          </Button>
        </div>
        {dirty && (
          <Button type="button" size="sm" variant="secondary"
            onClick={() => { onUrlChange(url.trim()); void test(url.trim()) }} disabled={testing}>
            {t("settings.llamaCppSaveUrl")}
          </Button>
        )}
        {msg && <p className="text-xs text-destructive">{msg}</p>}
        {status === "ok" && models.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">{t("settings.llamaCppModels")}</p>
            <ul className="max-h-40 space-y-1 overflow-y-auto border border-border rounded p-1">
              {models.map((n) => {
                const isSelected = n === activeModel
                return (
                  <li key={n}
                    onClick={() => handleSelect(n)}
                    className={`truncate rounded border px-2 py-1 text-xs font-english cursor-pointer select-none hover:bg-accent ${isSelected ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border"}`}
                    dir="ltr"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === "Enter") handleSelect(n) }}
                  >{n}</li>
                )
              })}
            </ul>
            {models.length === 1 && (
              <p className="text-xs text-muted-foreground">{t("settings.llamaCppSingleModel")}</p>
            )}
            {activeModel && (
              <div className="flex items-center gap-2">
                <Badge className="bg-primary/10 text-primary border-primary/40 text-xs font-medium">
                  {t("settings.llamaCppActiveModel", { model: activeModel })}
                </Badge>
                <Button type="button" size="sm" variant="primary" onClick={handleUse}>
                  {t("settings.llamaCppUse")}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
