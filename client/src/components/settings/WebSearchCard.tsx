import { useState } from "react"
import { Search, ExternalLink, Trash2, Loader2 } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { testWebSearch, type WebSearchTestResult } from "@/api/settings"
import { useTranslation } from "react-i18next"
import type { Settings, UpdateSetting } from "./settingsTypes"

interface WebSearchCardProps {
  settings: Settings
  updateSetting: UpdateSetting
  /** The key the user has typed but not saved yet (the page tracks it for the save button). */
  keyInput: string
  onKeyInput: (value: string) => void
  /** Forgets the key stored on the server (the page updates its snapshot). */
  onClearKey: () => Promise<void> | void
}

/** The Retrieval tab: the live web search provider, key and test. */
export function WebSearchCard({ settings, updateSetting, keyInput, onKeyInput, onClearKey }: WebSearchCardProps) {
  const { t } = useTranslation()
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<WebSearchTestResult | null>(null)

  const webSearchProvider = settings.webSearchProvider ?? 'tavily'
  const webSearchNeedsKey = ['tavily', 'brave', 'langsearch'].includes(webSearchProvider)
  // Tavily's key is optional (keyless mode); the other two cannot run without one.
  const webSearchKeyMissing = ['brave', 'langsearch'].includes(webSearchProvider)
    && !settings.webSearchApiKeySet
    && !keyInput.trim()
  const webSearchKeyPage = webSearchProvider === 'brave'
    ? 'https://api-dashboard.search.brave.com/register'
    : webSearchProvider === 'langsearch'
      ? 'https://langsearch.com/dashboard'
      : ''

  /** One real web search, so the connection can be proven before a chat uses it. */
  const handleTestWebSearch = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const result = await testWebSearch({
        provider: settings.webSearchProvider,
        // The key of the field, or the one already stored on the server.
        apiKey: keyInput.trim() || undefined,
        searxngUrl: settings.webSearchSearxngUrl,
        maxResults: settings.webSearchMaxResults,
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
            <Search className="h-4 w-4 text-primary" />
          </div>
          {t('settings.webSearch')}
        </CardTitle>
        <CardDescription>{t('settings.webSearchDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="setting-webSearchProvider">{t('settings.webSearchProvider')}</Label>
            <Select
              value={webSearchProvider}
              onValueChange={(value) => {
                // The result of the previous provider says nothing about the new one.
                setTestResult(null)
                updateSetting('webSearchProvider', value as Settings['webSearchProvider'])
              }}
            >
              <SelectTrigger id="setting-webSearchProvider" aria-label={t('settings.webSearchProvider')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tavily">{t('settings.webSearchProviderTavily')}</SelectItem>
                <SelectItem value="langsearch">{t('settings.webSearchProviderLangsearch')}</SelectItem>
                <SelectItem value="brave">{t('settings.webSearchProviderBrave')}</SelectItem>
                <SelectItem value="searxng">{t('settings.webSearchProviderSearxng')}</SelectItem>
                <SelectItem value="duckduckgo">{t('settings.webSearchProviderDdg')}</SelectItem>
                <SelectItem value="bing">{t('settings.webSearchProviderBing')}</SelectItem>
                <SelectItem value="googlenews">{t('settings.webSearchProviderGoogleNews')}</SelectItem>
                <SelectItem value="none">{t('settings.webSearchProviderNone')}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t('settings.webSearchProviderHint')}</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="setting-webSearchMaxResults">{t('settings.webSearchMaxResults')}</Label>
              <Input
                id="setting-webSearchMaxResults"
                type="number"
                inputMode="numeric"
                value={settings.webSearchMaxResults}
                max={10}
                min={1}
                step={1}
                onChange={(event) => {
                  const parsed = event.target.value === "" ? 0 : Number(event.target.value)
                  if (!Number.isNaN(parsed)) updateSetting("webSearchMaxResults", Math.min(10, parsed))
                }}
                onBlur={() => {
                  const current = settings.webSearchMaxResults
                  if (typeof current !== "number" || current < 1) updateSetting("webSearchMaxResults", 1)
                }}
                className="h-8 w-24 text-end tabular-nums"
              />
            </div>
            <Slider
              value={[Math.min(10, Math.max(1, settings.webSearchMaxResults || 1))]}
              onValueChange={([value]) => updateSetting("webSearchMaxResults", value)}
              max={10}
              min={1}
              step={1}
              className="w-full"
            />
            <p className="text-xs text-muted-foreground">
              {t('settings.webSearchMaxResultsDescription')}
            </p>
          </div>
        </div>

        {webSearchNeedsKey && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="setting-webSearchApiKey">{t('settings.webSearchApiKey')}</Label>
              <span className="flex items-center gap-2">
                {webSearchKeyPage && (
                  <a
                    href={webSearchKeyPage}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {t('settings.webSearchGetKey')}
                  </a>
                )}
                {settings.webSearchApiKeySet && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void onClearKey()}
                    className="h-7 gap-1.5 text-xs text-destructive hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('settings.webSearchClearKey')}
                  </Button>
                )}
              </span>
            </div>
            <Input
              id="setting-webSearchApiKey"
              type="password"
              autoComplete="off"
              dir="ltr"
              placeholder={settings.webSearchApiKeySet
                ? t('settings.webSearchApiKeyStored')
                : (webSearchProvider === 'tavily'
                  ? t('settings.webSearchApiKeyPlaceholder')
                  : t('settings.webSearchApiKeyPlaceholderRequired'))}
              value={keyInput}
              onChange={(event) => onKeyInput(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {webSearchProvider === 'langsearch'
                ? t('settings.webSearchApiKeyHintLangsearch')
                : t('settings.webSearchApiKeyHint')}
            </p>
          </div>
        )}

        {webSearchProvider === 'searxng' && (
          <div className="space-y-2">
            <Label htmlFor="setting-webSearchSearxngUrl">{t('settings.webSearchSearxngUrl')}</Label>
            <Input
              id="setting-webSearchSearxngUrl"
              dir="ltr"
              placeholder="http://127.0.0.1:8081"
              value={settings.webSearchSearxngUrl}
              onChange={(event) => updateSetting("webSearchSearxngUrl", event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t('settings.webSearchSearxngHint')}</p>
          </div>
        )}

        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {settings.proxyEffective?.enabled ? (
            <>
              {t('settings.webSearchViaProxy', { url: settings.proxyEffective.url })}
              {settings.proxyEffective.source === 'env' && ` — ${t('settings.webSearchProxyFromEnv')}`}
            </>
          ) : (
            t('settings.webSearchDirect')
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleTestWebSearch()}
            disabled={testing || webSearchKeyMissing}
            className="gap-1.5"
          >
            {testing
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Search className="h-4 w-4" />}
            {t('settings.webSearchTest')}
          </Button>
          <span className="text-xs text-muted-foreground">
            {webSearchKeyMissing ? t('settings.webSearchKeyRequired') : t('settings.webSearchTestHint')}
          </span>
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
                  {t('settings.webSearchTestOk', {
                    count: testResult.results?.length ?? 0,
                    ms: testResult.ms ?? 0,
                  })}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {testResult.viaProxy
                    ? t('settings.webSearchViaProxy', { url: testResult.viaProxy })
                    : t('settings.webSearchDirect')}
                  {testResult.fallback && ` — ${t('settings.webSearchFallback')}`}
                </p>
                {!!testResult.results?.length ? (
                  <ul className="mt-2 space-y-1">
                    {testResult.results.slice(0, 5).map((result) => (
                      <li key={result.url} className="truncate text-xs">
                        <a
                          href={result.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary hover:underline"
                          title={result.url}
                        >
                          {result.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">{t('settings.webSearchTestEmpty')}</p>
                )}
              </>
            ) : (
              <p className="text-destructive">
                {t('settings.webSearchTestFailed', { message: testResult.message ?? '' })}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
