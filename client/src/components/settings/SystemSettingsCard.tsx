import type { RefObject } from "react"
import { Shield, Download, Upload } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface SystemSettingsCardProps {
  settings: Settings
  updateSetting: UpdateSetting
  onExport: () => void
  onImportFile: (event: React.ChangeEvent<HTMLInputElement>) => void
  importInputRef: RefObject<HTMLInputElement>
}

/** The System tab: streaming/caching, the system prompts, export/import. */
export function SystemSettingsCard({ settings, updateSetting, onExport, onImportFile, importInputRef }: SystemSettingsCardProps) {
  const { t } = useTranslation()

  return (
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
          <Button variant="outline" className="flex-1" onClick={onExport}>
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
            onChange={onImportFile}
            className="hidden"
          />
        </div>
      </CardContent>
    </Card>
  )
}
