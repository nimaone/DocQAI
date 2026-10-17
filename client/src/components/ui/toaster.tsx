
import { AlertTriangle } from "lucide-react"
import { useToast } from "@/hooks/useToast"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"

export function Toaster() {
  const { toasts } = useToast()

  return (
    <ToastProvider>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        if (title && title.toLowerCase() === 'error') {
          console.error("Toast Error", { title, description });
        }
        return (
          <Toast key={id} {...props}>
            <div className="flex min-w-0 items-start gap-2.5">
              {props.variant === "destructive" && (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <div className="grid min-w-0 gap-1 select-text">
                {title && <ToastTitle>{title}</ToastTitle>}
                {description && (
                  <ToastDescription className="line-clamp-4 break-words">{description}</ToastDescription>
                )}
              </div>
            </div>
            {action}
            <ToastClose />
          </Toast>
        )
      })}
      <ToastViewport />
    </ToastProvider>
  )
}

