import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  AlertTriangle, Brain, Check, CircleCheck, Cloud, Cpu, Globe, HardDriveDownload, HardDriveUpload,
  Loader2, Plus, PlugZap, RefreshCw, Server, Sparkles, Trash2, Zap,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useToast } from "@/hooks/useToast"
import { cn } from "@/lib/utils"
import { formatFileSize, formatNumber } from "@/lib/format"
import {
  getLlamaCppModels, loadLlamaCppModel, unloadLlamaCppModel, switchLlamaCppModel,
  testLlamaCppConnection, unloadModel, loadModel, switchLocalModel, testCustomProvider,
  type LlamaCppModel, type ModelEntry, type ModelStatus,
} from "@/api/settings"

export type Engine = "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic" | "custom"
export type ListKind = "chat" | "embed"

const BUNDLED_URL = "http://127.0.0.1:8080"

const samePath = (a?: string, b?: string) =>
  String(a || "").replace(/\//g, "\\").trim().toLowerCase() === String(b || "").replace(/\//g, "\\").trim().toLowerCase()

export interface AiModelsSectionProps {
  provider: Engine
  onProviderChange: (provider: Engine) => void
  llamaCpp: { mode: "bundled" | "external"; url: string; model: string; embeddingModel: string }
  onLlamaCppChange: (patch: Partial<AiModelsSectionProps["llamaCpp"]>) => void
  /** The custom (OpenAI compatible) endpoint. */
  custom: { baseUrl: string; apiKey: string; model: string; apiKeySet: boolean }
  onCustomChange: (patch: Partial<AiModelsSectionProps["custom"]>) => void
  modelName: string
  embeddingModel: string
  onModelNameChange: (value: string) => void
  onEmbeddingModelChange: (value: string) => void
  /** Models the user added to the library (provider "local"). */
  library: ModelEntry[]
  /** Models of a running Ollama instance (provider "ollama"). */
  ollamaModels: ModelEntry[]
  /** State of the in-process (node-llama-cpp) chat model. */
  modelStatus: ModelStatus | null
  onRefresh: () => void
  onRemoveModel: (model: ModelEntry) => void
  onAddModel: () => void
  /** The model was activated (and saved on the server): keep the page in sync. */
  onModelActivated?: (modelName: string) => void
}

/** One row of the model list — every engine renders the same shape. */
interface Row {
  key: string
  name: string
  subtitle?: string
  path?: string
  active: boolean
  thinking?: boolean | null
  quantization?: string | null
  parameterLabel?: string | null
  contextLength?: number | null
  size?: string
  sizeBytes?: number
  state?: "loaded" | "unloaded" | "loading" | "missing"
  onSelect?: () => void
  onLoad?: () => void
  onUnload?: () => void
  onRemove?: () => void
  busy?: boolean
}

const ENGINES: { id: Engine; icon: typeof Cpu }[] = [
  { id: "local", icon: Cpu },
  { id: "llamacpp", icon: Server },
  { id: "ollama", icon: Cloud },
  { id: "custom", icon: Globe },
  { id: "openai", icon: PlugZap },
  { id: "anthropic", icon: Sparkles },
  { id: "auto", icon: Zap },
]

/**
 * The "AI models" settings: one engine, one model list.
 *
 * The list always shows the models of the selected engine — the local library
 * for the in-process engine, the models the llama.cpp server serves for the
 * llama.cpp engine — so no model ever shows up twice.
 */
export function AiModelsSection({
  provider, onProviderChange, llamaCpp, onLlamaCppChange, custom, onCustomChange,
  modelName, embeddingModel,
  onModelNameChange, onEmbeddingModelChange, library, ollamaModels, modelStatus,
  onRefresh, onRemoveModel, onAddModel, onModelActivated,
}: AiModelsSectionProps) {
  const { t, i18n } = useTranslation()
  const { toast } = useToast()
  const [kind, setKind] = useState<ListKind>("chat")
  const [serverModels, setServerModels] = useState<LlamaCppModel[]>([])
  const [serverRouter, setServerRouter] = useState(false)
  const [serverReachable, setServerReachable] = useState<boolean | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [customModels, setCustomModels] = useState<string[]>([])
  const [customReachable, setCustomReachable] = useState<boolean | null>(null)

  const isLlamaCpp = provider === "llamacpp"
  const isCustom = provider === "custom"
  const serverUrl = llamaCpp.mode === "bundled" ? BUNDLED_URL : llamaCpp.url.trim()
  /** The model became the active one (and was saved on the server). */
  const activateModel = onModelActivated ?? onModelNameChange

  /** Test the custom endpoint and list the models it serves. */
  const testCustom = useCallback(async () => {
    setChecking(true)
    try {
      const res = await testCustomProvider({ baseUrl: custom.baseUrl, apiKey: custom.apiKey })
      if (res.success) {
        setCustomModels(res.models || [])
        setCustomReachable(true)
        toast({ title: t("settings.customProviderConnected"), description: `${res.models?.length ?? 0} models` })
      } else {
        setCustomModels([])
        setCustomReachable(false)
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderConnectFailed"), variant: "destructive" })
      }
    } catch (error) {
      setCustomModels([])
      setCustomReachable(false)
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setChecking(false)
    }
  }, [custom.baseUrl, custom.apiKey, t, toast])

  const refreshServer = useCallback(async () => {
    if (!serverUrl) return
    setChecking(true)
    try {
      const res = await getLlamaCppModels(serverUrl)
      if (res.success) {
        setServerModels(res.models || [])
        setServerRouter(!!res.router)
        setServerReachable(true)
      } else {
        setServerModels([])
        setServerRouter(false)
        setServerReachable(false)
      }
    } catch {
      setServerModels([])
      setServerReachable(false)
    } finally {
      setChecking(false)
    }
  }, [serverUrl])

  useEffect(() => {
    if (!isLlamaCpp) return
    void refreshServer()
  }, [isLlamaCpp, refreshServer])

  // --- rows ----------------------------------------------------------------

  // Built on every render: the list is short and the actions must always see
  // the current server URL and callbacks.
  const rows: Row[] = (() => {
    if (isLlamaCpp) {
      // The llama.cpp server owns the list: for the bundled server these are
      // exactly the models of the library (the router serves them).
      if (kind === "embed") return []
      return serverModels.map((m) => {
        const lib = library.find((l) => m.path && samePath(l.path, m.path))
        const id = m.name
        return {
          key: `llamacpp:${id}`,
          name: lib?.displayName || id,
          subtitle: id,
          path: m.path || lib?.path,
          active: modelName === `llamacpp:${id}` || llamaCpp.model === id,
          thinking: lib?.supportsThinking,
          quantization: lib?.quantization ?? null,
          parameterLabel: lib?.parameterLabel ?? null,
          contextLength: lib?.contextLength ?? null,
          size: lib?.size,
          sizeBytes: lib?.sizeBytes,
          state: m.loadState === "loaded" ? "loaded" : m.loadState === "loading" ? "loading" : "unloaded",
          onSelect: () => void activateServerModel(id),
          onLoad: serverRouter && !["loaded", "loading"].includes(m.loadState ?? "") ? () => void loadServerModel(id) : undefined,
          onUnload: serverRouter && ["loaded", "loading"].includes(m.loadState ?? "") ? () => void unloadServerModel(id) : undefined,
        }
      })
    }

    if (provider === "ollama") {
      if (kind === "embed") return []
      return ollamaModels.map((m) => ({
        key: `ollama:${m.name}`,
        name: m.displayName || m.name,
        subtitle: m.name,
        active: modelName === `ollama:${m.name}`,
        onSelect: () => onModelNameChange(`ollama:${m.name}`),
      }))
    }

    // The in-process engine (and "auto", which prefers it)
    return library
      .filter((m) => (m.kind || "chat") === kind)
      .map((m) => {
        const isLoaded = kind === "chat"
          ? !!modelStatus?.loaded && samePath(modelStatus.modelPath || modelStatus.activePath || "", m.path)
          : false
        return {
          key: m.path,
          name: m.displayName || m.fileName || m.path,
          subtitle: m.fileName,
          path: m.path,
          active: kind === "chat" ? samePath(modelName, m.path) : samePath(embeddingModel, m.path),
          thinking: m.supportsThinking,
          quantization: m.quantization ?? null,
          parameterLabel: m.parameterLabel ?? null,
          contextLength: m.contextLength ?? null,
          size: m.size,
          sizeBytes: m.sizeBytes,
          state: m.status === "missing" ? "missing" : isLoaded ? "loaded" : "unloaded",
          onSelect: () => {
            // One click: the model goes into the memory and the one that is
            // loaded now leaves it.
            if (kind === "chat") void activateLocalModel(m.path)
            else onEmbeddingModelChange(m.path)
          },
          onLoad: kind === "chat" && !isLoaded ? () => void loadLocalModel(m.path) : undefined,
          onUnload: isLoaded ? () => void unloadLocalModel() : undefined,
          onRemove: () => onRemoveModel(m),
        }
      })
  })()

  // --- actions -------------------------------------------------------------

  const activateServerModel = async (id: string) => {
    setBusyKey(id)
    try {
      const res = await switchLlamaCppModel(id, serverUrl)
      if (res.success) {
        onLlamaCppChange({ model: id })
        activateModel(`llamacpp:${id}`)
        toast({ title: t("settings.llamaCppModelSwitched", { model: id }) })
        await refreshServer()
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.llamaCppSwitchFailed"), variant: "destructive" })
      }
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setBusyKey(null)
    }
  }

  const loadServerModel = async (id: string) => {
    setBusyKey(id)
    try {
      const res = await loadLlamaCppModel(id, serverUrl)
      if (res.success) {
        onLlamaCppChange({ model: id })
        activateModel(`llamacpp:${id}`)
        toast({ title: t("settings.llamaCppModelLoaded", { model: id }) })
        await refreshServer()
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.llamaCppSwitchFailed"), variant: "destructive" })
      }
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setBusyKey(null)
    }
  }

  const unloadServerModel = async (id: string) => {
    setBusyKey(id)
    try {
      const res = await unloadLlamaCppModel(id, serverUrl)
      if (res.success) {
        toast({ title: t("settings.llamaCppModelUnloaded", { model: id }) })
        await refreshServer()
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.llamaCppSwitchFailed"), variant: "destructive" })
      }
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setBusyKey(null)
    }
  }

  const loadLocalModel = async (path: string) => {
    setBusyKey(path)
    try {
      const res = await loadModel(path)
      if (res.success) {
        toast({ title: t("common.success"), description: res.status?.modelPath ?? path })
        onRefresh()
      } else {
        toast({ title: t("common.error"), description: res.status?.error || t("settings.failedToLoadModels"), variant: "destructive" })
      }
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setBusyKey(null)
    }
  }

  /**
   * Clicking a model of the library: it goes into the memory right away and
   * the model that is loaded now leaves it (no extra button to press).
   */
  const activateLocalModel = async (path: string) => {
    setBusyKey(path)
    try {
      const res = await switchLocalModel(path)
      if (res.success) {
        activateModel(path)
        toast({ title: t("settings.modelSwitchedToMemory", { model: res.status?.modelPath || path }) })
        onRefresh()
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.llamaCppSwitchFailed"), variant: "destructive" })
      }
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setBusyKey(null)
    }
  }

  const unloadLocalModel = async () => {
    setBusyKey("unload")
    try {
      await unloadModel("chat")
      toast({ title: t("common.success"), description: t("settings.modelUnloaded") })
      onRefresh()
    } catch (error) {
      toast({ title: t("common.error"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setBusyKey(null)
    }
  }

  const testServer = async () => {
    setChecking(true)
    try {
      const res = await testLlamaCppConnection(serverUrl)
      if (res.success) {
        setServerReachable(true)
        toast({ title: t("settings.llamaCppConnected"), description: serverUrl })
        await refreshServer()
      } else {
        setServerReachable(false)
        toast({ title: t("settings.llamaCppConnectFailed"), description: res.message || serverUrl, variant: "destructive" })
      }
    } catch (error) {
      setServerReachable(false)
      toast({ title: t("settings.llamaCppConnectFailed"), description: error instanceof Error ? error.message : String(error), variant: "destructive" })
    } finally {
      setChecking(false)
    }
  }

  // --- render --------------------------------------------------------------

  const emptyHint = isLlamaCpp
    ? kind === "embed"
      ? t("settings.llamaCppNoEmbedModels")
      : t("settings.llamaCppNoServerModels")
    : provider === "ollama"
      ? t("settings.noModels")
      : t("settings.noModelsYetHint")

  // The library feeds the in-process engine and the bundled llama.cpp server.
  const canManageLibrary = isLlamaCpp ? llamaCpp.mode === "bundled" : provider !== "ollama"

  return (
    <div className="space-y-4">
      {/* ----------------------------- Engine ----------------------------- */}
      <section className="rounded-lg border border-border bg-card">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="space-y-1">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
                <Brain className="h-4 w-4 text-primary" />
              </span>
              {t("settings.engineTitle")}
            </h3>
            <p className="max-w-2xl text-xs text-muted-foreground">{t("settings.engineDescription")}</p>
          </div>
        </header>

        <div className="space-y-4 px-4 py-4">
          <RadioGroup value={provider} onValueChange={(v) => onProviderChange(v as Engine)} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {ENGINES.map(({ id, icon: Icon }) => (
              <label
                key={id}
                className={cn(
                  "flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors",
                  provider === id ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"
                )}
              >
                <RadioGroupItem value={id} className="translate-y-0" />
                <Icon className={cn("h-4 w-4 shrink-0", provider === id ? "text-primary" : "text-muted-foreground")} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{t(`settings.provider${id.charAt(0).toUpperCase()}${id.slice(1)}`)}</span>
                {provider === id && <Check className="h-4 w-4 shrink-0 text-primary" />}
              </label>
            ))}
          </RadioGroup>

          {/* The custom (OpenAI compatible) endpoint */}
          {isCustom && (
            <div className="space-y-4 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Globe className="h-4 w-4 text-primary" />
                <span className="text-sm font-medium">{t("settings.customProviderTitle")}</span>
                {customReachable === true && (
                  <Badge className="bg-emerald-500/15 text-emerald-600 border-emerald-500/40 text-[10px] py-0">
                    <CircleCheck className="h-3 w-3 me-1" />{t("settings.customProviderConnected")}
                  </Badge>
                )}
                {customReachable === false && (
                  <Badge variant="destructive" className="text-[10px] py-0">{t("settings.customProviderConnectFailed")}</Badge>
                )}
                {custom.apiKeySet && (
                  <Badge variant="outline" className="text-[10px] py-0">{t("settings.customProviderKeySet")}</Badge>
                )}
                {custom.model && (
                  <Badge variant="outline" className="font-english text-[10px] py-0" title={t("settings.customProviderModelHint")}>
                    custom:{custom.model}
                  </Badge>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="custom-url" className="text-xs text-muted-foreground">{t("settings.customProviderUrl")}</Label>
                <div className="flex gap-2">
                  <Input
                    id="custom-url"
                    dir="ltr"
                    className="font-english text-start"
                    placeholder="https://example.com/v1"
                    value={custom.baseUrl}
                    onChange={(e) => onCustomChange({ baseUrl: e.target.value })}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void testCustom() } }}
                  />
                  <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={checking || !custom.baseUrl.trim()} onClick={() => void testCustom()}>
                    {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                    <span className="ms-1 hidden sm:inline">{t("settings.customProviderTest")}</span>
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="custom-key" className="text-xs text-muted-foreground">{t("settings.customProviderKey")}</Label>
                <Input
                  id="custom-key"
                  dir="ltr"
                  type="password"
                  className="font-english text-start"
                  placeholder={custom.apiKeySet ? "••••••••" : "sk-..."}
                  value={custom.apiKey}
                  onChange={(e) => onCustomChange({ apiKey: e.target.value })}
                />
                <p className="text-[11px] text-muted-foreground">{t("settings.customProviderKeyHint")}</p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="custom-model" className="text-xs text-muted-foreground">{t("settings.customProviderModel")}</Label>
                {customModels.length > 0 ? (
                  <Select value={custom.model} onValueChange={(v) => onCustomChange({ model: v })}>
                    <SelectTrigger className="font-english"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {customModels.map((id) => (
                        <SelectItem key={id} value={id} className="font-english">
                          <span className="me-2 inline-block w-3 text-primary">{modelName === `custom:${id}` ? "●" : ""}</span>
                          {id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id="custom-model"
                    dir="ltr"
                    className="font-english text-start"
                    placeholder="model-name"
                    value={custom.model}
                    onChange={(e) => onCustomChange({ model: e.target.value })}
                  />
                )}
                <p className="text-[11px] text-muted-foreground">{t("settings.customProviderModelHint")}</p>
              </div>
            </div>
          )}

          {/* llama.cpp server settings */}
          {isLlamaCpp && (
            <div className="space-y-4 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Server className="h-4 w-4 text-primary" />
                <span className="text-sm font-medium">{t("settings.llamaCppTitle")}</span>
                {serverReachable === true && (
                  <Badge className="bg-emerald-500/15 text-emerald-600 border-emerald-500/40 text-[10px] py-0">
                    <CircleCheck className="h-3 w-3 me-1" />{t("settings.llamaCppConnected")}
                  </Badge>
                )}
                {serverReachable === false && (
                  <Badge variant="destructive" className="text-[10px] py-0">{t("settings.llamaCppConnectFailed")}</Badge>
                )}
                {serverRouter && (
                  <Badge variant="outline" className="text-[10px] py-0">{t("settings.llamaCppRouterMode")}</Badge>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="ms-auto h-7 w-7"
                  onClick={() => void refreshServer()}
                  disabled={checking}
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", checking && "animate-spin")} />
                  <span className="sr-only">{t("settings.refreshModels")}</span>
                </Button>
              </div>

              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">{t("settings.llamaCppMode")}</Label>
                <RadioGroup
                  value={llamaCpp.mode}
                  onValueChange={(v) => onLlamaCppChange({ mode: v as "bundled" | "external" })}
                  className="grid gap-2 sm:grid-cols-2"
                >
                  <label className={cn("flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2", llamaCpp.mode === "bundled" ? "border-primary bg-primary/5" : "border-border")}>
                    <RadioGroupItem value="bundled" className="translate-y-0.5" />
                    <span className="space-y-0.5">
                      <span className="block text-sm font-medium">{t("settings.llamaCppModeBundled")}</span>
                      <span className="block text-[11px] text-muted-foreground">{t("settings.llamaCppModeBundledDesc")}</span>
                    </span>
                  </label>
                  <label className={cn("flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2", llamaCpp.mode === "external" ? "border-primary bg-primary/5" : "border-border")}>
                    <RadioGroupItem value="external" className="translate-y-0.5" />
                    <span className="space-y-0.5">
                      <span className="block text-sm font-medium">{t("settings.llamaCppModeExternal")}</span>
                      <span className="block text-[11px] text-muted-foreground">{t("settings.llamaCppModeExternalDesc")}</span>
                    </span>
                  </label>
                </RadioGroup>
              </div>

              {llamaCpp.mode === "external" && (
                <div className="space-y-2">
                  <Label htmlFor="llamacpp-url" className="text-xs text-muted-foreground">{t("settings.llamaCppUrl")}</Label>
                  <div className="flex gap-2">
                    <Input
                      id="llamacpp-url"
                      dir="ltr"
                      className="font-english text-start"
                      placeholder="http://192.168.1.50:8080"
                      value={llamaCpp.url}
                      onChange={(e) => onLlamaCppChange({ url: e.target.value })}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void testServer() } }}
                    />
                    <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={checking || !llamaCpp.url.trim()} onClick={() => void testServer()}>
                      {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                      <span className="ms-1 hidden sm:inline">{t("settings.llamaCppTest")}</span>
                    </Button>
                  </div>
                </div>
              )}

              {kind === "embed" && (
                <div className="space-y-2">
                  <Label htmlFor="llamacpp-embed-model" className="text-xs text-muted-foreground">{t("settings.llamaCppEmbeddingModel")}</Label>
                  <Input
                    id="llamacpp-embed-model"
                    dir="ltr"
                    className="font-english text-start"
                    placeholder="nomic-embed-text"
                    value={llamaCpp.embeddingModel}
                    onChange={(e) => onLlamaCppChange({ embeddingModel: e.target.value })}
                  />
                  <p className="text-[11px] text-muted-foreground">{t("settings.llamaCppEmbeddingModelHint")}</p>
                </div>
              )}
            </div>
          )}

          {/* Providers that need no local model */}
          {(provider === "openai" || provider === "anthropic") && (
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <Label htmlFor="remote-model" className="text-xs text-muted-foreground">{t("settings.activeChatModel")}</Label>
              <Input
                id="remote-model"
                dir="ltr"
                className="font-english text-start"
                placeholder="gpt-4o-mini"
                value={modelName}
                onChange={(e) => onModelNameChange(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">{t("settings.remoteModelHint")}</p>
            </div>
          )}
        </div>
      </section>

      {/* ----------------------------- Models ----------------------------- */}
      <section className="rounded-lg border border-border bg-card">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="space-y-1">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
                <Cpu className="h-4 w-4 text-primary" />
              </span>
              {t("settings.modelsTitle")}
            </h3>
            <p className="max-w-2xl text-xs text-muted-foreground">{t("settings.modelsDescription")}</p>
            <p className="max-w-2xl text-[11px] text-muted-foreground/80">{t("settings.modelsClickHint")}</p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-border p-0.5">
              {(["chat", "embed"] as ListKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={cn(
                    "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                    kind === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {k === "chat" ? t("settings.chatModels") : t("settings.embeddingModels")}
                </button>
              ))}
            </div>
            {canManageLibrary && (
              <Button size="sm" variant="outline" className="shrink-0" onClick={onAddModel}>
                <Plus className="me-1 h-4 w-4" />
                {t("settings.addModel")}
              </Button>
            )}
          </div>
        </header>

        <div className="px-4 py-4">
          {rows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
              <p className="text-sm font-medium">{t("settings.noModelsYet")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{emptyHint}</p>
              {!isLlamaCpp && provider !== "ollama" && (
                <Button size="sm" variant="outline" className="mt-3" onClick={onAddModel}>
                  <Plus className="me-1 h-4 w-4" />
                  {t("settings.addModel")}
                </Button>
              )}
            </div>
          ) : (            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
              {rows.map((row) => (
                <li key={row.key} className={cn("flex flex-wrap items-center gap-3 px-3 py-2.5", row.active ? "bg-primary/5" : "hover:bg-muted/30")}>
                  <button
                    type="button"
                    onClick={row.onSelect}
                    className="flex min-w-0 flex-1 items-center gap-3 text-start"
                    aria-pressed={row.active}
                    title={row.path}
                  >
                    <span
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                        row.active ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
                      )}
                      aria-hidden
                    >
                      {busyKey === row.key ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : row.active ? (
                        <Check className="h-3 w-3" />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium" dir="auto">{row.name}</span>
                        {row.active && (
                          <Badge className="border-primary/30 bg-primary/10 text-primary text-[10px] py-0">
                            {t("settings.modelInUse")}
                          </Badge>
                        )}
                        {row.thinking === true && (
                          <Badge className="border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] py-0">
                            {t("settings.modelThinkingSupported")}
                          </Badge>
                        )}
                        {row.thinking === false && (
                          <Badge variant="outline" className="text-muted-foreground text-[10px] py-0">
                            {t("settings.modelThinkingNotSupported")}
                          </Badge>
                        )}
                        {row.state === "loaded" && (
                          <Badge className="border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] py-0">
                            {t("settings.llamaCppLoaded")}
                          </Badge>
                        )}
                        {row.state === "loading" && (
                          <Badge className="border-amber-500/40 bg-amber-500/15 text-amber-600 text-[10px] py-0">
                            <Loader2 className="h-3 w-3 me-1 animate-spin" />{t("settings.llamaCppChecking")}
                          </Badge>
                        )}
                        {row.state === "missing" && (
                          <Badge variant="outline" className="gap-1 border-amber-500/40 text-amber-600 dark:text-amber-400 text-[10px] py-0">
                            <AlertTriangle className="h-3 w-3" />
                            {t("settings.fileMissing")}
                          </Badge>
                        )}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        {row.quantization && <span dir="ltr">{row.quantization}</span>}
                        {row.parameterLabel && <span dir="ltr">{row.parameterLabel}</span>}
                        {!!row.contextLength && (
                          <span dir="ltr">
                            {t("settings.modelContextLabel")}{" "}
                            {formatNumber(row.contextLength, i18n.language, { notation: "compact", maximumFractionDigits: 1 })}
                          </span>
                        )}
                        {row.size && (
                          <span dir="ltr">{row.sizeBytes ? formatFileSize(row.sizeBytes, i18n.language) : row.size}</span>
                        )}
                        {row.subtitle && row.subtitle !== row.name && <span dir="ltr" className="opacity-70">{row.subtitle}</span>}
                      </span>
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {row.onLoad && (
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-8 w-8 border-emerald-500/50 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300"
                        disabled={busyKey === row.key}
                        title={t("settings.llamaCppLoad")}
                        onClick={row.onLoad}
                      >
                        {busyKey === row.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDriveDownload className="h-4 w-4" />}
                        <span className="sr-only">{t("settings.llamaCppLoad")}</span>
                      </Button>
                    )}
                    {row.onUnload && (
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-8 w-8 border-destructive/50 bg-destructive/10 text-destructive hover:bg-destructive/20 hover:text-destructive"
                        disabled={busyKey === row.key}
                        title={t("settings.llamaCppUnload")}
                        onClick={row.onUnload}
                      >
                        <HardDriveUpload className="h-4 w-4" />
                        <span className="sr-only">{t("settings.llamaCppUnload")}</span>
                      </Button>
                    )}
                    {row.onRemove && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        title={t("settings.removeModel")}
                        aria-label={t("settings.removeModel")}
                        onClick={row.onRemove}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}
