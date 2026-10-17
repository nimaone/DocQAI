import { useEffect, useState } from "react"
import { useNavigate, useLocation } from "react-router-dom"
import { Home, FileText, MessageSquare, Settings, Plus, Trash2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { Badge } from "./ui/badge"
import { ConfirmDialog } from "./ConfirmDialog"
import { useTranslation } from "react-i18next"
import { useSessions } from "@/context/SessionContext"
import { getModelStatus } from "@/api/settings"

interface SidebarProps {
  className?: string
  /** Called after a navigation item is clicked (used to close the mobile drawer). */
  onNavigate?: () => void
}

export function Sidebar({ className, onNavigate }: SidebarProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const { t, i18n } = useTranslation()
  const { sessions, activeSessionId, setActiveSessionId, removeSession, requestNewSession } = useSessions()
  const onChatPage = location.pathname === "/chat"
  const isRtl = i18n.language.startsWith('fa')

  // null = still checking, true = a model is resident, false = offline / nothing loaded
  const [modelOnline, setModelOnline] = useState<boolean | null>(null)
  const [sessionToDelete, setSessionToDelete] = useState<{ id: string; name: string } | null>(null)

  const navigation = [
    { name: t('navigation.dashboard'), href: "/", icon: Home },
    { name: t('navigation.documents'), href: "/documents", icon: FileText },
    { name: t('navigation.chat'), href: "/chat", icon: MessageSquare },
    { name: t('navigation.settings'), href: "/settings", icon: Settings },
  ]

  // Reflect the real model state instead of always claiming "models ready".
  useEffect(() => {
    let cancelled = false
    getModelStatus()
      .then((status) => {
        if (!cancelled) setModelOnline(!!status?.loaded)
      })
      .catch(() => {
        if (!cancelled) setModelOnline(false)
      })
    return () => {
      cancelled = true
    }
  }, [location.pathname])

  const go = (href: string) => {
    navigate(href)
    onNavigate?.()
  }

  return (
    <aside
      className={cn(
        "h-full w-64 shrink-0 flex-col border-border bg-card",
        isRtl ? "border-l" : "border-r",
        className,
      )}
    >
      <div className="flex h-full flex-col p-3">
        <nav className="space-y-1" aria-label={t('navigation.menu')}>
          {navigation.map((item) => {
            const isActive = location.pathname === item.href
            return (
              <Button
                key={item.href}
                variant="ghost"
                onClick={() => go(item.href)}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "h-10 w-full justify-start gap-3 px-3 font-medium",
                  isActive
                    ? "bg-accent text-foreground hover:bg-accent"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <item.icon className="h-4 w-4" />
                {item.name}
              </Button>
            )
          })}
        </nav>

        {onChatPage && (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border pt-3">
            <div className="flex items-center justify-between pb-2">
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
                aria-label={t('chat.newSession')}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pb-2">
              {sessions.length > 0 ? (
                sessions.map((s) => {
                  const sid = s._id || s.id
                  const isActive = sid === activeSessionId
                  return (
                    <div
                      key={sid}
                      className={cn(
                        "group flex items-center gap-1 rounded-md pe-1 text-sm",
                        isActive ? "bg-accent" : "hover:bg-accent/50",
                      )}
                    >
                      <button
                        className="min-w-0 flex-1 truncate px-2 py-1.5 text-start"
                        title={s.name}
                        onClick={() => {
                          setActiveSessionId(sid!)
                          onNavigate?.()
                        }}
                      >
                        <span className={cn("block truncate", isActive ? "font-medium text-foreground" : "text-muted-foreground group-hover:text-foreground")}>
                          {s.name}
                        </span>
                      </button>
                      <button
                        className="shrink-0 rounded p-1.5 text-muted-foreground opacity-100 transition-opacity hover:text-destructive focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                        onClick={() => setSessionToDelete({ id: sid!, name: s.name })}
                        aria-label={t('common.delete')}
                        title={t('common.delete')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })
              ) : (
                <p className="px-1 pb-2 text-xs text-muted-foreground">{t('chat.noSessions')}</p>
              )}
            </div>
          </div>
        )}

        <div className="mt-auto rounded-lg border bg-muted/50 p-3">
          <div className="flex items-center gap-3">
            <span
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                modelOnline === null
                  ? "animate-pulse bg-amber-500"
                  : modelOnline
                    ? "bg-emerald-500"
                    : "bg-muted-foreground/40",
              )}
              aria-hidden
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">
                {t('navigation.aiStatus')}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {modelOnline === null
                  ? t('common.loading')
                  : modelOnline
                    ? t('navigation.modelsReady')
                    : t('navigation.modelsOffline')}
              </p>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={!!sessionToDelete}
        onOpenChange={(open) => { if (!open) setSessionToDelete(null) }}
        title={t('chat.deleteSessionTitle')}
        description={t('chat.deleteSessionDescription', { name: sessionToDelete?.name ?? '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          if (sessionToDelete) void removeSession(sessionToDelete.id)
          setSessionToDelete(null)
        }}
      />
    </aside>
  )
}
