import { Database, Info } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface DocumentProcessingCardProps {
  settings: Settings
  updateSetting: UpdateSetting
}

/** The Documents tab: chunking, contextual enrichment and the storage folder. */
export function DocumentProcessingCard({ settings, updateSetting }: DocumentProcessingCardProps) {
  const { t } = useTranslation()
  // The overlap must stay below the chunk size (the server rejects the pair on
  // save; the form keeps itself inside that bound).
  const maxOverlap = Math.min(2000, Math.max(0, settings.chunkSize - 1))

  return (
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
                  if (!Number.isNaN(parsed)) updateSetting("chunkOverlap", Math.min(maxOverlap, parsed))
                }}
                onBlur={() => {
                  const current = settings.chunkOverlap
                  if (typeof current === "number" && current < 0) updateSetting("chunkOverlap", 0)
                }}
                className="h-8 w-24 text-end tabular-nums"
              />
            </div>
            <Slider
              value={[Math.min(maxOverlap, Math.max(0, settings.chunkOverlap))]}
              onValueChange={([value]) => updateSetting("chunkOverlap", value)}
              max={maxOverlap}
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
  )
}
