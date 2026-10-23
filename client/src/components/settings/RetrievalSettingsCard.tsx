import { Sliders } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface RetrievalSettingsCardProps {
  settings: Settings
  updateSetting: UpdateSetting
}

/** The Retrieval tab: how many sources, how similar, and Persian stemming. */
export function RetrievalSettingsCard({ settings, updateSetting }: RetrievalSettingsCardProps) {
  const { t } = useTranslation()

  return (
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
  )
}
