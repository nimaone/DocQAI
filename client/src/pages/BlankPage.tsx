import { Compass } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useNavigate, useLocation } from "react-router-dom"
import { useTranslation } from "react-i18next"

export function BlankPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { t } = useTranslation()

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
            <Compass className="h-8 w-8 text-muted-foreground" />
          </div>
          <CardTitle className="text-2xl">{t('errors.notFoundTitle')}</CardTitle>
          <CardDescription>{t('errors.notFoundDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-xs text-muted-foreground" dir="ltr">
            {location.pathname}
          </p>
          <Button onClick={() => navigate("/")} className="w-full">
            {t('errors.backHome')}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
