import { Outlet } from "react-router-dom"
import { Header } from "./Header"
import { Sidebar } from "./Sidebar"
import { SessionProvider } from "@/context/SessionContext"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

export function Layout() {
  const { i18n } = useTranslation()
  const isRtl = i18n.language === 'fa'

  return (
    <SessionProvider>
      <div className="min-h-screen bg-background">
        <Header />
        <div className="flex h-[calc(100vh-4rem)] pt-16">
          <Sidebar />
          <main className={cn(
            "flex-1 overflow-y-auto",
            isRtl ? "mr-64" : "ml-64"
          )}>
            <div className="mx-auto max-w-5xl p-8">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </SessionProvider>
  )
}
