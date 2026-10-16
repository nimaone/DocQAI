import { BrowserRouter as Router, Routes, Route, Navigate } from "react-router-dom"
import { ThemeProvider } from "./components/ui/theme-provider"
import { Toaster } from "./components/ui/toaster"
import { DirectionProvider } from "@radix-ui/react-direction"
import { useTranslation } from "react-i18next"
import { useEffect } from "react"
import { Layout } from "./components/Layout"
import { HomePage } from "./pages/HomePage"
import { DocumentsPage } from "./pages/DocumentsPage"
import { ChatPage } from "./pages/ChatPage"
import { SettingsPage } from "./pages/SettingsPage"
import { BlankPage } from "./pages/BlankPage"
import { LoginPage } from "./pages/LoginPage"

function RequireAuth({ children }: { children: JSX.Element }) {
  const token = localStorage.getItem('docqai_token')
  if (!token) return <Navigate to="/login" replace />
  return children
}

function App() {
  const { i18n } = useTranslation()
  const direction = i18n.language === 'fa' ? 'rtl' : 'ltr'

  // Set document direction based on current language
  useEffect(() => {
    document.documentElement.dir = direction
    document.documentElement.lang = i18n.language
  }, [i18n.language, direction])

  return (
    <DirectionProvider dir={direction}>
      <ThemeProvider defaultTheme="light" storageKey="ui-theme">
        <Router>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<RequireAuth><Layout /></RequireAuth>}>
              <Route index element={<HomePage />} />
              <Route path="documents" element={<DocumentsPage />} />
              <Route path="chat" element={<ChatPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<BlankPage />} />
          </Routes>
        </Router>
        <Toaster />
      </ThemeProvider>
    </DirectionProvider>
  )
}

export default App