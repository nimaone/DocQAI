import { useMemo, useState } from "react"
import { Brain, Check, ChevronDown, Loader2, Power, Settings2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { useTranslation } from "react-i18next"
import { cn } from "@/lib/utils"
import type { LlamaCppModel } from "@/api/settings"

export type ChatEngine = "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic"

export interface ChatModel {
  name: string
  displayName?: string
  provider: string
  kind?: "chat" | "embed"
  quantization?: string | null
  parameterLabel?: string | null
  status?: string
  path?: string | null
  /** Thinking support of the model (null = unknown). */
  supportsThinking?: boolean | null
}

interface Props {
  engine: ChatEngine
  /** The active chat model (a local path, "llamacpp:<id>" or a provider prefix). */
  activeModel: string
  localModels: ChatModel[]
  ollamaModels: ChatModel[]
  /** The models the llama.cpp server serves (with their load state). */
  serverModels: LlamaCppModel[]
  /** Path of the model loaded in-process (local engine). */
  loadedPath?: string | null
  busy?: boolean
  onSelect: (model: string) => void
  onUnload?: () => void
  onOpenSettings: () => void
}

const basename = (p: string) => p.split(/[\\/]/).pop() || p

/**
 * One model picker for the whole chat.
 *
 * It only lists the models of the active engine — the local library, the
 * llama.cpp server or Ollama — so the same model never shows up twice.
 */
export function ChatModelPicker({
  engine, activeModel, localModels, ollamaModels, serverModels, loadedPath, busy, onSelect, onUnload, onOpenSettings,
}: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [remoteName, setRemoteName] = useState(activeModel)

  const isLlamaCpp = engine === "llamacpp"
  const isOllama = engine === "ollama"
  const isRemoteApi = engine === "openai" || engine === "anthropic"

  /** id of the active model, without the provider prefix. */
  const activeId = useMemo(() => {
    const raw = (activeModel || "").trim()
    if (!raw) return ""
    if (raw.includes(":")) return raw.slice(raw.indexOf(":") + 1)
    return raw
  }, [activeModel])

  const localList = useMemo(
    () => localModels.filter((m) => m.kind !== "embed"),
    [localModels]
  )

  const label = useMemo(() => {
    if (!activeModel) return t("chat.selectModel")
    if (isLlamaCpp) {
      const entry = serverModels.find((m) => m.name === activeId)
      return entry?.name || activeId
    }
    if (isOllama) {
      const entry = ollamaModels.find((m) => m.name === activeId)
      return entry?.displayName || activeId
    }
    const entry = localList.find((m) => m.name === activeModel)
    return entry?.displayName || basename(activeModel)
  }, [activeModel, activeId, isLlamaCpp, isOllama, serverModels, ollamaModels, localList, t])

  const loadedName = isLlamaCpp
    ? serverModels.find((m) => m.loadState === "loaded")?.name
    : loadedPath

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex max-w-56 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
          open ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
        )}
        title={t("chat.chatModel")}
        aria-expanded={open}
      >
        <Brain className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="truncate">{label}</span>
        {busy
          ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
          : loadedName
            ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" title={t("chat.modelLoaded")} />
            : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/30" />}
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </button>

      {open && (
        <>
          <button
            type="button"
            aria-label="close"
            className="fixed inset-0 z-30 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute bottom-full z-40 mb-2 max-h-80 w-80 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg">
            {isRemoteApi ? (
              <div className="space-y-2 p-2">
                <p className="text-xs text-muted-foreground">{t("chat.remoteModelHint")}</p>
                <Input
                  dir="ltr"
                  className="font-english text-start"
                  placeholder="gpt-4o-mini"
                  value={remoteName}
                  onChange={(e) => setRemoteName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      onSelect(remoteName.trim())
                      setOpen(false)
                    }
                  }}
                />
                <Button
                  size="sm"
                  className="w-full"
                  disabled={!remoteName.trim()}
                  onClick={() => { onSelect(remoteName.trim()); setOpen(false) }}
                >
                  {t("settings.useModel")}
                </Button>
              </div>
            ) : isLlamaCpp ? (
              <div className="p-1">
                <p className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("chat.llamaCppModels")}
                </p>
                {serverModels.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-muted-foreground">{t("chat.noLocalModels")}</p>
                ) : (
                  serverModels.map((m) => {
                    const isActive = activeId === m.name
                    const isLoaded = m.loadState === "loaded"
                    return (
                      <button
                        key={m.name}
                        type="button"
                        onClick={() => { onSelect(`llamacpp:${m.name}`); setOpen(false) }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs transition-colors hover:bg-accent",
                          isActive && "bg-accent"
                        )}
                      >
                        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", isLoaded ? "bg-emerald-500" : "bg-muted-foreground/30")} />
                        <span className="truncate">{m.name}</span>
                        {isActive && <Check className="ms-auto h-3.5 w-3.5 shrink-0 text-primary" />}
                      </button>
                    )
                  })
                )}
              </div>
            ) : isOllama ? (
              <div className="p-1">
                {ollamaModels.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-muted-foreground">{t("chat.noLocalModels")}</p>
                ) : (
                  ollamaModels.map((m) => (
                    <button
                      key={m.name}
                      type="button"
                      onClick={() => { onSelect(`ollama:${m.name}`); setOpen(false) }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs transition-colors hover:bg-accent",
                        activeId === m.name && "bg-accent"
                      )}
                    >
                      <span className="truncate">{m.displayName || m.name}</span>
                      {activeId === m.name && <Check className="ms-auto h-3.5 w-3.5 shrink-0 text-primary" />}
                    </button>
                  ))
                )}
              </div>
            ) : (
              <div className="p-1">
                {localList.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-muted-foreground">{t("chat.noLocalModels")}</p>
                ) : (
                  localList.map((m) => {
                    const isActive = m.name === activeModel
                    const isLoaded = !!loadedPath && loadedPath === m.path
                    return (
                      <button
                        key={m.name}
                        type="button"
                        onClick={() => { onSelect(m.name); setOpen(false) }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs transition-colors hover:bg-accent",
                          isActive && "bg-accent"
                        )}
                      >
                        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", isLoaded ? "bg-emerald-500" : "bg-muted-foreground/30")} />
                        <span className="truncate">{m.displayName || basename(m.name)}</span>
                        {m.quantization && <span className="ms-auto shrink-0 font-english text-[10px] text-muted-foreground" dir="ltr">{m.quantization}</span>}
                        {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                      </button>
                    )
                  })
                )}
              </div>
            )}

            <Separator className="my-1" />

            <div className="flex items-center gap-1 p-1">
              {onUnload && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 flex-1 justify-start text-xs text-amber-600 hover:text-amber-600 dark:text-amber-400"
                  onClick={() => { onUnload(); setOpen(false) }}
                >
                  <Power className="h-3.5 w-3.5" />
                  {t("chat.unloadModel")}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 flex-1 justify-start text-xs"
                onClick={() => { onOpenSettings(); setOpen(false) }}
              >
                <Settings2 className="h-3.5 w-3.5" />
                {t("chat.engineInSettings")}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
