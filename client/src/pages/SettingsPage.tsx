import { useState, useEffect, useRef } from "react"
import { Save, Brain, Database, Sliders, Shield, Download, Upload, Globe, Palette, FileText, Search, Settings2, CircleCheck, Sparkles, Power, Loader2, RefreshCw } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Separator } from "@/components/ui/separator"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useTheme } from "@/components/ui/theme-provider"
import { getSettings, updateSettings, getAvailableModels, getModelStatus, unloadModel, type SettingsPayload, type ModelStatus } from "@/api/settings"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"

interface Settings {
  modelName: string
  llmProvider: "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic"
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
  storageLocation: string
  systemPrompt: string
}

interface Model {
  name: string
  size: string
  status: "available" | "downloading" | "not_downloaded"
  description: string
}

const LANGUAGE_OPTIONS = [
  { code: "en", label: "English" },
  { code: "fa", label: "فارسی" },
]

export function SettingsPage() {
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const { theme, setTheme } = useTheme()
  const [activeTab, setActiveTab] = useState("general")
  const [settings, setSettings] = useState<Settings | null>(null)
  const [availableModels, setAvailableModels] = useState<Model[]>([])
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [unloading, setUnloading] = useState(false)
  const importInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadSettings()
    loadAvailableModels()
  }, [])

  const loadSettings = async () => {
    try {
      const response = await getSettings()
      setSettings({ ...response.settings, systemPrompt: response.settings.systemPrompt ?? "" })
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

  const retryLoad = () => {
    setLoading(true)
    loadSettings()
    loadAvailableModels()
  }

  const handleSaveSettings = async () => {
    if (!settings) return

    setSaving(true)
    try {
      const payload: SettingsPayload = { ...settings }
      await updateSettings(payload)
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

  const unloadLoadedModel = async () => {
    setUnloading(true)
    try {
      const res = await unloadModel("chat")
      const status = await getModelStatus().catch(() => null)
      setModelStatus(status)
      if (res.busy) {
        toast({
          title: t('settings.modelUnloadQueued'),
          description: t('settings.modelUnloadQueuedDescription'),
        })
      } else {
        toast({
          title: t('common.success'),
          description: t('settings.modelUnloaded'),
        })
      }
    } catch (error) {
      console.error("Error unloading model:", error)
      toast({
        title: t('common.error'),
        description: t('settings.unloadModelFailed'),
        variant: "destructive",
      })
    } finally {
      setUnloading(false)
    }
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
    if (!settings) return
    setSettings({ ...settings, [key]: value })
  }

  const getModelStatusColor = (status: string) => {
    switch (status) {
      case "available": return "bg-emerald-500"
      case "downloading": return "bg-amber-500"
      default: return "bg-muted"
    }
  }

  const isChatModel = (name: string) =>
    !name.includes("embedding") &&
    !name.includes("sentence-transformers") &&
    !name.includes("nomic-embed") &&
    !name.includes("bge-") &&
    !name.includes("dengcao")

  const chatModels = availableModels.filter(m => isChatModel(m.name))
  const embedModels = availableModels.filter(m => !isChatModel(m.name))
  const modelDefaultsOn = !!settings?.useModelDefaults
  const loadedModelName = modelStatus?.loaded
    ? (modelStatus?.info?.name || (modelStatus?.modelPath ? modelStatus.modelPath.split(/[\\/]/).pop() : null))
    : null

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
          disabled={saving}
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
          <Card className="bg-card border border-border rounded-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                  <Brain className="h-4 w-4 text-primary" />
                </div>
                {t('settings.tabModels')}
              </CardTitle>
              <CardDescription>
                {t('settings.llmProviderDescription')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {modelStatus?.loaded && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <span className="flex h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500" aria-hidden />
                  <span className="text-sm font-medium font-english" dir="ltr">{loadedModelName}</span>
                  {modelStatus?.supportsThinking === false ? (
                    <Badge variant="outline" className="text-muted-foreground">{t('settings.modelNoThinking')}</Badge>
                  ) : (
                    <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40">{t('settings.modelThinking')}</Badge>
                  )}
                  {!!modelStatus?.info?.contextLength && (
                    <Badge variant="outline" className="font-english" dir="ltr">
                      ctx {Math.round(Number(modelStatus.info.contextLength) / 1024 * 100) / 100}k
                    </Badge>
                  )}
                  {modelDefaultsOn && (
                    <Badge className="bg-primary/10 text-primary border-primary/40">
                      <Sparkles className="h-3 w-3 ms-1" />
                      {t('settings.modelDefaultsActive')}
                    </Badge>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    className="ms-auto shrink-0 h-7 text-xs border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                    disabled={unloading}
                    onClick={unloadLoadedModel}
                  >
                    {unloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5 ms-1" />}
                    {t('settings.unloadModel')}
                  </Button>
                </div>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="modelName">{t('settings.languageModel')}</Label>
                  <Select
                    value={settings.modelName}
                    onValueChange={(value) => updateSetting("modelName", value)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={t('settings.selectLanguageModel')} />
                    </SelectTrigger>
                    <SelectContent>
                      {chatModels.map((model) => (
                        <SelectItem key={model.name} value={model.name}>
                          <div className="flex items-center justify-between w-full gap-2">
                            <span className="font-english" dir="ltr">{model.name}</span>
                            <Badge className={`${modelStatus?.modelPath === model.name ? "bg-emerald-500" : getModelStatusColor(model.status)} text-white`}>
                              {modelStatus?.modelPath === model.name ? t('chat.modelLoaded') : model.status}
                            </Badge>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="embeddingModel">{t('settings.embeddingModel')}</Label>
                  <Select
                    value={settings.embeddingModel}
                    onValueChange={(value) => updateSetting("embeddingModel", value)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={t('settings.selectEmbeddingModel')} />
                    </SelectTrigger>
                    <SelectContent>
                      {embedModels.map((model) => (
                        <SelectItem key={model.name} value={model.name}>
                          <div className="flex items-center justify-between w-full gap-2">
                            <span className="font-english" dir="ltr">{model.name}</span>
                            <Badge className={`${getModelStatusColor(model.status)} text-white`}>
                              {model.status}
                            </Badge>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="llmProvider">{t('settings.llmProvider')}</Label>
                  <Select
                    value={settings.llmProvider || "auto"}
                    onValueChange={(value) => updateSetting("llmProvider", value as Settings["llmProvider"])}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={t('settings.selectLlmProvider')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="local">local (in-process)</SelectItem>
                      <SelectItem value="llamacpp">llamacpp (external server)</SelectItem>
                      <SelectItem value="auto">auto</SelectItem>
                      <SelectItem value="ollama">ollama</SelectItem>
                      <SelectItem value="openai">openai</SelectItem>
                      <SelectItem value="anthropic">anthropic</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </CardContent>
          </Card>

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
                    <Label>{t('settings.temperatureLabel')} {settings.temperature}</Label>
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
                    <Label>{t('settings.topPLabel')} {settings.topP}</Label>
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
                    <Label>{t('settings.topKLabel')} {settings.topK}</Label>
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
                    <Label>{t('settings.minPLabel')} {settings.minP}</Label>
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
                    <Label>{t('settings.repeatPenaltyLabel')} {settings.repeatPenalty}</Label>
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
                    <Label>{t('settings.responseMaxLengthLabel')} {settings.responseMaxLength}</Label>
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
                  <Label>{t('settings.chunkSizeLabel')} {settings.chunkSize}</Label>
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
                  <Label>{t('settings.chunkOverlapLabel')} {settings.chunkOverlap}</Label>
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
                  <Label>{t('settings.maxRetrievalResultsLabel')} {settings.maxRetrievalResults}</Label>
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
                  <Label>{t('settings.similarityThresholdLabel')} {settings.similarityThreshold}</Label>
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
                <Label htmlFor="systemPrompt">{t('settings.systemPrompt')}</Label>
                <Textarea
                  id="systemPrompt"
                  rows={6}
                  value={settings.systemPrompt}
                  onChange={(e) => updateSetting("systemPrompt", e.target.value)}
                  placeholder={t('settings.systemPromptPlaceholder')}
                />
                <p className="text-xs text-muted-foreground">{t('settings.systemPromptDescription')}</p>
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
    </div>
  )
}
