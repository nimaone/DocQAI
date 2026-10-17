import { useState } from "react"
import { Outlet } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Header } from "./Header"
import { Sidebar } from "./Sidebar"
import { SessionProvider } from "@/context/SessionContext"
import { Sheet, SheetContent, SheetTitle } from "./ui/sheet"
import { ErrorBoundary } from "./ErrorBoundary"

export function Layout() {
  const { t, i18n } = useTranslation()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const isRtl = i18n.language.startsWith("fa")

  return (
    <SessionProvider>
      <div className="h-screen overflow-hidden bg-background">
        <Header onOpenMenu={() => setMobileNavOpen(true)} />

        {/* pt-16 offsets the fixed 64px header; the row itself fills the viewport */}
        <div className="flex h-full pt-16">
          <Sidebar className="hidden md:flex" />

          <main className="min-w-0 flex-1 overflow-y-auto">
            {/* Definite height so a page can claim the full column (chat) while long pages scroll in <main> */}
            <div className="mx-auto flex h-full w-full max-w-5xl flex-col p-4 sm:p-6 lg:p-8">
              <ErrorBoundary>
                <Outlet />
              </ErrorBoundary>
            </div>
          </main>
        </div>

        {/* Mobile navigation */}
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent side={isRtl ? "right" : "left"} className="w-72 max-w-[85vw] p-0">
            <SheetTitle className="sr-only">{t("navigation.menu")}</SheetTitle>
            <Sidebar
              className="flex w-full border-0 pt-10"
              onNavigate={() => setMobileNavOpen(false)}
            />
          </SheetContent>
        </Sheet>
      </div>
    </SessionProvider>
  )
}
