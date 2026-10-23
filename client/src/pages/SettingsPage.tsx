import { useEffect, useMemo, useRef, useState } from "react"
import { Save, Brain, Database, Sliders, Shield, ShieldCheck, Split, Files, Download, Upload, Globe, Palette, FileText, Search, Settings2, CircleCheck, Loader2, RefreshCw, Info, Zap, Trash2, ExternalLink, ListOrdered } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useTheme } from "@/components/ui/theme-provider"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { AddModelDialog } from "@/components/settings/AddModelDialog"
import { AiModelsSection } from "@/components/settings/AiModelsSection"
import { DocumentManager } from "@/components/documents/DocumentManager"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { getSettings, updateSettings, updateSetting as updateSettingOnServer, getAvailableModels, getModelStatus, removeModelFromLibrary, testWebSearch, clearWebSearchApiKey, testRerank, type ModelEntry, type SettingsPayload, type ModelStatus, type CustomProvider, type WebSearchTestResult, type RerankTestResult } from "@/api/settings"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router-dom"

interface Settings {
  modelName: string
  llmProvider: "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic" | "custom"
  llamaCppMode: "bundled" | "external"
  llamaCppUrl: string
  llamaCppModel: string
  llamaCppEmbeddingModel: string
  embeddingModel: string
  chunkSize: number
  chunkOverlap: number
  maxRetrievalResults: number
  similarityThreshold: number
  responseMaxLength: number
  temperature: number
  topP: number
  topK: number
  minP: number
  repeatPenalty: number
  useModelDefaults: boolean
  enableStreaming: boolean
  enableCaching: boolean
  semanticCacheEnabled: boolean
  semanticCacheThreshold: number
  semanticCacheTtlMinutes: number
  answerVerification: boolean
  answerVerificationMinConfidence: number
  queryDecomposition: boolean
  contextExpansion: boolean
  contextExpansionWindow: number
  /** Light Persian stemming in the BM25 keyword search (کتاب ↔ کتاب‌ها). */
  bm25Stemming: boolean
  /** LLM-written context prepended to each chunk before embedding (ingestion). */
  contextualEnrichment: boolean
  customProviders: CustomProvider[]
  activeCustomProviderId: string
  proxyEnabled: boolean
  proxyUrl: string
  /** Read-only: the proxy the server really uses, and where it comes from. */
  proxyEffective?: { enabled: boolean; url: string; source: "setting" | "env" | "off" | "none" }
  /** Web search: live results for questions the documents cannot answer. */
  webSearchProvider: "tavily" | "langsearch" | "brave" | "searxng" | "duckduckgo" | "bing" | "googlenews" | "none"
  /** Read-only: the key itself never comes back from the server. */
  webSearchApiKeySet?: boolean
  webSearchSearxngUrl: string
  webSearchMaxResults: number
  /** Cross-encoder reranker: the top of the hybrid ranking is re-scored. */
  rerankEnabled: boolean
  rerankUrl: string
  rerankModel: string
  rerankCandidates: number
  rerankMinScore: number
  storageLocation: string
  systemPrompt: string
  systemPromptRag: string
  systemPromptNonRag: string
}

const FIELD_LABELS: Partial<Record<keyof Settings, string>> = {
  modelName: 'settings.activeChatModel',
  embeddingModel: 'settings.embeddingModel',
  llmProvider: 'settings.llmProvider',
  chunkSize: 'settings.chunkSizeLabel',
  chunkOverlap: 'settings.chunkOverlapLabel',
  maxRetrievalResults: 'settings.maxRetrievalResultsLabel',
  similarityThreshold: 'settings.similarityThresholdLabel',
  responseMaxLength: 'settings.responseMaxLengthLabel',
  temperature: 'settings.temperatureLabel',
  topP: 'settings.topPLabel',
  topK: 'settings.topKLabel',
  minP: 'settings.minPLabel',
  repeatPenalty: 'settings.repeatPenaltyLabel',
  useModelDefaults: 'settings.useModelDefaults',
  enableStreaming: 'settings.enableStreaming',
  enableCaching: 'settings.enableCaching',
  semanticCacheEnabled: 'settings.semanticCacheEnabled',
  semanticCacheThreshold: 'settings.semanticCacheThresholdLabel',
  semanticCacheTtlMinutes: 'settings.semanticCacheTtlLabel',
  answerVerification: 'settings.answerVerification',
  answerVerificationMinConfidence: 'settings.answerVerificationMinConfidenceLabel',
  queryDecomposition: 'settings.queryDecomposition',
  contextExpansion: 'settings.contextExpansion',
  contextExpansionWindow: 'settings.contextExpansionWindowLabel',
  bm25Stemming: 'settings.bm25Stemming',
  contextualEnrichment: 'settings.contextualEnrichment',
  activeCustomProviderId: 'settings.customProviderActive',
  proxyEnabled: 'settings.proxyTitle',
  proxyUrl: 'settings.proxyUrl',
  webSearchProvider: 'settings.webSearchProvider',
  webSearchSearxngUrl: 'settings.webSearchSearxngUrl',
  webSearchMaxResults: 'settings.webSearchMaxResults',
  rerankEnabled: 'settings.rerank',
  rerankUrl: 'settings.rerankUrl',
  rerankModel: 'settings.rerankModel',
  rerankCandidates: 'settings.rerankCandidates',
  rerankMinScore: 'settings.rerankMinScore',
  storageLocation: 'settings.storageLocation',
  systemPrompt: 'settings.systemPrompt',
  systemPromptRag: 'settings.systemPromptRag',
  systemPromptNonRag: 'settings.systemPromptNonRag',
}

const LANGUAGE_OPTIONS = [
  { code: "en", label: "English" },
  { code: "fa", label: "فارسی" },
]

