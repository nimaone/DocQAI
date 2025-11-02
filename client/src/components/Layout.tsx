import { Outlet } from "react-router-dom"
import { Header } from "./Header"
import { Sidebar } from "./Sidebar"
import { Footer } from "./Footer"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"

export function Layout() {
  const { i18n } = useTranslation()
  const isRtl = i18n.language === 'fa'

  return (
    <div className={cn(
      "min-h-screen bg-gradient-to-br from-blue-50 via-indigo-50 to-purple-50 dark:from-gray-900 dark:via-blue-900 dark:to-purple-900"
    )}>
      <Header />
      <div className={cn(
        "flex h-[calc(100vh-4rem)] pt-16",
        isRtl ? "flex-row-reverse" : "flex-row"
      )}>
        <Sidebar />
        <main className={cn(
          "flex-1 overflow-y-auto p-6",
          isRtl ? "mr-64" : "ml-64"
        )}>
          <div className="mx-auto max-w-7xl">
            <Outlet />
          </div>
        </main>
      </div>
      <Footer />
    </div>
  )
}