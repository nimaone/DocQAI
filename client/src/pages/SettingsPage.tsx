import { useEffect, useMemo, useRef, useState } from "react"
import { Save, Brain, Globe, FileText, Search, Shield, Loader2, RefreshCw } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { AddModelDialog } from "@/components/settings/AddModelDialog"
import { AiModelsSection } from "@/components/settings/AiModelsSection"
import { GeneralSettingsCards } from "@/components/settings/GeneralSettingsCards"
import { GenerationParamsCard } from "@/components/settings/GenerationParamsCard"
import { DocumentProcessingCard } from "@/components/settings/DocumentProcessingCard"
import { RetrievalSettingsCard } from "@/components/settings/RetrievalSettingsCard"
import { WebSearchCard } from "@/components/settings/WebSearchCard"
import { RerankCard } from "@/components/settings/RerankCard"
import { SemanticCacheCard } from "@/components/settings/SemanticCacheCard"
import { AnswerVerificationCard, QueryDecompositionCard, ContextExpansionCard, AgenticRagCard } from "@/components/settings/PipelineQualityCards"
import { SystemSettingsCard } from "@/components/settings/SystemSettingsCard"
import type { Settings } from "@/components/settings/settingsTypes"
import { DocumentManager } from "@/components/documents/DocumentManager"
import { getSettings, updateSettings, updateSetting as updateSettingOnServer, getAvailableModels, getModelStatus, removeModelFromLibrary, clearWebSearchApiKey, type ModelEntry, type SettingsPayload, type ModelStatus } from "@/api/settings"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router-dom"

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
  agenticRag: 'settings.agenticRag',
  agenticMaxSteps: 'settings.agenticMaxStepsLabel',
  storageLocation: 'settings.storageLocation',
  systemPrompt: 'settings.systemPrompt',
  systemPromptRag: 'settings.systemPromptRag',
  systemPromptNonRag: 'settings.systemPromptNonRag',
}

const SETTINGS_TABS = ['general', 'models', 'documents', 'retrieval', 'system']

export function SettingsPage() {
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  // The tab lives in the URL (?tab=models): deep links work, navigating to the
  // page with a new tab value switches to it, and a refresh keeps the tab.
  const requestedTab = searchParams.get('tab') || ''
  const activeTab = SETTINGS_TABS.includes(requestedTab) ? requestedTab : 'general'
  const changeTab = (value: string) =>
    setSearchParams(value === 'general' ? {} : { tab: value }, { replace: true })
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
  // empty and only a typed value is sent. It lives here (not in the card)
  // because the save button and the dirty flag read it too.
  const [webSearchKeyInput, setWebSearchKeyInput] = useState("")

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
      const res = await updateSettingOnServer(key, value) as { settings?: { proxyEffective?: Settings["proxyEffective"] } } | undefined
      // The server computes a few fields (the effective proxy) that the form
      // must show as they really are — adopted alone, so unsaved edits in the
      // other fields survive.
      const proxyEffective = res?.settings?.proxyEffective
      if (proxyEffective) setSettings((prev) => (prev ? { ...prev, proxyEffective } : prev))
      setSavedSnapshot((prev) => {
        if (!prev) return prev
        try {
          const parsed = JSON.parse(prev) as Settings
          parsed[key as keyof Settings] = value as never
          if (proxyEffective) parsed.proxyEffective = proxyEffective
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

  /** Forget the stored key (it is never sent back to the browser). */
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

      <Tabs value={activeTab} onValueChange={changeTab} className="w-full">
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
          <GeneralSettingsCards />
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
              // The engine moves with the model (the server stores it the same
              // way): "custom:..." -> custom, "llamacpp:..." -> llamacpp, a
              // file path -> local.
              const engine = value.startsWith("custom:")
                ? "custom"
                : value.startsWith("llamacpp:")
                  ? "llamacpp"
                  : "local"
              updateSetting("llmProvider", engine)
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
                  parsed.modelName = value
                  parsed.llmProvider = engine
                  return JSON.stringify(parsed)
                } catch {
                  return prev
                }
              })
            }}
          />

          <GenerationParamsCard settings={settings} updateSetting={updateSetting} />
        </TabsContent>

        {/* ------------------------------ Documents ------------------------------ */}
        <TabsContent value="documents" className="mt-4 space-y-4">
          <DocumentProcessingCard settings={settings} updateSetting={updateSetting} />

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
          <RetrievalSettingsCard settings={settings} updateSetting={updateSetting} />

          <WebSearchCard
            settings={settings}
            updateSetting={updateSetting}
            keyInput={webSearchKeyInput}
            onKeyInput={setWebSearchKeyInput}
            onClearKey={handleClearWebSearchKey}
          />

          <RerankCard settings={settings} updateSetting={updateSetting} />

          <SemanticCacheCard settings={settings} updateSetting={updateSetting} />

          <AnswerVerificationCard settings={settings} updateSetting={updateSetting} />

          <QueryDecompositionCard settings={settings} updateSetting={updateSetting} />

          <ContextExpansionCard settings={settings} updateSetting={updateSetting} />

          <AgenticRagCard settings={settings} updateSetting={updateSetting} />
        </TabsContent>

        {/* ------------------------------- System ------------------------------- */}
        <TabsContent value="system" className="mt-4 space-y-4">
          <SystemSettingsCard
            settings={settings}
            updateSetting={updateSetting}
            onExport={handleExportSettings}
            onImportFile={handleImportFile}
            importInputRef={importInputRef}
          />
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
