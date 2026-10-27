import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { CircleCheck, Globe, Loader2, Network, Pencil, PlugZap, Plus, RefreshCw, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useToast } from "@/hooks/useToast"
import {
  addCustomProvider, activateCustomProviderModel, removeCustomProvider,
  testCustomProviderById, testProxySettings, updateCustomProvider, type CustomProvider, type ProxyTestResult,
} from "@/api/settings"

export interface CustomProvidersPanelProps {
  providers: CustomProvider[]
  activeProviderId: string
  /** The model of the chat, in the "custom:<providerId>:<model>" form. */
  activeModel: string
  onChanged: (providers: CustomProvider[], activeProviderId: string) => void
  /** The proxy of the machine: some providers are only reachable through it. */
  proxy: { enabled: boolean; url: string }
  onProxyChange: (patch: { enabled?: boolean; url?: string }) => void
}

/**
 * The custom providers: every endpoint that speaks the OpenAI chat API.
 *
 * A provider has its own address, its own key and its own list of models.
 * The models of the endpoint can be dozens: only the ones that are added to
 * the provider are shown, so the list stays short and clear.
 */
export function CustomProvidersPanel({
  providers, activeProviderId, activeModel, onChanged,
  proxy = { enabled: true, url: "" },
  onProxyChange = () => {},
}: CustomProvidersPanelProps) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<CustomProvider | null>(null)
  const [pickerFor, setPickerFor] = useState<CustomProvider | null>(null)
  const [allModels, setAllModels] = useState<string[]>([])
  const [filter, setFilter] = useState("")
  const [proxyTesting, setProxyTesting] = useState(false)
  const [proxyResult, setProxyResult] = useState<{
    proxyUrl?: string
    providers?: {
      id: string
      name: string
      withProxy: ProxyTestResult
      withoutProxy: ProxyTestResult
      needsProxy: boolean
    }[]
  } | null>(null)

  // The form of the "add provider" dialog.
  const [name, setName] = useState("")
  const [baseUrl, setBaseUrl] = useState("")
  const [apiKey, setApiKey] = useState("")

  /** Test the proxy: the same request with and without it. */
  const testProxy = useCallback(async () => {
    setProxyTesting(true)
    try {
      const res = await testProxySettings(proxy.url.trim())
      // The request itself failed (no provider stored, network error): there
      // are no per-provider rows, so the reason has to come from the message.
      if (!res.providers?.length) {
        toast({
          title: t("settings.proxyConnectFailed"),
          description: res.message || t("settings.proxyConnectFailed"),
          variant: "destructive",
        })
        return
      }
      setProxyResult({ proxyUrl: res.proxyUrl, providers: res.providers })
      const failed = res.providers.filter(p => !p.withProxy.ok)
      if (failed.length) {
        toast({
          title: t("settings.proxyConnectFailed"),
          description: failed.map(p => `${p.name}: ${p.withProxy.message}`).join(" - "),
          variant: "destructive",
        })
      } else {
        toast({ title: t("settings.proxyWorks") })
      }
    } finally {
      setProxyTesting(false)
    }
  }, [proxy.url, t, toast])

  const fillForm = (p?: CustomProvider) => {
    setName(p?.name || "")
    setBaseUrl(p?.baseUrl || "")
    setApiKey("")
  }

  /** Add a provider and store it on the server. */
  const saveProvider = useCallback(async () => {
    if (!baseUrl.trim() || !apiKey.trim()) {
      toast({ title: t("common.error"), description: t("settings.customProviderUrlAndKeyRequired"), variant: "destructive" })
      return
    }
    setBusy("add")
    try {
      const res = await addCustomProvider({ name: name.trim() || baseUrl.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() })
      if (res.success && res.providers) {
        onChanged(res.providers, activeProviderId)
        setAdding(false)
        fillForm()
        toast({ title: t("settings.customProviderAddedProvider", { name: name.trim() || baseUrl.trim() }) })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderSaveFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [name, baseUrl, apiKey, activeProviderId, onChanged, t, toast])

  /** Change the name, the address or the key of a provider. */
  const saveEdit = useCallback(async () => {
    if (!editing) return
    setBusy(editing.id)
    try {
      const payload: { name?: string; baseUrl?: string; apiKey?: string } = {}
      if (editing.name !== name.trim()) payload.name = name.trim()
      if (editing.baseUrl !== baseUrl.trim()) payload.baseUrl = baseUrl.trim()
      if (apiKey.trim()) payload.apiKey = apiKey.trim()
      const res = await updateCustomProvider(editing.id, payload)
      if (res.success && res.providers) {
        onChanged(res.providers, activeProviderId)
        setEditing(null)
        fillForm()
        toast({ title: t("settings.customProviderUpdated") })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderSaveFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [editing, name, baseUrl, apiKey, activeProviderId, onChanged, t, toast])

  /** Remove a provider. */
  const remove = useCallback(async (provider: CustomProvider) => {
    setBusy(provider.id)
    try {
      const res = await removeCustomProvider(provider.id)
      if (res.success && res.providers) {
        // When the active provider was removed, the server has already picked
        // the next one: adopt its id, not the deleted one.
        onChanged(res.providers, res.activeProviderId ?? (res.providers.length ? activeProviderId : ""))
        toast({ title: t("settings.customProviderRemovedProvider", { name: provider.name }) })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderSaveFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [activeProviderId, onChanged, t, toast])

  /** Test a provider: the models it serves are the models it can use. */
  const test = useCallback(async (provider: CustomProvider) => {
    setBusy(provider.id)
    try {
      const res = await testCustomProviderById(provider.id)
      if (res.success) {
        toast({ title: t("settings.customProviderConnected"), description: `${res.models?.length ?? 0} models` })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderConnectFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [t, toast])

  /** Open the list of the models of a provider: the added ones can be removed,
   *  the other ones can be added. */
  const openPicker = useCallback(async (provider: CustomProvider) => {
    setBusy(provider.id)
    try {
      const res = await testCustomProviderById(provider.id)
      if (res.success) {
        setAllModels(res.models || [])
        setFilter("")
        setPickerFor(provider)
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderConnectFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [t, toast])

  /** Add a model to a provider. */
  const addModel = useCallback(async (provider: CustomProvider, model: string) => {
    const next = Array.from(new Set([...provider.models, model]))
    setBusy(provider.id)
    try {
      const res = await updateCustomProvider(provider.id, { models: next })
      if (res.success && res.providers) {
        onChanged(res.providers, activeProviderId)
        setPickerFor({ ...provider, models: next })
        toast({ title: t("settings.customProviderModelAdded", { model }) })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderSaveFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [activeProviderId, onChanged, t, toast])

  /** Remove a model from a provider. */
  const removeModel = useCallback(async (provider: CustomProvider, model: string) => {
    const next = provider.models.filter(m => m !== model)
    setBusy(provider.id)
    try {
      const res = await updateCustomProvider(provider.id, { models: next })
      if (res.success && res.providers) {
        onChanged(res.providers, activeProviderId)
        setPickerFor({ ...provider, models: next })
        toast({ title: t("settings.customProviderModelRemoved", { model }) })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderSaveFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [activeProviderId, onChanged, t, toast])

  /** Make a model the model of the chat. */
  const activate = useCallback(async (provider: CustomProvider, model: string) => {
    setBusy(`${provider.id}:${model}`)
    try {
      const res = await activateCustomProviderModel(provider.id, model)
      if (res.success) {
        onChanged(providers, provider.id)
        toast({ title: t("settings.customProviderModelSwitched", { model }) })
      } else {
        toast({ title: t("common.error"), description: res.message || t("settings.customProviderSwitchFailed"), variant: "destructive" })
      }
    } finally {
      setBusy(null)
    }
  }, [providers, onChanged, t, toast])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Globe className="h-4 w-4 text-primary" />
        <span className="text-sm font-medium">{t("settings.customProvidersTitle")}</span>
        <Badge variant="outline" className="text-[10px] py-0">
          {t("settings.customProviderCount", { count: providers.length })}
        </Badge>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ms-auto"
          onClick={() => { fillForm(); setAdding(true) }}
        >
          <Plus className="h-3.5 w-3.5" />
          <span className="ms-1">{t("settings.customProviderAddProvider")}</span>
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">{t("settings.customProvidersHint")}</p>

      {/* The proxy: some providers are only reachable through it. */}
      <div className="space-y-2 rounded-md border border-border bg-background/40 p-2.5">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-primary" />
          <span className="text-xs font-medium">{t("settings.proxyTitle")}</span>
          <div className="ms-auto flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">
              {proxy.enabled ? t("settings.proxyOn") : t("settings.proxyOff")}
            </span>
            <Switch
              checked={proxy.enabled}
              onCheckedChange={(checked) => onProxyChange({ enabled: checked })}
            />
          </div>
        </div>
        {proxy.enabled && (
          <div className="flex gap-2">
            <Input
              dir="ltr"
              className="font-english h-8 text-start text-xs"
              placeholder={t("settings.proxyUrlPlaceholder")}
              value={proxy.url}
              onChange={(e) => onProxyChange({ url: e.target.value })}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 shrink-0"
              disabled={proxyTesting}
              onClick={() => void testProxy()}
            >
              {proxyTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
              <span className="ms-1">{t("settings.proxyTest")}</span>
            </Button>
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">{t("settings.proxyHint")}</p>
        {proxyResult?.providers?.map(p => (
          <p key={p.id} className="flex items-center gap-1.5 text-[11px]">
            <span className="font-medium">{p.name}</span>
            <span className={p.withProxy.ok ? "text-emerald-600" : "text-destructive"}>
              {t("settings.proxyWith")}: {p.withProxy.ok ? `OK (${p.withProxy.models})` : p.withProxy.message}
            </span>
            <span className={p.withoutProxy.ok ? "text-emerald-600" : "text-muted-foreground"}>
              {t("settings.proxyWithout")}: {p.withoutProxy.ok ? `OK (${p.withoutProxy.models})` : p.withoutProxy.message}
            </span>
            {p.needsProxy && <Badge variant="secondary" className="text-[10px]">{t("settings.proxyNeeded")}</Badge>}
          </p>
        ))}
      </div>

      {providers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center">
          <p className="text-sm font-medium">{t("settings.customProviderNoProviders")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t("settings.customProviderNoProvidersHint")}</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {providers.map((provider) => {
            const isActive = activeModel.startsWith(`custom:${provider.id}:`)
            return (
              <li
                key={provider.id}
                className={
                  isActive
                    ? "space-y-2 rounded-lg border border-primary bg-primary/5 p-3"
                    : "space-y-2 rounded-lg border border-border p-3"
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{provider.name}</span>
                  <Badge variant="outline" className="font-english text-[10px] py-0">{provider.id}</Badge>
                  {isActive && (
                    <Badge className="bg-primary/15 text-primary text-[10px] py-0">{t("settings.customProviderActiveModel")}</Badge>
                  )}
                  {provider.apiKeySet && (
                    <Badge variant="outline" className="text-[10px] py-0">{t("settings.customProviderKeySet")}</Badge>
                  )}
                  <span className="ms-auto flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title={t("settings.customProviderTest")}
                      disabled={busy === provider.id}
                      onClick={() => void test(provider)}
                    >
                      {busy === provider.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      title={t("settings.customProviderEdit")}
                      onClick={() => { fillForm(provider); setEditing(provider) }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      title={t("settings.customProviderRemoveProvider")}
                      disabled={busy === provider.id}
                      onClick={() => void remove(provider)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </span>
                </div>

                <p className="font-english text-[11px] text-muted-foreground" dir="ltr">{provider.baseUrl}</p>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {provider.models.length > 0
                        ? t("settings.customProviderModelsAdded", { count: provider.models.length })
                        : t("settings.customProviderNoModelsAdded")}
                    </span>
                    <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => void openPicker(provider)}>
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span className="ms-1">{t("settings.customProviderAddModel")}</span>
                    </Button>
                  </div>
                  {provider.models.length > 0 && (
                    <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
                      {provider.models.map((model) => {
                        const modelKey = `custom:${provider.id}:${model}`
                        return (
                          <li key={model} className="flex items-center gap-2 px-2.5 py-1.5">
                            <button
                              type="button"
                              onClick={() => void activate(provider, model)}
                              disabled={busy === `${provider.id}:${model}`}
                              className="flex min-w-0 flex-1 items-center gap-2 text-start font-english text-xs hover:text-primary"
                            >
                              {busy === `${provider.id}:${model}`
                                ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                                : <span className={
                                  activeModel === modelKey
                                    ? "h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                                    : "h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/30"
                                } />}
                              <span className="truncate">{model}</span>
                            </button>
                            {activeModel === modelKey && (
                              <Badge className="bg-primary/15 text-primary text-[10px] py-0">
                                <CircleCheck className="me-1 h-2.5 w-2.5" />{t("settings.customProviderActiveModel")}
                              </Badge>
                            )}
                            <button
                              type="button"
                              onClick={() => void removeModel(provider, model)}
                              title={t("settings.customProviderRemoveModel")}
                              className="shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {/* Add a provider */}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("settings.customProviderAddProvider")}</DialogTitle>
            <DialogDescription>{t("settings.customProviderAddProviderHint")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="cp-name" className="text-xs">{t("settings.customProviderName")}</Label>
              <Input id="cp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Bynara / OpenRouter" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cp-url" className="text-xs">{t("settings.customProviderUrl")}</Label>
              <Input id="cp-url" dir="ltr" className="font-english text-start" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cp-key" className="text-xs">{t("settings.customProviderKey")}</Label>
              <Input id="cp-key" dir="ltr" type="password" className="font-english text-start" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
              <p className="text-[11px] text-muted-foreground">{t("settings.customProviderKeyHint")}</p>
            </div>
            <Button type="button" className="w-full" disabled={busy === "add"} onClick={() => void saveProvider()}>
              {busy === "add" && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
              {t("settings.customProviderSaveProvider")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit a provider */}
      <Dialog open={!!editing} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("settings.customProviderEdit")}</DialogTitle>
            <DialogDescription>{t("settings.customProviderEditHint")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="ce-name" className="text-xs">{t("settings.customProviderName")}</Label>
              <Input id="ce-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ce-url" className="text-xs">{t("settings.customProviderUrl")}</Label>
              <Input id="ce-url" dir="ltr" className="font-english text-start" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ce-key" className="text-xs">{t("settings.customProviderKey")}</Label>
              <Input id="ce-key" dir="ltr" type="password" className="font-english text-start" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="••••••••" />
              <p className="text-[11px] text-muted-foreground">{t("settings.customProviderKeyHint")}</p>
            </div>
            <Button type="button" className="w-full" disabled={busy === editing?.id} onClick={() => void saveEdit()}>
              {busy === editing?.id && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
              {t("common.save")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* The models of a provider */}
      <Dialog open={!!pickerFor} onOpenChange={(open) => { if (!open) setPickerFor(null) }}>
        <DialogContent className="max-h-[80vh] max-w-lg overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle>{t("settings.customProviderAddModel")}</DialogTitle>
            <DialogDescription>{t("settings.customProviderPickerHint")}</DialogDescription>
          </DialogHeader>
          <Input
            dir="ltr"
            className="font-english"
            placeholder="filter..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-md border border-border">
            {allModels
              .filter((id) => !filter.trim() || id.toLowerCase().includes(filter.trim().toLowerCase()))
              .map((id) => {
                const added = pickerFor?.models.includes(id)
                return (
                  <li key={id} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate font-english text-xs">{id}</span>
                    {added ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => pickerFor && void removeModel(pickerFor, id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                        <span className="ms-1">{t("settings.customProviderRemove")}</span>
                      </Button>
                    ) : (
                      <Button type="button" variant="outline" size="sm" onClick={() => pickerFor && void addModel(pickerFor, id)}>
                        <Plus className="h-3.5 w-3.5" />
                        <span className="ms-1">{t("settings.customProviderAdd")}</span>
                      </Button>
                    )}
                  </li>
                )
              })}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  )
}
