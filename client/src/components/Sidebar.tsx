import { useNavigate, useLocation } from "react-router-dom"
import { Home, FileText, MessageSquare, Settings } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { useTranslation } from "react-i18next"

export function Sidebar() {
  const navigate = useNavigate()
  const location = useLocation()
  const { t, i18n } = useTranslation()

  const navigation = [
    { name: t('navigation.dashboard'), href: "/", icon: Home },
    { name: t('navigation.documents'), href: "/documents", icon: FileText },
    { name: t('navigation.chat'), href: "/chat", icon: MessageSquare },
    { name: t('navigation.settings'), href: "/settings", icon: Settings },
  ]

  const isRtl = i18n.language === 'fa'

  return (
    <div className={cn(
      "fixed top-16 z-40 w-64 h-[calc(100vh-4rem)] bg-card border-border",
      isRtl
        ? "right-0 border-l"
        : "left-0 border-r"
    )}>
      <div className="flex flex-col h-full p-4">
        <nav className="flex-1 space-y-1">
          {navigation.map((item) => {
            const isActive = location.pathname === item.href
            return (
              <Button
                key={item.name}
                variant={isActive ? "secondary" : "ghost"}
                className={cn(
                  "w-full justify-start gap-3 h-10 font-medium",
                  isActive
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent/50"
                )}
                onClick={() => navigate(item.href)}
              >
                <item.icon className="h-4 w-4" />
                {item.name}
              </Button>
            )
          })}
        </nav>

        <div className="mt-auto p-4 rounded-lg border bg-muted/50">
          <div className="flex items-center gap-3">
            <div className="h-2 w-2 rounded-full bg-emerald-500" />
            <div>
              <p className="text-sm font-medium text-foreground">
                {t('navigation.aiStatus')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('navigation.modelsReady')}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
