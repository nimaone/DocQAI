import { useState, useEffect, useRef } from "react"
import { Save, Brain, Database, Sliders, Shield, Download, Upload } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Separator } from "@/components/ui/separator"
import { Badge } from "@/components/ui/badge"
import { getSettings, updateSettings, getAvailableModels, type SettingsPayload } from "@/api/settings"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"

interface Settings {
  modelName: string
  llmProvider: "auto" | "ollama" | "openai" | "anthropic"
  embeddingModel: string
  chunkSize: number
  chunkOverlap: number
  maxRetrievalResults: number
  similarityThreshold: number
  responseMaxLength: number
  temperature: number
  enableStreaming: boolean
  enableCaching: boolean
  storageLocation: string
}

interface Model {
  name: string
  size: string
  status: "available" | "downloading" | "not_downloaded"
  description: string
}

export function SettingsPage() {
  const { toast } = useToast()
  const { t } = useTranslation()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [availableModels, setAvailableModels] = useState<Model[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const importInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadSettings()
    loadAvailableModels()
  }, [])

  const loadSettings = async () => {
    try {
      console.log("Loading settings...")
      const response = await getSettings()
      setSettings(response.settings)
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
      console.log("Loading available models...")
      const response = await getAvailableModels()
      setAvailableModels(response.models)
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

  const handleSaveSettings = async () => {
    if (!settings) return

    setSaving(true)
    try {
      console.log("Saving settings...")
      await updateSettings(settings)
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
    // Reset so the same file can be picked again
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
      case "available": return "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300"
      case "downloading": return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300"
      case "not_downloaded": return "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-300"
      default: return "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-300"
    }
  }

  if (loading || !settings) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 bg-gray-200 rounded w-1/3"></div>
        <div className="grid gap-6">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-48 bg-gray-200 rounded-lg"></div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
            {t('settings.title')}
          </h1>
          <p className="text-muted-foreground">
            {t('settings.configureSystem')}
          </p>
        </div>
        <Button
          onClick={handleSaveSettings}
          disabled={saving}
          className="bg-gradient-to-r from-blue-500 to-purple-600 hover:from-blue-600 hover:to-purple-700"
        >
          <Save className="h-4 w-4 mr-2" />
          {saving ? t('settings.saving') : t('settings.saveSettings')}
        </Button>
      </div>

      <div className="grid gap-6">
        {/* AI Models */}
        <Card className="bg-white/70 dark:bg-gray-900/70 backdrop-blur-sm border-gray-200/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Brain className="h-5 w-5 text-blue-600" />
              {t('settings.ollamaModels')}
            </CardTitle>
            <CardDescription>
              {t('settings.configureOllamaModels')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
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
                    {availableModels
                      .filter(model => 
                        !model.name.includes("embedding") && 
                        !model.name.includes("sentence-transformers") &&
                        !model.name.includes("nomic-embed") &&
                        !model.name.includes("bge-") &&
                        !model.name.includes("dengcao")
                      )
                      .map((model) => (
                        <SelectItem key={model.name} value={model.name}>
                          <div className="flex items-center justify-between w-full">
                            <span>{model.name}</span>
                            <Badge className={getModelStatusColor(model.status)}>
                              {model.status}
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
                    {availableModels
                      .filter(model => 
                        model.name.includes("embedding") || 
                        model.name.includes("sentence-transformers") ||
                        model.name.includes("nomic-embed") ||
                        model.name.includes("bge-") ||
                        model.name.includes("dengcao")
                      )
                      .map((model) => (
                        <SelectItem key={model.name} value={model.name}>
                          <div className="flex items-center justify-between w-full">
                            <span>{model.name}</span>
                            <Badge className={getModelStatusColor(model.status)}>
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
                    <SelectItem value="auto">auto</SelectItem>
                    <SelectItem value="ollama">ollama</SelectItem>
                    <SelectItem value="openai">openai</SelectItem>
                    <SelectItem value="anthropic">anthropic</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t('settings.llmProviderDescription')}
                </p>
              </div>
            </div>

            <div className="space-y-4">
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
          </CardContent>
        </Card>

        {/* Document Processing */}
        <Card className="bg-white/70 dark:bg-gray-900/70 backdrop-blur-sm border-gray-200/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Database className="h-5 w-5 text-purple-600" />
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

        {/* Retrieval Settings */}
        <Card className="bg-white/70 dark:bg-gray-900/70 backdrop-blur-sm border-gray-200/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sliders className="h-5 w-5 text-green-600" />
              {t('settings.retrievalSettings')}
            </CardTitle>
            <CardDescription>
              {t('settings.configureRetrieval')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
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

        {/* System Settings */}
        <Card className="bg-white/70 dark:bg-gray-900/70 backdrop-blur-sm border-gray-200/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-orange-600" />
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

            <div className="flex gap-4">
              <Button variant="outline" className="flex-1" onClick={handleExportSettings}>
                <Download className="h-4 w-4 mr-2" />
                {t('settings.exportSettings')}
              </Button>
              <Button variant="outline" className="flex-1" onClick={() => importInputRef.current?.click()}>
                <Upload className="h-4 w-4 mr-2" />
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
      </div>
    </div>
  )
}