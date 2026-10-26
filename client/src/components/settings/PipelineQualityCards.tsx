import { ShieldCheck, Split, Files, Workflow } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface PipelineCardProps {
  settings: Settings
  updateSetting: UpdateSetting
}

/** The Retrieval tab: the groundedness check of the answer. */
export function AnswerVerificationCard({ settings, updateSetting }: PipelineCardProps) {
  const { t } = useTranslation()

  return (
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
  )
}

/** The Retrieval tab: query decomposition into sub-questions. */
export function QueryDecompositionCard({ settings, updateSetting }: PipelineCardProps) {
  const { t } = useTranslation()

  return (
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
  )
}

/** The Retrieval tab: neighbouring chunks join the context of every source. */
export function ContextExpansionCard({ settings, updateSetting }: PipelineCardProps) {
  const { t } = useTranslation()

  return (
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
  )
}

/** The Retrieval tab: the model collects the sources itself in a capped loop. */
export function AgenticRagCard({ settings, updateSetting }: PipelineCardProps) {
  const { t } = useTranslation()

  return (
    <Card className="bg-card border border-border rounded-lg">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
            <Workflow className="h-4 w-4 text-primary" />
          </div>
          {t('settings.agenticRag')}
        </CardTitle>
        <CardDescription>
          {t('settings.agenticRagDescription')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between">
          <Label htmlFor="setting-agenticRag">{t('settings.agenticRagEnabled')}</Label>
          <Switch
            id="setting-agenticRag"
            checked={settings.agenticRag}
            onCheckedChange={(checked) => updateSetting("agenticRag", checked)}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="setting-agenticRouting">{t('settings.agenticRoutingLabel')}</Label>
            <Select
              value={settings.agenticRouting}
              onValueChange={(value) => updateSetting("agenticRouting", value as Settings["agenticRouting"])}
            >
              <SelectTrigger id="setting-agenticRouting" className="h-8 w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="adaptive">{t('settings.agenticRoutingAdaptive')}</SelectItem>
                <SelectItem value="always">{t('settings.agenticRoutingAlways')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">
            {settings.agenticRouting === "always"
              ? t('settings.agenticRoutingAlwaysDescription')
              : t('settings.agenticRoutingAdaptiveDescription')}
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="setting-agenticWebFallback">{t('settings.agenticWebFallback')}</Label>
            <Switch
              id="setting-agenticWebFallback"
              checked={settings.agenticWebFallback}
              onCheckedChange={(checked) => updateSetting("agenticWebFallback", checked)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t('settings.agenticWebFallbackDescription')}
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="setting-agenticMaxSteps">{t('settings.agenticMaxStepsLabel')}</Label>
            <Input
              id="setting-agenticMaxSteps"
              type="number"
              inputMode="numeric"
              value={settings.agenticMaxSteps}
              max={6}
              min={1}
              step={1}
              onChange={(event) => {
                const parsed = event.target.value === "" ? 1 : Number(event.target.value)
                if (!Number.isNaN(parsed)) {
                  updateSetting("agenticMaxSteps", Math.min(6, Math.max(1, Math.round(parsed))))
                }
              }}
              onBlur={() => {
                const current = settings.agenticMaxSteps
                if (typeof current === "number" && current < 1) updateSetting("agenticMaxSteps", 1)
              }}
              className="h-8 w-24 text-end tabular-nums"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t('settings.agenticMaxStepsDescription')}
          </p>
        </div>
      </CardContent>
    </Card>
  )
}
