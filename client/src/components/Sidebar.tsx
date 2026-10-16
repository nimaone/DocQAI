import { useNavigate, useLocation } from "react-router-dom"
import { Home, FileText, MessageSquare, Settings, Plus, Trash2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { Badge } from "./ui/badge"
import { useTranslation } from "react-i18next"
import { useSessions } from "@/context/SessionContext"

export function Sidebar() {
  const navigate = useNavigate()
  const location = useLocation()
  const { t, i18n } = useTranslation()
  const { sessions, activeSessionId, setActiveSessionId, removeSession, requestNewSession } = useSessions()
  const onChatPage = location.pathname === "/chat"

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

        {onChatPage && (
          <div className="flex-1 min-h-0 flex flex-col pt-2 border-t border-border">
            <div className="flex items-center justify-between py-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-foreground">{t('chat.sessions')}</span>
                <Badge variant="secondary" className="h-5 px-1.5 text-xs">{sessions.length}</Badge>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={requestNewSession}
                title={t('chat.newSession')}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pb-2">
              {sessions.length > 0 ? (
                sessions.map((s) => {
                  const sid = s._id || s.id
                  const isActive = sid === activeSessionId
                  return (
                    <div
                      key={sid}
                      className={cn(
                        "group flex items-center gap-1 rounded-md pr-1 text-sm",
                        isActive ? "bg-accent" : "hover:bg-accent/50"
                      )}
                    >
                      <button
                        className="flex-1 min-w-0 text-start px-1 py-1.5 truncate"
                        title={s.name}
                        onClick={() => setActiveSessionId(sid!)}
                      >
                        <span className={cn("block truncate", isActive ? "text-foreground font-medium" : "text-muted-foreground group-hover:text-foreground")}>
                          {s.name}
                        </span>
                      </button>
                      <button
                        className="shrink-0 p-1.5 text-muted-foreground hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={() => removeSession(sid!)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })
              ) : (
                <p className="text-xs text-muted-foreground px-1 pb-2">{t('chat.noSessions')}</p>
              )}
            </div>
          </div>
        )}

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
