import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { FileText, MessageSquare, Brain, Upload, Shield, HardDrive } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import { getSystemStats, getRecentDocuments, getRecentQueries } from "@/api/dashboard"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"
import { formatDate, formatNumber, formatPercent } from "@/lib/format"

interface SystemStats {
  totalDocuments: number
  totalQueries: number
  modelStatus: string
  storageUsed: number
  storageTotal: number
}

interface RecentDocument {
  _id: string
  name: string
  uploadedAt: string
  status: string
  size: number
}

interface RecentQuery {
  _id: string
  question: string
  timestamp: string
  responseTime: number
}

export function HomePage() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const { t, i18n } = useTranslation()
  const [stats, setStats] = useState<SystemStats | null>(null)
  const [recentDocs, setRecentDocs] = useState<RecentDocument[]>([])
  const [recentQueries, setRecentQueries] = useState<RecentQuery[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const loadDashboardData = async () => {
      try {
        console.log("Loading dashboard data...")
        const [statsData, docsData, queriesData] = await Promise.all([
          getSystemStats(),
          getRecentDocuments(),
          getRecentQueries()
        ])
        
        setStats(statsData.stats)
        setRecentDocs(docsData.documents)
        setRecentQueries(queriesData.queries)
      } catch (error) {
        console.error("Error loading dashboard data:", error)
        toast({
          title: t('common.error'),
          description: t('dashboard.loadFailed'),
          variant: "destructive",
        })
      } finally {
        setLoading(false)
      }
    }

    loadDashboardData()
  }, [toast])

  const storagePercentage = stats && stats.storageTotal > 0
    ? Math.min(100, (stats.storageUsed / stats.storageTotal) * 100)
    : 0

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-8 bg-muted rounded w-1/3"></div>
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-32 bg-muted rounded-lg"></div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          {t('dashboard.welcome')}
        </h1>
        <p className="text-muted-foreground">
          {t('dashboard.systemStats')}
        </p>
      </div>

      {/* Stats Cards */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
        <Card className="bg-card border border-border rounded-lg">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('dashboard.totalDocuments')}
            </CardTitle>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
              <FileText className="h-4 w-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-foreground">
              {formatNumber(stats?.totalDocuments ?? 0, i18n.language)}
            </div>
            <p className="text-xs text-muted-foreground">
              {t('dashboard.readyForQueries')}
            </p>
          </CardContent>
        </Card>

        <Card className="bg-card border border-border rounded-lg">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('dashboard.totalQuestions')}
            </CardTitle>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
              <MessageSquare className="h-4 w-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-foreground">
              {formatNumber(stats?.totalQueries ?? 0, i18n.language)}
            </div>
            <p className="text-xs text-muted-foreground">
              {t('dashboard.questionsAnswered')}
            </p>
          </CardContent>
        </Card>

        <Card className="bg-card border border-border rounded-lg">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('dashboard.aiModelStatus')}
            </CardTitle>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
              <Brain className="h-4 w-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <Badge className="border-transparent bg-emerald-600 text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-emerald-950">
                {stats?.modelStatus || t('dashboard.modelsReady')}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {t('dashboard.allSystemsOperational')}
            </p>
          </CardContent>
        </Card>

        <Card className="bg-card border border-border rounded-lg">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {t('dashboard.storageUsage')}
            </CardTitle>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
              <HardDrive className="h-4 w-4 text-primary" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-foreground">
              {formatPercent(storagePercentage, i18n.language, 1)}
            </div>
            <Progress value={storagePercentage} className="mt-2" />
            <p className="text-xs text-muted-foreground mt-1">
              {t('dashboard.storageUsedOfTotal', {
                used: formatNumber(stats?.storageUsed ?? 0, i18n.language),
                total: formatNumber(stats?.storageTotal ?? 0, i18n.language),
              })}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Quick Actions */}
      <div className="grid gap-6 md:grid-cols-3">
        <Card
          onClick={() => navigate("/documents")}
          className="cursor-pointer bg-card border border-border rounded-lg transition-colors hover:bg-accent"
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                <Upload className="h-4 w-4 text-primary" />
              </div>
              {t('dashboard.uploadNewDocument')}
            </CardTitle>
            <CardDescription>
              {t('dashboard.addToKnowledgeBase')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              onClick={() => navigate("/documents")}
              variant="default"
              className="w-full"
            >
              <Upload className="me-2 h-4 w-4" />
              {t('common.upload')}
            </Button>
          </CardContent>
        </Card>

        <Card
          onClick={() => navigate("/chat")}
          className="cursor-pointer bg-card border border-border rounded-lg transition-colors hover:bg-accent"
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                <MessageSquare className="h-4 w-4 text-primary" />
              </div>
              {t('dashboard.askQuestions')}
            </CardTitle>
            <CardDescription>
              {t('dashboard.queryWithNLP')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              onClick={() => navigate("/chat")}
              variant="default"
              className="w-full"
            >
              <MessageSquare className="me-2 h-4 w-4" />
              {t('dashboard.startNewChat')}
            </Button>
          </CardContent>
        </Card>

        <Card className="bg-card border border-border rounded-lg">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                <Shield className="h-4 w-4 text-primary" />
              </div>
              {t('dashboard.privacyFirst')}
            </CardTitle>
            <CardDescription>
              {t('dashboard.localProcessing')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <Badge className="border-transparent bg-emerald-600 text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-emerald-950">
                <Shield className="me-1 h-3 w-3" />
                {t('dashboard.hundredPercentLocal')}
              </Badge>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Recent Activity */}
      <div className="grid gap-6 md:grid-cols-2">
        <Card className="bg-card border border-border rounded-lg">
          <CardHeader>
            <CardTitle>{t('dashboard.recentDocuments')}</CardTitle>
            <CardDescription>
              {t('dashboard.latestUploadedFiles')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {recentDocs.length > 0 ? (
                recentDocs.map((doc) => (
                  <div key={doc._id} className="flex items-center justify-between p-3 bg-muted rounded-lg">
                    <div className="flex items-center gap-3">
                      <FileText className="h-4 w-4 text-primary" />
                      <div>
                        <p className="text-sm font-medium">{doc.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatDate(doc.uploadedAt, i18n.language)}
                        </p>
                      </div>
                    </div>
                    <Badge variant={doc.status === "processed" ? "default" : "secondary"}>
                      {doc.status}
                    </Badge>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground text-center py-4">
                  {t('documents.noDocuments')}
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card border border-border rounded-lg">
          <CardHeader>
            <CardTitle>{t('dashboard.recentQuestions')}</CardTitle>
            <CardDescription>
              {t('dashboard.latestQuestionsAsked')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {recentQueries.length > 0 ? (
                recentQueries.map((query) => (
                  <div key={query._id} className="p-3 bg-muted rounded-lg">
                    <p className="text-sm font-medium line-clamp-2">{query.question}</p>
                    <div className="flex items-center justify-between mt-2">
                      <p className="text-xs text-muted-foreground">
                        {formatDate(query.timestamp, i18n.language, {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                      <Badge variant="outline" className="text-xs">
                        {formatNumber(query.responseTime, i18n.language)} ms
                      </Badge>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground text-center py-4">
                  {t('dashboard.noRecentQuestions')}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
