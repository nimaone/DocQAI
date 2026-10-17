import { Component, type ErrorInfo, type ReactNode } from "react"
import { AlertTriangle, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import i18n from "@/i18n"

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

/**
 * Keeps a single broken screen from blanking the whole app.
 * Renders a recoverable card instead of an empty page.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled UI error:", error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children

    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-card p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
            <AlertTriangle className="h-6 w-6 text-destructive" />
          </div>
          <h2 className="text-lg font-semibold text-foreground">
            {i18n.t('common.somethingWentWrong')}
          </h2>
          <p className="break-words text-sm text-muted-foreground">{this.state.error.message}</p>
          <div className="flex justify-center gap-2 pt-2">
            <Button variant="outline" onClick={() => this.setState({ error: null })}>
              {i18n.t('common.retry')}
            </Button>
            <Button onClick={() => window.location.reload()}>
              <RefreshCw className="me-2 h-4 w-4" />
              {i18n.t('common.reload')}
            </Button>
          </div>
        </div>
      </div>
    )
  }
}