export function SettingsPage() {
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const { theme, setTheme } = useTheme()
  const [searchParams] = useSearchParams()
  const [activeTab, setActiveTab] = useState(() => {
    const requested = searchParams.get('tab')
    const tabs = ['general', 'models', 'documents', 'retrieval', 'system']
    return requested && tabs.includes(requested) ? requested : 'general'
  })
  const [settings, setSettings] = useState<Settings | null>(null)
  const [availableModels, setAvailableModels] = useState<ModelEntry[]>([])
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)
  const [addModelOpen, setAddModelOpen] = useState(false)
  const [removingModel, setRemovingModel] = useState<ModelEntry | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  // The web-search key never comes back from the server: the field starts
  // empty and only a typed value is sent.
  const [webSearchKeyInput, setWebSearchKeyInput] = useState("")
  const [webSearchTesting, setWebSearchTesting] = useState(false)
  const [webSearchTestResult, setWebSearchTestResult] = useState<WebSearchTestResult | null>(null)
  const [rerankTesting, setRerankTesting] = useState(false)
  const [rerankTestResult, setRerankTestResult] = useState<RerankTestResult | null>(null)

  useEffect(() => {
    loadSettings()
    loadAvailableModels()
  }, [])

  const loadSettings = async () => {
    try {
      const response = await getSettings()
      const next = { ...response.settings, systemPrompt: response.settings.systemPrompt ?? "", systemPromptRag: response.settings.systemPromptRag ?? "", systemPromptNonRag: response.settings.systemPromptNonRag ?? "" }
      setSettings(next)
      setSavedSnapshot(JSON.stringify(next))
    } catch (error) {
      console.error("Error loading settings:", error)
      toast({
        title: t('common.error'),
        description: t('settings.failedToLoadSettings'),
        variant: "destructive",
      })
    }
  }

  const loadAvailableModels = async () => {
    try {
      const [modelsRes, status] = await Promise.all([getAvailableModels(), getModelStatus().catch(() => null)])
      setAvailableModels(modelsRes.models)
      setModelStatus(status)
    } catch (error) {
      console.error("Error loading models:", error)
      toast({
        title: t('common.error'),
        description: t('settings.failedToLoadModels'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  // A typed-but-unsaved web-search key counts as a change too.
  const dirty = !!settings && !!savedSnapshot
    && (JSON.stringify(settings) !== savedSnapshot || !!webSearchKeyInput.trim())

  const changedKeys = useMemo<(keyof Settings)[]>(() => {
    if (!settings || !savedSnapshot) return []
    const saved = JSON.parse(savedSnapshot) as Settings
    return (Object.keys(settings) as (keyof Settings)[]).filter((key) => settings[key] !== saved[key])
  }, [settings, savedSnapshot])

  const fieldLabel = (key: keyof Settings) =>
    t(FIELD_LABELS[key] ?? String(key), { defaultValue: String(key) }).replace(/[:：]\s*$/, '')

  const revertChanges = () => {
    if (!savedSnapshot) return
    setSettings(JSON.parse(savedSnapshot) as Settings)
    setWebSearchKeyInput("")
  }

  // Warn before losing unsaved edits on reload/close
  useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const retryLoad = () => {
    setLoading(true)
    loadSettings()
    loadAvailableModels()
  }

  const handleSaveSettings = async () => {
    if (!settings) return

    setSaving(true)
    try {
      // The providers have their own endpoints: they are not part of the
      // general settings (their keys stay on the server).
      const payload: SettingsPayload = { ...settings }
      delete (payload as { customProviders?: unknown }).customProviders
      // A read-only flag of the public settings, not a setting.
      delete (payload as { webSearchApiKeySet?: unknown }).webSearchApiKeySet
      // Only a key the user has just typed is sent: an empty field must not
      // wipe the stored one.
      const typedKey = webSearchKeyInput.trim()
      if (typedKey) payload.webSearchApiKey = typedKey
      await updateSettings(payload)
      const nextSettings = typedKey ? { ...settings, webSearchApiKeySet: true } : settings
      setSavedSnapshot(JSON.stringify(nextSettings))
      if (typedKey) setWebSearchKeyInput("")
      // Re-read: the server computes a few fields (the effective proxy, the
      // key-is-set flag) that the form must show as they really are.
      await loadSettings()
      toast({
        title: t('common.success'),
        description: t('settings.settingsSaved'),
      })
    } catch (error) {
      console.error("Error saving settings:", error)
      toast({
        title: t('common.error'),
        description: error instanceof Error ? error.message : t('settings.failedToSaveSettings'),
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  const handleExportSettings = () => {
    if (!settings) return
    const blob = new Blob([JSON.stringify({ settings }, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "docqai-settings.json"
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    toast({
      title: t('common.success'),
      description: t('settings.settingsExported'),
    })
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      const incoming = parsed.settings ?? parsed
      if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming)) {
        throw new Error(t('settings.invalidSettingsFile'))
      }
      await updateSettings(incoming as SettingsPayload)
      await loadSettings()
      toast({
        title: t('common.success'),
        description: t('settings.settingsImported'),
      })
    } catch (error) {
      console.error("Error importing settings:", error)
      toast({
        title: t('common.error'),
        description: error instanceof Error ? error.message : t('settings.importFailed'),
        variant: "destructive",
      })
    }
  }

  const updateSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev))
  }

  /** Store one setting on the server right away (no waiting for the save). */
  const saveSetting = async (key: string, value: unknown) => {
    try {
      await updateSettingOnServer(key, value)
      setSavedSnapshot((prev) => {
        if (!prev) return prev
        try {
          const parsed = JSON.parse(prev) as Settings
          parsed[key as keyof Settings] = value as never
          return JSON.stringify(parsed)
        } catch {
          return prev
        }
      })
    } catch (error) {
      toast({
        title: t('common.error'),
        description: error instanceof Error ? error.message : t('settings.failedToSaveSettings'),
        variant: "destructive",
      })
    }
  }

  /** One real web search, so the connection can be proven before a chat uses it. */
  const handleTestWebSearch = async () => {
    if (!settings) return
    setWebSearchTesting(true)
    setWebSearchTestResult(null)
    try {
      const result = await testWebSearch({
        provider: settings.webSearchProvider,
        // The key of the field, or the one already stored on the server.
        apiKey: webSearchKeyInput.trim() || undefined,
        searxngUrl: settings.webSearchSearxngUrl,
        maxResults: settings.webSearchMaxResults,
      })
      setWebSearchTestResult(result)
    } finally {
      setWebSearchTesting(false)
    }
  }

  /** Forget the stored key (it is never sent back to the browser). */
  const handleTestRerank = async () => {
    if (!settings) return
    setRerankTesting(true)
    setRerankTestResult(null)
    try {
      const result = await testRerank({
        url: settings.rerankUrl,
        model: settings.rerankModel,
      })
      setRerankTestResult(result)
    } finally {
      setRerankTesting(false)
    }
  }

  const handleClearWebSearchKey = async () => {
    const result = await clearWebSearchApiKey()
    if (!result.success) {
      toast({
        title: t('common.error'),
        description: result.message || t('settings.failedToSaveSettings'),
        variant: 'destructive',
      })
      return
    }
    setWebSearchKeyInput("")
    setSettings((prev) => (prev ? { ...prev, webSearchApiKeySet: false } : prev))
    setSavedSnapshot((prev) => {
      if (!prev) return prev
      try {
        const parsed = JSON.parse(prev) as Settings
        parsed.webSearchApiKeySet = false
        return JSON.stringify(parsed)
      } catch {
        return prev
      }
    })
    toast({ title: t('common.success'), description: t('settings.webSearchKeyCleared') })
  }

  // The library holds the GGUF files the user added; Ollama contributes its own models.
  const libraryModels = useMemo(
    () => availableModels.filter((m) => m.provider === "local"),
    [availableModels]
  )
  const ollamaModels = useMemo(
    () => availableModels.filter((m) => m.provider === "ollama"),
    [availableModels]
  )
  const modelDefaultsOn = !!settings?.useModelDefaults
  // Web search: the key field only matters for the services that use one.
  const webSearchProvider = settings?.webSearchProvider ?? 'tavily'
  const webSearchNeedsKey = ['tavily', 'brave', 'langsearch'].includes(webSearchProvider)
  // Tavily's key is optional (keyless mode); the other two cannot run without one.
  const webSearchKeyMissing = ['brave', 'langsearch'].includes(webSearchProvider)
    && !settings?.webSearchApiKeySet
    && !webSearchKeyInput.trim()
  const webSearchKeyPage = webSearchProvider === 'brave'
    ? 'https://api-dashboard.search.brave.com/register'
    : webSearchProvider === 'langsearch'
      ? 'https://langsearch.com/dashboard'
      : ''

  const handleModelAdded = (model: ModelEntry) => {
    toast({
      title: t('settings.modelAdded'),
      description: t('settings.modelAddedDescription', { name: model.displayName }),
    })
    // Select the model that was just added (still saved with the Save button).
    if (model.kind === 'embed') updateSetting('embeddingModel', model.path)
    else updateSetting('modelName', model.path)
    void loadAvailableModels()
  }

  const handleRemoveModel = async () => {
    const target = removingModel
    if (!target?.id) return
    try {
      const res = await removeModelFromLibrary(target.id)
      const nextModelName = res?.settings?.modelName
      const nextEmbedding = res?.settings?.embeddingModel
      // Removal may clear the active selection server-side: adopt it in both the
      // working copy and the saved snapshot so no phantom "unsaved change" shows.
      if (typeof nextModelName === 'string' || typeof nextEmbedding === 'string') {
        setSettings(prev => prev
          ? {
              ...prev,
              ...(typeof nextModelName === 'string' ? { modelName: nextModelName } : {}),
              ...(typeof nextEmbedding === 'string' ? { embeddingModel: nextEmbedding } : {}),
            }
          : prev)
        setSavedSnapshot(prevSnapshot => {
          if (!prevSnapshot) return prevSnapshot
          try {
            const saved = JSON.parse(prevSnapshot) as Settings
            if (typeof nextModelName === 'string') saved.modelName = nextModelName
            if (typeof nextEmbedding === 'string') saved.embeddingModel = nextEmbedding
            return JSON.stringify(saved)
          } catch {
            return prevSnapshot
          }
        })
      }
      toast({
        title: t('settings.modelRemoved'),
        description: t('settings.removedModelDescription', { name: target.displayName }),
      })
      setRemovingModel(null)
      void loadAvailableModels()
    } catch (error) {
      toast({
        title: t('common.error'),
        description: error instanceof Error ? error.message : t('settings.failedToLoadModels'),
        variant: "destructive",
      })
    }
  }

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 bg-muted rounded w-1/3"></div>
        <div className="grid gap-6">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-48 bg-muted rounded-lg"></div>
          ))}
        </div>
      </div>
    )
  }

  // The API is unreachable: show an actionable state instead of a skeleton that never ends.
  if (!settings) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Card className="w-full max-w-md text-center">
          <CardHeader>
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
              <Shield className="h-6 w-6 text-destructive" />
            </div>
            <CardTitle>{t('settings.failedToLoadSettings')}</CardTitle>
            <CardDescription>{t('settings.loadFailedHint')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={retryLoad}>
              <RefreshCw className="me-2 h-4 w-4" />
              {t('common.retry')}
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t('settings.title')}
          </h1>
          <p className="text-muted-foreground">
            {t('settings.configureSystem')}
          </p>
        </div>
        <Button
          onClick={handleSaveSettings}
          disabled={saving || !dirty}
        >
          <Save className="h-4 w-4 ms-2" />
          {saving ? t('settings.saving') : t('settings.saveSettings')}
        </Button>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid grid-cols-5 w-full h-auto gap-1">
          <TabsTrigger value="general" className="flex-col sm:flex-row gap-1 py-2">
            <Globe className="h-4 w-4" />
            <span className="text-xs sm:text-sm">{t('settings.tabGeneral')}</span>
          </TabsTrigger>
          <TabsTrigger value="models" className="flex-col sm:flex-row gap-1 py-2">
            <Brain className="h-4 w-4" />
            <span className="text-xs sm:text-sm">{t('settings.tabModels')}</span>
          </TabsTrigger>
          <TabsTrigger value="documents" className="flex-col sm:flex-row gap-1 py-2">
            <FileText className="h-4 w-4" />
            <span className="text-xs sm:text-sm">{t('settings.tabDocuments')}</span>
          </TabsTrigger>
          <TabsTrigger value="retrieval" className="flex-col sm:flex-row gap-1 py-2">
            <Search className="h-4 w-4" />
            <span className="text-xs sm:text-sm">{t('settings.tabRetrieval')}</span>
          </TabsTrigger>
          <TabsTrigger value="system" className="flex-col sm:flex-row gap-1 py-2">
            <Shield className="h-4 w-4" />
            <span className="text-xs sm:text-sm">{t('settings.tabSystem')}</span>
          </TabsTrigger>
        </TabsList>

        {/* ------------------------------ General ------------------------------ */}
        <TabsContent value="general" className="mt-4 space-y-4">
          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Globe className="h-4 w-4 text-primary" />
                </div>
                {t('settings.language')}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Select
                value={i18n.language.startsWith("fa") ? "fa" : "en"}
                onValueChange={(value) => i18n.changeLanguage(value)}
              >
                <SelectTrigger className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LANGUAGE_OPTIONS.map((lang) => (
                    <SelectItem key={lang.code} value={lang.code}>{lang.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Palette className="h-4 w-4 text-primary" />
                </div>
                {t('settings.theme')}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Select value={theme} onValueChange={(value) => setTheme(value as typeof theme)}>
                <SelectTrigger className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">{t('settings.light')}</SelectItem>
                  <SelectItem value="dark">{t('settings.dark')}</SelectItem>
                  <SelectItem value="system">{t('settings.system')}</SelectItem>
                </SelectContent>
              </Select>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------- Models ------------------------------- */}
        <TabsContent value="models" className="mt-4 space-y-4">
          <AiModelsSection
            provider={settings.llmProvider}
            onProviderChange={(provider) => updateSetting("llmProvider", provider)}
            llamaCpp={{
              mode: settings.llamaCppMode,
              url: settings.llamaCppUrl,
              model: settings.llamaCppModel,
              embeddingModel: settings.llamaCppEmbeddingModel,
            }}
            onLlamaCppChange={(patch) => {
              if (patch.mode !== undefined) updateSetting("llamaCppMode", patch.mode)
              if (patch.url !== undefined) updateSetting("llamaCppUrl", patch.url)
              if (patch.model !== undefined) updateSetting("llamaCppModel", patch.model)
              if (patch.embeddingModel !== undefined) updateSetting("llamaCppEmbeddingModel", patch.embeddingModel)
            }}
            customProviders={settings.customProviders || []}
            activeCustomProviderId={settings.activeCustomProviderId || ""}
            onCustomProvidersChange={(providers, activeId) => {
              // The panel stores its changes on the server: the page only
              // follows them.
              updateSetting("customProviders", providers)
              updateSetting("activeCustomProviderId", activeId)
              setSavedSnapshot((prev) => {
                if (!prev) return prev
                try {
                  const parsed = JSON.parse(prev) as Settings
                  parsed.customProviders = providers
                  parsed.activeCustomProviderId = activeId
                  return JSON.stringify(parsed)
                } catch {
                  return prev
                }
              })
            }}
            modelName={settings.modelName}
            embeddingModel={settings.embeddingModel}
            proxy={{ enabled: settings.proxyEnabled !== false, url: settings.proxyUrl || "" }}
            onProxyChange={(patch) => {
              // The proxy takes effect at once: it is stored on the server
              // without waiting for the save button.
              const next = {
                enabled: patch.enabled !== undefined ? patch.enabled : settings.proxyEnabled !== false,
                url: patch.url !== undefined ? patch.url : settings.proxyUrl || "",
              }
              updateSetting("proxyEnabled", next.enabled)
              updateSetting("proxyUrl", next.url)
              void saveSetting("proxyEnabled", next.enabled)
              void saveSetting("proxyUrl", next.url)
            }}
            onModelNameChange={(value) => updateSetting("modelName", value)}
            onEmbeddingModelChange={(value) => updateSetting("embeddingModel", value)}
            library={libraryModels}
            ollamaModels={ollamaModels}
            modelStatus={modelStatus}
            onRefresh={loadAvailableModels}
            onRemoveModel={setRemovingModel}
            onAddModel={() => setAddModelOpen(true)}
            onModelActivated={(value) => {
              // The server already saved the model: it is not an unsaved edit.
              updateSetting("modelName", value)
              // A model of a custom provider: the id of the provider is part
              // of the name ("custom:<providerId>:<model>").
              const customModel = value.startsWith("custom:") ? value.slice("custom:".length) : undefined
              if (customModel) {
                const [providerId] = customModel.split(":")
                if (providerId) updateSetting("activeCustomProviderId", providerId)
              }
              setSavedSnapshot((prev) => {
                if (!prev) return prev
                try {
                  const parsed = JSON.parse(prev) as Settings
                  if (parsed.modelName === value) return prev
                  parsed.modelName = value
                  return JSON.stringify(parsed)
                } catch {
                  return prev
                }
              })
            }}
          />

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Settings2 className="h-4 w-4 text-primary" />
                </div>
                {t('settings.generationParams')}
              </CardTitle>
              <CardDescription>
                {t('settings.generationParamsDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>{t('settings.useModelDefaults')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.useModelDefaultsDescription')}
                  </p>
                </div>
                <Switch
                  checked={modelDefaultsOn}
                  onCheckedChange={(checked) => updateSetting("useModelDefaults", checked)}
                />
              </div>

              {modelDefaultsOn && (
                <p className="text-xs rounded-md border border-primary/30 bg-primary/5 text-primary px-3 py-2 flex items-center gap-2">
                  <CircleCheck className="h-3.5 w-3.5 shrink-0" />
                  {t('settings.modelDefaultsActiveDescription')}
                </p>
              )}

              <div className={modelDefaultsOn ? "space-y-4 opacity-50 pointer-events-none select-none" : "space-y-4"}>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="setting-temperature">{t('settings.temperatureLabel')}</Label>
                      <Input
                        id="setting-temperature"
                        type="number"
                        inputMode="decimal"
                        value={settings.temperature}
                        max={2}
                        min={0}
                        step={0.1}
                        onChange={(event) => {
                          const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                          if (!Number.isNaN(parsed)) updateSetting("temperature", Math.min(2, parsed))
                        }}
                        onBlur={() => {
                          const current = settings.temperature
                          if (typeof current === "number" && current < 0) updateSetting("temperature", 0)
                        }}
                        className="h-8 w-24 text-end tabular-nums"
                      />
                    </div>
                    <Slider
                      value={[settings.temperature]}
                      onValueChange={([value]) => updateSetting("temperature", value)}
                      max={2}
                      min={0}
                      step={0.1}
                      className="w-full"
                      />
                    <p className="text-xs text-muted-foreground">
                      {t('settings.temperatureDescription')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="setting-topP">{t('settings.topPLabel')}</Label>
                      <Input
                        id="setting-topP"
                        type="number"
                        inputMode="decimal"
                        value={settings.topP}
                        max={1}
                        min={0}
                        step={0.05}
                        onChange={(event) => {
                          const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                          if (!Number.isNaN(parsed)) updateSetting("topP", Math.min(1, parsed))
                        }}
                        onBlur={() => {
                          const current = settings.topP
                          if (typeof current === "number" && current < 0) updateSetting("topP", 0)
                        }}
                        className="h-8 w-24 text-end tabular-nums"
                      />
                    </div>
                    <Slider
                      value={[settings.topP]}
                      onValueChange={([value]) => updateSetting("topP", value)}
                      max={1}
                      min={0}
                      step={0.05}
                      className="w-full"
                      />
                    <p className="text-xs text-muted-foreground">
                      {t('settings.topPDescription')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="setting-topK">{t('settings.topKLabel')}</Label>
                      <Input
                        id="setting-topK"
                        type="number"
                        inputMode="decimal"
                        value={settings.topK}
                        max={100}
                        min={1}
                        step={1}
                        onChange={(event) => {
                          const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                          if (!Number.isNaN(parsed)) updateSetting("topK", Math.min(100, parsed))
                        }}
                        onBlur={() => {
                          const current = settings.topK
                          if (typeof current === "number" && current < 1) updateSetting("topK", 1)
                        }}
                        className="h-8 w-24 text-end tabular-nums"
                      />
                    </div>
                    <Slider
                      value={[settings.topK]}
                      onValueChange={([value]) => updateSetting("topK", value)}
                      max={100}
                      min={1}
                      step={1}
                      className="w-full"
                      />
                    <p className="text-xs text-muted-foreground">
                      {t('settings.topKDescription')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="setting-minP">{t('settings.minPLabel')}</Label>
                      <Input
                        id="setting-minP"
                        type="number"
                        inputMode="decimal"
                        value={settings.minP}
                        max={1}
                        min={0}
                        step={0.01}
                        onChange={(event) => {
                          const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                          if (!Number.isNaN(parsed)) updateSetting("minP", Math.min(1, parsed))
                        }}
                        onBlur={() => {
                          const current = settings.minP
                          if (typeof current === "number" && current < 0) updateSetting("minP", 0)
                        }}
                        className="h-8 w-24 text-end tabular-nums"
                      />
                    </div>
                    <Slider
                      value={[settings.minP]}
                      onValueChange={([value]) => updateSetting("minP", value)}
                      max={1}
                      min={0}
                      step={0.01}
                      className="w-full"
                      />
                    <p className="text-xs text-muted-foreground">
                      {t('settings.minPDescription')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="setting-repeatPenalty">{t('settings.repeatPenaltyLabel')}</Label>
                      <Input
                        id="setting-repeatPenalty"
                        type="number"
                        inputMode="decimal"
                        value={settings.repeatPenalty}
                        max={2}
                        min={1}
                        step={0.05}
                        onChange={(event) => {
                          const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                          if (!Number.isNaN(parsed)) updateSetting("repeatPenalty", Math.min(2, parsed))
                        }}
                        onBlur={() => {
                          const current = settings.repeatPenalty
                          if (typeof current === "number" && current < 1) updateSetting("repeatPenalty", 1)
                        }}
                        className="h-8 w-24 text-end tabular-nums"
                      />
                    </div>
                    <Slider
                      value={[settings.repeatPenalty]}
                      onValueChange={([value]) => updateSetting("repeatPenalty", value)}
                      max={2}
                      min={1}
                      step={0.05}
                      className="w-full"
                      />
                    <p className="text-xs text-muted-foreground">
                      {t('settings.repeatPenaltyDescription')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="setting-responseMaxLength">{t('settings.responseMaxLengthLabel')}</Label>
                      <Input
                        id="setting-responseMaxLength"
                        type="number"
                        inputMode="decimal"
                        value={settings.responseMaxLength}
                        max={16000}
                        min={100}
                        step={100}
                        onChange={(event) => {
                          const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                          if (!Number.isNaN(parsed)) updateSetting("responseMaxLength", Math.min(16000, parsed))
                        }}
                        onBlur={() => {
                          const current = settings.responseMaxLength
                          if (typeof current === "number" && current < 100) updateSetting("responseMaxLength", 100)
                        }}
                        className="h-8 w-24 text-end tabular-nums"
                      />
                    </div>
                    <Slider
                      value={[settings.responseMaxLength]}
                      onValueChange={([value]) => updateSetting("responseMaxLength", value)}
                      max={16000}
                      min={100}
                      step={100}
                      className="w-full"
                      />
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------ Documents ------------------------------ */}
        <TabsContent value="documents" className="mt-4 space-y-4">
          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Database className="h-4 w-4 text-primary" />
                </div>
                {t('settings.documentProcessing')}
              </CardTitle>
              <CardDescription>
                {t('settings.configureDocumentProcessing')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-chunkSize">{t('settings.chunkSizeLabel')}</Label>
                    <Input
                      id="setting-chunkSize"
                      type="number"
                      inputMode="decimal"
                      value={settings.chunkSize}
                      max={8000}
                      min={100}
                      step={100}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("chunkSize", Math.min(8000, parsed))
                      }}
                      onBlur={() => {
                        const current = settings.chunkSize
                        if (typeof current === "number" && current < 100) updateSetting("chunkSize", 100)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[settings.chunkSize]}
                    onValueChange={([value]) => updateSetting("chunkSize", value)}
                    max={8000}
                    min={100}
                    step={100}
                    className="w-full"
                    />
                  <p className="text-xs text-muted-foreground">
                    {t('settings.chunkSizeDescription')}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-chunkOverlap">{t('settings.chunkOverlapLabel')}</Label>
                    <Input
                      id="setting-chunkOverlap"
                      type="number"
                      inputMode="decimal"
                      value={settings.chunkOverlap}
                      max={2000}
                      min={0}
                      step={50}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("chunkOverlap", Math.min(2000, parsed))
                      }}
                      onBlur={() => {
                        const current = settings.chunkOverlap
                        if (typeof current === "number" && current < 0) updateSetting("chunkOverlap", 0)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[settings.chunkOverlap]}
                    onValueChange={([value]) => updateSetting("chunkOverlap", value)}
                    max={2000}
                    min={0}
                    step={50}
                    className="w-full"
                    />
                  <p className="text-xs text-muted-foreground">
                    {t('settings.chunkOverlapDescription')}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <div className="space-y-0.5">
                  <Label htmlFor="setting-contextualEnrichment">{t('settings.contextualEnrichment')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.contextualEnrichmentDescription')}
                  </p>
                </div>
                <Switch
                  id="setting-contextualEnrichment"
                  checked={settings.contextualEnrichment}
                  onCheckedChange={(checked) => updateSetting("contextualEnrichment", checked)}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="storageLocation">{t('settings.storageLocation')}</Label>
                <Input
                  id="storageLocation"
                  value={settings.storageLocation}
                  onChange={(e) => updateSetting("storageLocation", e.target.value)}
                  placeholder={t('settings.storagePlaceholder')}
                />
                <p className="text-xs text-muted-foreground">
                  {t('settings.storageDescription')}
                </p>
              </div>

              <Alert className="text-xs">
                <Info className="h-4 w-4" />
                <AlertDescription>{t('settings.chunkSettingsHint')}</AlertDescription>
              </Alert>
            </CardContent>
          </Card>

          {/* The documents of the knowledge base: upload and live progress */}
          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <FileText className="h-4 w-4 text-primary" />
                </div>
                {t('settings.knowledgeBase')}
              </CardTitle>
              <CardDescription>
                {t('settings.knowledgeBaseDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <DocumentManager />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------ Retrieval ------------------------------ */}
        <TabsContent value="retrieval" className="mt-4 space-y-4">
          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Sliders className="h-4 w-4 text-primary" />
                </div>
                {t('settings.retrievalSettings')}
              </CardTitle>
              <CardDescription>
                {t('settings.configureRetrieval')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-maxRetrievalResults">{t('settings.maxRetrievalResultsLabel')}</Label>
                    <Input
                      id="setting-maxRetrievalResults"
                      type="number"
                      inputMode="decimal"
                      value={settings.maxRetrievalResults}
                      max={20}
                      min={1}
                      step={1}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("maxRetrievalResults", Math.min(20, parsed))
                      }}
                      onBlur={() => {
                        const current = settings.maxRetrievalResults
                        if (typeof current === "number" && current < 1) updateSetting("maxRetrievalResults", 1)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[settings.maxRetrievalResults]}
                    onValueChange={([value]) => updateSetting("maxRetrievalResults", value)}
                    max={20}
                    min={1}
                    step={1}
                    className="w-full"
                    />
                  <p className="text-xs text-muted-foreground">
                    {t('settings.maxRetrievalResultsDescription')}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-similarityThreshold">{t('settings.similarityThresholdLabel')}</Label>
                    <Input
                      id="setting-similarityThreshold"
                      type="number"
                      inputMode="decimal"
                      value={settings.similarityThreshold}
                      max={1}
                      min={0}
                      step={0.05}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("similarityThreshold", Math.min(1, parsed))
                      }}
                      onBlur={() => {
                        const current = settings.similarityThreshold
                        if (typeof current === "number" && current < 0) updateSetting("similarityThreshold", 0)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[settings.similarityThreshold]}
                    onValueChange={([value]) => updateSetting("similarityThreshold", value)}
                    max={1}
                    min={0}
                    step={0.05}
                    className="w-full"
                    />
                  <p className="text-xs text-muted-foreground">
                    {t('settings.similarityThresholdDescription')}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <div className="space-y-0.5">
                  <Label htmlFor="setting-bm25Stemming">{t('settings.bm25Stemming')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.bm25StemmingDescription')}
                  </p>
                </div>
                <Switch
                  id="setting-bm25Stemming"
                  checked={settings.bm25Stemming}
                  onCheckedChange={(checked) => updateSetting("bm25Stemming", checked)}
                />
              </div>
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Search className="h-4 w-4 text-primary" />
                </div>
                {t('settings.webSearch')}
              </CardTitle>
              <CardDescription>{t('settings.webSearchDescription')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="setting-webSearchProvider">{t('settings.webSearchProvider')}</Label>
                  <Select
                    value={webSearchProvider}
                    onValueChange={(value) => {
                      // The result of the previous provider says nothing about the new one.
                      setWebSearchTestResult(null)
                      updateSetting('webSearchProvider', value as Settings['webSearchProvider'])
                    }}
                  >
                    <SelectTrigger id="setting-webSearchProvider" aria-label={t('settings.webSearchProvider')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="tavily">{t('settings.webSearchProviderTavily')}</SelectItem>
                      <SelectItem value="langsearch">{t('settings.webSearchProviderLangsearch')}</SelectItem>
                      <SelectItem value="brave">{t('settings.webSearchProviderBrave')}</SelectItem>
                      <SelectItem value="searxng">{t('settings.webSearchProviderSearxng')}</SelectItem>
                      <SelectItem value="duckduckgo">{t('settings.webSearchProviderDdg')}</SelectItem>
                      <SelectItem value="bing">{t('settings.webSearchProviderBing')}</SelectItem>
                      <SelectItem value="googlenews">{t('settings.webSearchProviderGoogleNews')}</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{t('settings.webSearchProviderHint')}</p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-webSearchMaxResults">{t('settings.webSearchMaxResults')}</Label>
                    <Input
                      id="setting-webSearchMaxResults"
                      type="number"
                      inputMode="numeric"
                      value={settings.webSearchMaxResults}
                      max={10}
                      min={1}
                      step={1}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("webSearchMaxResults", Math.min(10, parsed))
                      }}
                      onBlur={() => {
                        const current = settings.webSearchMaxResults
                        if (typeof current !== "number" || current < 1) updateSetting("webSearchMaxResults", 1)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[Math.min(10, Math.max(1, settings.webSearchMaxResults || 1))]}
                    onValueChange={([value]) => updateSetting("webSearchMaxResults", value)}
                    max={10}
                    min={1}
                    step={1}
                    className="w-full"
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('settings.webSearchMaxResultsDescription')}
                  </p>
                </div>
              </div>

              {webSearchNeedsKey && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-webSearchApiKey">{t('settings.webSearchApiKey')}</Label>
                    <span className="flex items-center gap-2">
                      {webSearchKeyPage && (
                        <a
                          href={webSearchKeyPage}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                        >
                          <ExternalLink className="h-3 w-3" />
                          {t('settings.webSearchGetKey')}
                        </a>
                      )}
                      {settings.webSearchApiKeySet && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleClearWebSearchKey()}
                          className="h-7 gap-1.5 text-xs text-destructive hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {t('settings.webSearchClearKey')}
                        </Button>
                      )}
                    </span>
                  </div>
                  <Input
                    id="setting-webSearchApiKey"
                    type="password"
                    autoComplete="off"
                    dir="ltr"
                    placeholder={settings.webSearchApiKeySet
                      ? t('settings.webSearchApiKeyStored')
                      : (webSearchProvider === 'tavily'
                        ? t('settings.webSearchApiKeyPlaceholder')
                        : t('settings.webSearchApiKeyPlaceholderRequired'))}
                    value={webSearchKeyInput}
                    onChange={(event) => setWebSearchKeyInput(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    {webSearchProvider === 'langsearch'
                      ? t('settings.webSearchApiKeyHintLangsearch')
                      : t('settings.webSearchApiKeyHint')}
                  </p>
                </div>
              )}

              {webSearchProvider === 'searxng' && (
                <div className="space-y-2">
                  <Label htmlFor="setting-webSearchSearxngUrl">{t('settings.webSearchSearxngUrl')}</Label>
                  <Input
                    id="setting-webSearchSearxngUrl"
                    dir="ltr"
                    placeholder="http://127.0.0.1:8081"
                    value={settings.webSearchSearxngUrl}
                    onChange={(event) => updateSetting("webSearchSearxngUrl", event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">{t('settings.webSearchSearxngHint')}</p>
                </div>
              )}

              <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {settings.proxyEffective?.enabled ? (
                  <>
                    {t('settings.webSearchViaProxy', { url: settings.proxyEffective.url })}
                    {settings.proxyEffective.source === 'env' && ` — ${t('settings.webSearchProxyFromEnv')}`}
                  </>
                ) : (
                  t('settings.webSearchDirect')
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleTestWebSearch()}
                  disabled={webSearchTesting || webSearchKeyMissing}
                  className="gap-1.5"
                >
                  {webSearchTesting
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <Search className="h-4 w-4" />}
                  {t('settings.webSearchTest')}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {webSearchKeyMissing ? t('settings.webSearchKeyRequired') : t('settings.webSearchTestHint')}
                </span>
              </div>

              {webSearchTestResult && (
                <div
                  className={`rounded-lg border p-3 text-sm ${
                    webSearchTestResult.success
                      ? 'border-emerald-500/40 bg-emerald-500/5'
                      : 'border-destructive/40 bg-destructive/5'
                  }`}
                >
                  {webSearchTestResult.success ? (
                    <>
                      <p className="font-medium text-foreground">
                        {t('settings.webSearchTestOk', {
                          count: webSearchTestResult.results?.length ?? 0,
                          ms: webSearchTestResult.ms ?? 0,
                        })}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {webSearchTestResult.viaProxy
                          ? t('settings.webSearchViaProxy', { url: webSearchTestResult.viaProxy })
                          : t('settings.webSearchDirect')}
                        {webSearchTestResult.fallback && ` — ${t('settings.webSearchFallback')}`}
                      </p>
                      {!!webSearchTestResult.results?.length ? (
                        <ul className="mt-2 space-y-1">
                          {webSearchTestResult.results.slice(0, 5).map((result) => (
                            <li key={result.url} className="truncate text-xs">
                              <a
                                href={result.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-primary hover:underline"
                                title={result.url}
                              >
                                {result.title}
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-xs text-muted-foreground">{t('settings.webSearchTestEmpty')}</p>
                      )}
                    </>
                  ) : (
                    <p className="text-destructive">
                      {t('settings.webSearchTestFailed', { message: webSearchTestResult.message ?? '' })}
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <ListOrdered className="h-4 w-4 text-primary" />
                </div>
                {t('settings.rerank')}
              </CardTitle>
              <CardDescription>{t('settings.rerankDescription')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="setting-rerankEnabled">{t('settings.rerankEnabled')}</Label>
                <Switch
                  id="setting-rerankEnabled"
                  checked={settings.rerankEnabled}
                  onCheckedChange={(checked) => updateSetting("rerankEnabled", checked)}
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="setting-rerankUrl">{t('settings.rerankUrl')}</Label>
                  <Input
                    id="setting-rerankUrl"
                    dir="ltr"
                    placeholder="http://127.0.0.1:8081"
                    value={settings.rerankUrl}
                    onChange={(event) => updateSetting("rerankUrl", event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">{t('settings.rerankUrlHint')}</p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="setting-rerankModel">{t('settings.rerankModel')}</Label>
                  <Input
                    id="setting-rerankModel"
                    dir="ltr"
                    placeholder="bge-reranker-v2-m3"
                    value={settings.rerankModel}
                    onChange={(event) => updateSetting("rerankModel", event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">{t('settings.rerankModelHint')}</p>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-rerankCandidates">{t('settings.rerankCandidates')}</Label>
                    <Input
                      id="setting-rerankCandidates"
                      type="number"
                      inputMode="numeric"
                      value={settings.rerankCandidates}
                      max={50}
                      min={2}
                      step={1}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 2 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("rerankCandidates", Math.min(50, Math.max(2, parsed)))
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[Math.min(50, Math.max(2, settings.rerankCandidates || 20))]}
                    onValueChange={([value]) => updateSetting("rerankCandidates", value)}
                    max={50}
                    min={2}
                    step={1}
                    className="w-full"
                  />
                  <p className="text-xs text-muted-foreground">{t('settings.rerankCandidatesDescription')}</p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-rerankMinScore">{t('settings.rerankMinScore')}</Label>
                    <Input
                      id="setting-rerankMinScore"
                      type="number"
                      inputMode="decimal"
                      value={settings.rerankMinScore}
                      max={1}
                      min={0}
                      step={0.05}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("rerankMinScore", Math.min(1, Math.max(0, parsed)))
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">{t('settings.rerankMinScoreDescription')}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleTestRerank()}
                  disabled={rerankTesting}
                  className="gap-1.5"
                >
                  {rerankTesting
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <ListOrdered className="h-4 w-4" />}
                  {t('settings.rerankTest')}
                </Button>
                <span className="text-xs text-muted-foreground">{t('settings.rerankTestHint')}</span>
              </div>

              {rerankTestResult && (
                <div
                  className={`rounded-lg border p-3 text-sm ${
                    rerankTestResult.success
                      ? 'border-emerald-500/40 bg-emerald-500/5'
                      : 'border-destructive/40 bg-destructive/5'
                  }`}
                >
                  {rerankTestResult.success ? (
                    <>
                      <p className="font-medium text-foreground">
                        {t('settings.rerankTestOk', { ms: rerankTestResult.ms ?? 0 })}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {rerankTestResult.bestIndex === 0
                          ? t('settings.rerankTestRelevantFirst')
                          : t('settings.rerankTestRelevantNotFirst')}
                      </p>
                      {!!rerankTestResult.results?.length ? (
                        <ul className="mt-2 space-y-1">
                          {rerankTestResult.results.map((result) => (
                            <li key={result.index} className="truncate text-xs" dir="auto">
                              {result.score.toFixed(3)} — {result.snippet}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-destructive">
                      {t('settings.rerankTestFailed', { message: rerankTestResult.message ?? '' })}
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Zap className="h-4 w-4 text-primary" />
                </div>
                {t('settings.semanticCache')}
              </CardTitle>
              <CardDescription>
                {t('settings.semanticCacheDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="setting-semanticCacheEnabled">{t('settings.semanticCacheEnabled')}</Label>
                <Switch
                  id="setting-semanticCacheEnabled"
                  checked={settings.semanticCacheEnabled}
                  onCheckedChange={(checked) => updateSetting("semanticCacheEnabled", checked)}
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-semanticCacheThreshold">{t('settings.semanticCacheThresholdLabel')}</Label>
                    <Input
                      id="setting-semanticCacheThreshold"
                      type="number"
                      inputMode="decimal"
                      value={settings.semanticCacheThreshold}
                      max={1}
                      min={0.5}
                      step={0.01}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("semanticCacheThreshold", Math.min(1, Math.max(0.5, parsed)))
                      }}
                      onBlur={() => {
                        const current = settings.semanticCacheThreshold
                        if (typeof current === "number" && current < 0.5) updateSetting("semanticCacheThreshold", 0.5)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <Slider
                    value={[settings.semanticCacheThreshold]}
                    onValueChange={([value]) => updateSetting("semanticCacheThreshold", value)}
                    max={1}
                    min={0.5}
                    step={0.01}
                    className="w-full"
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('settings.semanticCacheThresholdDescription')}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="setting-semanticCacheTtlMinutes">{t('settings.semanticCacheTtlLabel')}</Label>
                    <Input
                      id="setting-semanticCacheTtlMinutes"
                      type="number"
                      inputMode="numeric"
                      value={settings.semanticCacheTtlMinutes}
                      max={1440}
                      min={1}
                      step={5}
                      onChange={(event) => {
                        const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                        if (!Number.isNaN(parsed)) updateSetting("semanticCacheTtlMinutes", Math.min(1440, Math.max(1, Math.round(parsed))))
                      }}
                      onBlur={() => {
                        const current = settings.semanticCacheTtlMinutes
                        if (typeof current === "number" && current < 1) updateSetting("semanticCacheTtlMinutes", 1)
                      }}
                      className="h-8 w-24 text-end tabular-nums"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.semanticCacheTtlDescription')}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                </div>
                {t('settings.answerVerification')}
              </CardTitle>
              <CardDescription>
                {t('settings.answerVerificationDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="setting-answerVerification">{t('settings.answerVerificationEnabled')}</Label>
                <Switch
                  id="setting-answerVerification"
                  checked={settings.answerVerification}
                  onCheckedChange={(checked) => updateSetting("answerVerification", checked)}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="setting-answerVerificationMinConfidence">
                    {t('settings.answerVerificationMinConfidenceLabel')}
                  </Label>
                  <Input
                    id="setting-answerVerificationMinConfidence"
                    type="number"
                    inputMode="numeric"
                    value={settings.answerVerificationMinConfidence}
                    max={100}
                    min={0}
                    step={5}
                    onChange={(event) => {
                      const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                      if (!Number.isNaN(parsed)) {
                        updateSetting("answerVerificationMinConfidence", Math.min(100, Math.max(0, Math.round(parsed))))
                      }
                    }}
                    onBlur={() => {
                      const current = settings.answerVerificationMinConfidence
                      if (typeof current === "number" && current < 0) updateSetting("answerVerificationMinConfidence", 0)
                    }}
                    className="h-8 w-24 text-end tabular-nums"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('settings.answerVerificationMinConfidenceDescription')}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Split className="h-4 w-4 text-primary" />
                </div>
                {t('settings.queryDecomposition')}
              </CardTitle>
              <CardDescription>
                {t('settings.queryDecompositionDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="setting-queryDecomposition">{t('settings.queryDecompositionEnabled')}</Label>
                <Switch
                  id="setting-queryDecomposition"
                  checked={settings.queryDecomposition}
                  onCheckedChange={(checked) => updateSetting("queryDecomposition", checked)}
                />
              </div>
            </CardContent>
          </Card>

          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Files className="h-4 w-4 text-primary" />
                </div>
                {t('settings.contextExpansion')}
              </CardTitle>
              <CardDescription>
                {t('settings.contextExpansionDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="setting-contextExpansion">{t('settings.contextExpansionEnabled')}</Label>
                <Switch
                  id="setting-contextExpansion"
                  checked={settings.contextExpansion}
                  onCheckedChange={(checked) => updateSetting("contextExpansion", checked)}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="setting-contextExpansionWindow">{t('settings.contextExpansionWindowLabel')}</Label>
                  <Input
                    id="setting-contextExpansionWindow"
                    type="number"
                    inputMode="numeric"
                    value={settings.contextExpansionWindow}
                    max={3}
                    min={0}
                    step={1}
                    onChange={(event) => {
                      const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                      if (!Number.isNaN(parsed)) {
                        updateSetting("contextExpansionWindow", Math.min(3, Math.max(0, Math.round(parsed))))
                      }
                    }}
                    onBlur={() => {
                      const current = settings.contextExpansionWindow
                      if (typeof current === "number" && current < 0) updateSetting("contextExpansionWindow", 0)
                    }}
                    className="h-8 w-24 text-end tabular-nums"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('settings.contextExpansionWindowDescription')}
                </p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------- System ------------------------------- */}
        <TabsContent value="system" className="mt-4 space-y-4">
          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Shield className="h-4 w-4 text-primary" />
                </div>
                {t('settings.systemSettings')}
              </CardTitle>
              <CardDescription>
                {t('settings.performancePrivacy')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>{t('settings.enableStreaming')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.enableStreamingDescription')}
                  </p>
                </div>
                <Switch
                  checked={settings.enableStreaming}
                  onCheckedChange={(checked) => updateSetting("enableStreaming", checked)}
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label>{t('settings.enableCaching')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('settings.enableCachingDescription')}
                  </p>
                </div>
                <Switch
                  checked={settings.enableCaching}
                  onCheckedChange={(checked) => updateSetting("enableCaching", checked)}
                />
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="systemPromptRag">{t('settings.systemPromptRag')}</Label>
                <Textarea
                  id="systemPromptRag"
                  rows={6}
                  value={settings.systemPromptRag}
                  onChange={(e) => updateSetting("systemPromptRag", e.target.value)}
                  placeholder={t('settings.systemPromptRagPlaceholder')}
                />
                <p className="text-xs text-muted-foreground">{t('settings.systemPromptRagDescription')}</p>
              </div>

              <Separator />

              <div className="space-y-2">
                <Label htmlFor="systemPromptNonRag">{t('settings.systemPromptNonRag')}</Label>
                <Textarea
                  id="systemPromptNonRag"
                  rows={6}
                  value={settings.systemPromptNonRag}
                  onChange={(e) => updateSetting("systemPromptNonRag", e.target.value)}
                  placeholder={t('settings.systemPromptNonRagPlaceholder')}
                />
                <p className="text-xs text-muted-foreground">{t('settings.systemPromptNonRagDescription')}</p>
              </div>

              <Separator />

              <div className="flex gap-4">
                <Button variant="outline" className="flex-1" onClick={handleExportSettings}>
                  <Download className="h-4 w-4 ms-2" />
                  {t('settings.exportSettings')}
                </Button>
                <Button variant="outline" className="flex-1" onClick={() => importInputRef.current?.click()}>
                  <Upload className="h-4 w-4 ms-2" />
                  {t('settings.importSettings')}
                </Button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleImportFile}
                  className="hidden"
                />
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {dirty && (
        <div className="sticky bottom-0 z-10 -mx-4 -mb-4 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:-mb-6 sm:px-6 lg:-mx-8 lg:-mb-8 lg:px-8">
          <p className="text-sm text-muted-foreground">
            {t('settings.unsavedCount', { count: changedKeys.length })}
            {changedKeys.length > 0 && (
              <span className="ms-2 hidden text-muted-foreground sm:inline">
                ({changedKeys.slice(0, 4).map((key) => fieldLabel(key)).join(i18n.language.startsWith('fa') ? '، ' : ', ')}
                {changedKeys.length > 4 ? ' …' : ''})
              </span>
            )}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={revertChanges} disabled={saving}>
              {t('settings.revertChanges')}
            </Button>
            <Button onClick={handleSaveSettings} disabled={saving}>
              {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Save className="me-2 h-4 w-4" />}
              {saving ? t('settings.saving') : t('settings.saveSettings')}
            </Button>
          </div>
        </div>
      )}

      <AddModelDialog
        open={addModelOpen}
        onOpenChange={setAddModelOpen}
        onAdded={handleModelAdded}
      />

      <ConfirmDialog
        open={!!removingModel}
        onOpenChange={(open) => { if (!open) setRemovingModel(null) }}
        title={t('settings.removeModelTitle')}
        description={removingModel ? t('settings.removeModelDescription', { name: removingModel.displayName }) : undefined}
        confirmLabel={t('settings.removeModel')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void handleRemoveModel()}
      />
    </div>
  )
}
