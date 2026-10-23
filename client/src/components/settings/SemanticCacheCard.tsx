import { Zap } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface SemanticCacheCardProps {
  settings: Settings
  updateSetting: UpdateSetting
}

/** The Retrieval tab: the semantic cache of answered questions. */
export function SemanticCacheCard({ settings, updateSetting }: SemanticCacheCardProps) {
  const { t } = useTranslation()

  return (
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
  )
}
