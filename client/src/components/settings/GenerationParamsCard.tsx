import { Settings2, CircleCheck } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface GenerationParamsCardProps {
  settings: Settings
  updateSetting: UpdateSetting
}

/** The Models tab: sampling parameters of the generation. */
export function GenerationParamsCard({ settings, updateSetting }: GenerationParamsCardProps) {
  const { t } = useTranslation()
  const modelDefaultsOn = !!settings.useModelDefaults

  return (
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
  )
}
