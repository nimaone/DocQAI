import { Menu, Settings } from "lucide-react"
import { Button } from "./ui/button"
import { ThemeToggle } from "./ui/theme-toggle"
import { LanguageSwitcher } from "./LanguageSwitcher"
import { useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"

interface HeaderProps {
  onOpenMenu?: () => void
}

export function Header({ onOpenMenu }: HeaderProps) {
  const navigate = useNavigate()
  const { t } = useTranslation()

  return (
    <header className="fixed inset-x-0 top-0 z-50 border-b bg-card">
      <div className="flex h-16 items-center justify-between gap-2 px-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          {onOpenMenu && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onOpenMenu}
              aria-label={t("navigation.menu")}
              className="h-9 w-9 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
            >
              <Menu className="h-5 w-5" />
            </Button>
          )}

          <div
            className="flex min-w-0 cursor-pointer items-center gap-3 transition-opacity hover:opacity-80"
            onClick={() => navigate("/")}
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary">
              <svg className="h-5 w-5 text-primary-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2L2 7l10 5 10-5-10-5z" />
                <path d="M2 17l10 5 10-5" />
                <path d="M2 12l10 5 10-5" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold tracking-tight text-foreground sm:text-lg">
                {t('header.title')}
              </h1>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">
                {t('header.subtitle')}
              </p>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <LanguageSwitcher />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate("/settings")}
            aria-label={t('header.settingsTooltip')}
            className="h-9 w-9 text-muted-foreground hover:text-foreground hover:bg-accent"
          >
            <Settings className="h-4 w-4" />
          </Button>
          <ThemeToggle />
        </div>
      </div>
    </header>
  )
}
