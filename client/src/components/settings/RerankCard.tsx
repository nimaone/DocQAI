import { useState } from "react"
import { ListOrdered, Loader2 } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { testRerank, type RerankTestResult } from "@/api/settings"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface RerankCardProps {
  settings: Settings
  updateSetting: UpdateSetting
}

/** The Retrieval tab: the cross-encoder reranker endpoint and its test. */
export function RerankCard({ settings, updateSetting }: RerankCardProps) {
  const { t } = useTranslation()
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<RerankTestResult | null>(null)

  /** One canned query against two documents, so the endpoint can be proven. */
  const handleTestRerank = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const result = await testRerank({
        url: settings.rerankUrl,
        model: settings.rerankModel,
      })
      setTestResult(result)
    } finally {
      setTesting(false)
    }
  }

  return (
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
            disabled={testing}
            className="gap-1.5"
          >
            {testing
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <ListOrdered className="h-4 w-4" />}
            {t('settings.rerankTest')}
          </Button>
          <span className="text-xs text-muted-foreground">{t('settings.rerankTestHint')}</span>
        </div>

        {testResult && (
          <div
            className={`rounded-lg border p-3 text-sm ${
              testResult.success
                ? 'border-emerald-500/40 bg-emerald-500/5'
                : 'border-destructive/40 bg-destructive/5'
            }`}
          >
            {testResult.success ? (
              <>
                <p className="font-medium text-foreground">
                  {t('settings.rerankTestOk', { ms: testResult.ms ?? 0 })}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {testResult.bestIndex === 0
                    ? t('settings.rerankTestRelevantFirst')
                    : t('settings.rerankTestRelevantNotFirst')}
                </p>
                {!!testResult.results?.length ? (
                  <ul className="mt-2 space-y-1">
                    {testResult.results.map((result) => (
                      <li key={result.index} className="truncate text-xs" dir="auto">
                        {result.score.toFixed(3)} — {result.snippet}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p className="text-destructive">
                {t('settings.rerankTestFailed', { message: testResult.message ?? '' })}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
