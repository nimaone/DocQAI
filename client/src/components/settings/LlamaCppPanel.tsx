import { useState, useEffect, useCallback } from "react"
import { useTranslation } from "react-i18next"
import { Check, Loader2, PlugZap, Server, X, RefreshCw, Cpu, Cloud } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { testLlamaCppConnection, getLlamaCppModels, switchBundledLlamaCppModel, ModelEntry } from "@/api/settings"
import { getAvailableModels } from "@/api/settings"

const BUNDLED_URL = "http://127.0.0.1:8080"

type Mode = "bundled" | "external"

interface P {
  serverUrl: string
  onUrlChange: (url: string) => void
  selectedModel?: string
  onModelChange?: (model: string) => void
  onUseServer?: (model: string) => void
  modelLibrary: ModelEntry[]
  mode: "bundled" | "external"
  onModeChange: (mode: "bundled" | "external") => void
}

export function LlamaCppPanel({ serverUrl, onUrlChange, selectedModel, onModelChange, onUseServer, modelLibrary, mode, onModeChange }: P) {
  const { t } = useTranslation()
  const [url, setUrl] = useState(serverUrl || BUNDLED_URL)
  const [testing, setTesting] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [status, setStatus] = useState<"idle" | "checking" | "ok" | "fail">("idle")
  const [msg, setMsg] = useState<string | null>(null)
  const [models, setModels] = useState<string[]>([])
  const [bundledStatus, setBundledStatus] = useState<"idle" | "checking" | "ok" | "fail">("idle")

  // Determine if current URL represents bundled server
  const isBundledUrl = (u: string) => {
    const trimmed = u.trim().replace(/\/+$/, '')
    return trimmed === BUNDLED_URL.replace(/\/+$/, '')
  }

  // --- External server flow ---
  const testExternal = useCallback(async (next?: string) => {
    const target = (next ?? url).trim()
    if (!target) return
    setTesting(true); setStatus("checking"); setMsg(null)
    try {
      const res = await testLlamaCppConnection(target)
      if (res.success) {
        setStatus("ok"); setModels(res.models || [])
        if (target !== serverUrl) onUrlChange(target)
      } else { setStatus("fail"); setMsg(res.message || "fail") }
    } catch (e) { setStatus("fail"); setMsg(e instanceof Error ? e.message : String(e)) }
    finally { setTesting(false) }
  }, [url, serverUrl, onUrlChange])

  // --- Bundled server flow ---
  const checkBundledHealth = useCallback(async () => {
    setBundledStatus("checking")
    try {
      const res = await testLlamaCppConnection(BUNDLED_URL)
      if (res.success) {
        setBundledStatus("ok")
        // For bundled, models come from the local model library (chat kind)
        const chatModels = modelLibrary.filter(m => m.kind === 'chat' && m.status === 'available')
        setModels(chatModels.map(m => m.path))
      } else {
        setBundledStatus("fail")
      }
    } catch {
      setBundledStatus("fail")
    }
  }, [modelLibrary])

  const handleSwitchBundled = async (modelPath: string) => {
    setSwitching(true); setMsg(null)
    try {
      const res = await switchBundledLlamaCppModel(modelPath)
      if (res.success) {
        toast({ title: t("settings.llamaCppModelSwitched", { model: res.model || modelPath }) })
        // After switch, re-check health and update active model
        await checkBundledHealth()
        if (onModelChange) onModelChange(modelPath)
        if (onUseServer) onUseServer(modelPath)
      } else {
        setMsg(res.message || t("settings.llamaCppSwitchFailed"))
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setSwitching(false)
    }
  }

  // Initial health check based on mode
  useEffect(() => {
    if (mode === "bundled") {
      checkBundledHealth()
    } else if (url.trim()) {
      testExternal(url)
    }
  }, [mode, checkBundledHealth, testExternal])

  // Poll bundled health periodically
  useEffect(() => {
    if (mode !== "bundled") return
    const timer = setInterval(checkBundledHealth, 10000)
    return () => clearInterval(timer)
  }, [mode, checkBundledHealth])

  const activeModel = selectedModel || ""

  const handleSelect = (model: string) => {
    setMsg(null)
    if (onModelChange) onModelChange(model)
  }

  const handleUse = () => {
    const model = activeModel || (models.length === 1 ? models[0] : "")
    if (!model) { setMsg(t("settings.llamaCppNoModel")); return }
    if (onUseServer) onUseServer(model)
  }

  // Import toast dynamically to avoid circular dependency
  const toast = (opts: { title: string; description?: string; variant?: "default" | "destructive" }) => {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises
    import("@/hooks/useToast").then(({ useToast }) => {
      const { toast } = useToast()
      toast(opts)
    })
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
      {/* Mode Selector */}
      <div className="space-y-2">
        <Label className="text-xs font-medium text-muted-foreground">{t("settings.llamaCppMode")}</Label>
        <RadioGroup value={mode} onValueChange={(v) => { onModeChange(v as "bundled" | "external"); setStatus("idle"); setBundledStatus("idle"); setModels([]); setMsg(null) }}>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <RadioGroupItem value="bundled" className="translate-y-0.5" />
              <div className="flex items-center gap-1.5">
                <Cpu className="h-4 w-4 text-primary" />
                <span className="text-sm font-medium">{t("settings.llamaCppModeBundled")}</span>
                <Badge variant="secondary" className="text-[10px]">{t("settings.llamaCppModeBundledDesc")}</Badge>
              </div>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <RadioGroupItem value="external" className="translate-y-0.5" />
              <div className="flex items-center gap-1.5">
                <Cloud className="h-4 w-4 text-primary" />
                <span className="text-sm font-medium">{t("settings.llamaCppModeExternal")}</span>
                <Badge variant="secondary" className="text-[10px]">{t("settings.llamaCppModeExternalDesc")}</Badge>
              </div>
            </label>
          </div>
        </RadioGroup>
      </div>

      {/* Bundled Mode UI */}
      {mode === "bundled" && (
        <div className="space-y-3 pt-2 border-t border-border">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-primary" />
            <p className="text-sm font-medium">{t("settings.llamaCppBundledTitle")}</p>
            {bundledStatus === "ok" && (
              <Badge className="bg-emerald-500/15 text-emerald-600 text-[10px] py-0">
                <Check className="h-3 w-3 me-1" />{t("settings.llamaCppReady")}
              </Badge>
            )}
            {bundledStatus === "fail" && (
              <Badge variant="destructive" className="text-[10px] py-0">
                <X className="h-3 w-3 me-1" />{t("settings.llamaCppNotRunning")}
              </Badge>
            )}
            {bundledStatus === "checking" && (
              <Badge className="bg-amber-500/15 text-amber-600 text-[10px] py-0">
                <Loader2 className="h-3 w-3 me-1 animate-spin" />{t("settings.llamaCppChecking")}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.llamaCppBundledDescription")}</p>

          {/* Current model */}
          {activeModel && bundledStatus === "ok" && (
            <div className="flex items-center gap-2 text-xs">
              <Badge className="bg-primary/10 text-primary border-primary/40 font-medium">
                {t("settings.llamaCppCurrentModel", { model: activeModel.split(/[\\/]/).pop() || activeModel })}
              </Badge>
              <Button type="button" variant="ghost" size="icon" onClick={checkBundledHealth} disabled={switching}>
                <RefreshCw className={`h-3.5 w-3.5 ${bundledStatus === "checking" ? "animate-spin" : ""}`} />
                <span className="sr-only">{t("settings.refresh")}</span>
              </Button>
            </div>
          )}

          {/* Available models from library */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">{t("settings.llamaCppAvailableModels")}</p>
            <ul className="max-h-56 space-y-1 overflow-y-auto border border-border rounded p-1">
              {modelLibrary.filter(m => m.kind === 'chat' && m.status === 'available').map((m) => {
                const isSelected = m.path === activeModel
                const isCurrent = bundledStatus === "ok" && isSelected
                return (
                  <li key={m.id}
                    className={`flex items-center justify-between truncate rounded border px-2 py-1.5 text-xs font-english cursor-pointer select-none hover:bg-accent transition-colors ${isCurrent ? "bg-primary/10 border-primary text-primary" : "bg-background text-muted-foreground border-border"}`}
                    dir="ltr"
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSwitchBundled(m.path)}
                    onKeyDown={(e) => { if (e.key === "Enter") handleSwitchBundled(m.path) }}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="truncate">{m.displayName || m.fileName || m.path.split(/[\\/]/).pop()}</span>
                      {m.quantization && <Badge variant="outline" className="text-[9px] h-4 shrink-0">{m.quantization}</Badge>}
                      {m.parameterLabel && <Badge variant="outline" className="text-[9px] h-4 shrink-0">{m.parameterLabel}</Badge>}
                      {m.supportsThinking && <span className="text-[9px] text-amber-500 flex items-center gap-0.5"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{t("settings.thinkingBadge")}</span>}
                    </div>
                    {isCurrent ? (
                      <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                    ) : (
                      <Button type="button" size="icon" variant="ghost" className="h-6 w-6 p-0" disabled={switching}>
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span className="sr-only">{t("settings.llamaCppSwitch")}</span>
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
            {modelLibrary.filter(m => m.kind === 'chat' && m.status === 'available').length === 0 && (
              <p className="text-xs text-muted-foreground text-center py-4">{t("settings.llamaCppNoModelsInLibrary")}</p>
            )}
            <Button type="button" variant="outline" size="sm" className="w-full" onClick={() => { /* Navigate to model library tab */ }}>
              {t("settings.llamaCppManageLibrary")}
            </Button>
          </div>
        </div>
      )}

      {/* External Mode UI */}
      {mode === "external" && (
        <div className="space-y-3 pt-2 border-t border-border">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-primary" />
            <p className="text-sm font-medium">{t("settings.llamaCppExternalTitle")}</p>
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
            {status === "checking" && (
              <Badge className="bg-amber-500/15 text-amber-600 text-[10px] py-0">
                <Loader2 className="h-3 w-3 me-1 animate-spin" />{t("settings.llamaCppChecking")}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.llamaCppExternalDescription")}</p>

          <div className="space-y-2">
            <Label htmlFor="llamacpp-url">{t("settings.llamaCppUrl")}</Label>
            <div className="flex gap-2">
              <Input id="llamacpp-url" dir="ltr" className="font-english text-start"
                placeholder="http://192.168.1.50:8080" value={url}
                onChange={(e) => { setUrl(e.target.value); setStatus("idle") }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void testExternal() } }} />
              <Button type="button" variant="outline" size="sm" className="shrink-0"
                disabled={testing || !url.trim()} onClick={() => void testExternal()}>
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                <span className="ms-1 hidden sm:inline">{t("settings.llamaCppTest")}</span>
              </Button>
            </div>
            {(url.trim() !== (serverUrl || "").trim()) && (
              <Button type="button" size="sm" variant="secondary"
                onClick={() => { onUrlChange(url.trim()); void testExternal(url.trim()) }} disabled={testing}>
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
      )}
    </div>
  )
}
