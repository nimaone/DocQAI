import { useCallback, useEffect, useMemo, useState } from "react"
import type { ChatEngine, ChatModel } from "@/components/chat/ChatModelPicker"
import {
  getSettings, getAvailableModels, getEffectiveModels, getLlamaCppModels, updateSetting,
  getModelStatus, loadModel, unloadModel, switchLlamaCppModel,
  type LlamaCppModel, type ModelStatus,
} from "@/api/settings"
import { useToast } from "@/hooks/useToast"
import { useTranslation } from "react-i18next"

const BUNDLED_URL = "http://127.0.0.1:8080"

export function basename(path: string) {
  return path.split(/[\\/]/).pop() || path
}

/** The settings fields the chat page cares about. */
interface ChatSettings {
  modelName?: string
  embeddingModel?: string
  llmProvider?: string
  llamaCppMode?: "bundled" | "external"
  llamaCppUrl?: string
}

/**
 * The model state of the chat page: what is configured, what the engines
 * serve, and the switching between them. Split out of ChatPage so the page
 * itself stays about the conversation.
 *
 * @param onModelWithoutThinking called when the newly selected model has no
 *        thinking support (the page turns its thinking toggle off)
 */
export function useChatModels(onModelWithoutThinking: () => void) {
  const { t } = useTranslation()
  const { toast } = useToast()

  const [settings, setSettings] = useState<ChatSettings | null>(null)
  const [effective, setEffective] = useState<{ chatModel?: string | null; embeddingModel?: string | null } | null>(null)
  const [localModels, setLocalModels] = useState<ChatModel[]>([])
  const [ollamaModels, setOllamaModels] = useState<ChatModel[]>([])
  const [serverModels, setServerModels] = useState<LlamaCppModel[]>([])
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null)
  const [switchingModel, setSwitchingModel] = useState(false)

  const loadModelStatus = useCallback(async () => {
    try {
      setModelStatus(await getModelStatus())
    } catch {
      /* the status endpoint is optional */
    }
  }, [])

  const loadServerModels = useCallback(async (url?: string) => {
    try {
      const res = await getLlamaCppModels(url)
      setServerModels(res.success ? res.models || [] : [])
    } catch {
      setServerModels([])
    }
  }, [])

  const loadSettings = useCallback(async () => {
    try {
      const response = await getSettings()
      setSettings(response.settings)
      try {
        const eff = await getEffectiveModels()
        setEffective({ chatModel: eff.chatModel, embeddingModel: eff.embeddingModel })
      } catch { /* effective endpoint optional */ }
    } catch {
      /* keep the current state */
    }
  }, [])

  const loadModelLists = useCallback(async () => {
    try {
      const res = await getAvailableModels()
      const models = (res.models || []) as ChatModel[]
      setLocalModels(models.filter((m) => m.provider === "local"))
      setOllamaModels(models.filter((m) => m.provider === "ollama"))
    } catch {
      /* the model list is optional */
    }
  }, [])

  // The llama.cpp server the chat talks to (bundled one or the external URL).
  const llamaCppUrl = useMemo(() => {
    if (settings?.llamaCppMode === "external") return settings.llamaCppUrl?.trim() || ""
    return BUNDLED_URL
  }, [settings?.llamaCppMode, settings?.llamaCppUrl])

  // The llama.cpp models depend on the configured server (bundled or external).
  useEffect(() => {
    if (!settings) return
    void loadServerModels(llamaCppUrl || undefined)
  }, [settings, llamaCppUrl, loadServerModels])

  const engine: ChatEngine = (settings?.llmProvider as ChatEngine) || "auto"

  /** The chat model that is currently configured. */
  const activeModel = settings?.modelName || effective?.chatModel || ""

  /** Does the active model support "thinking"? */
  const thinkSupported = useMemo(() => {
    if (modelStatus?.loaded && modelStatus?.supportsThinking !== undefined && modelStatus?.supportsThinking !== null) {
      return modelStatus.supportsThinking !== false
    }
    const id = activeModel.includes(":") ? activeModel.slice(activeModel.indexOf(":") + 1) : activeModel
    const serverEntry = serverModels.find((m) => m.name === id)
    if (serverEntry?.path) {
      const lib = localModels.find((m) => m.path && serverEntry.path && m.path.toLowerCase() === serverEntry.path.toLowerCase())
      if (lib && typeof lib.supportsThinking === "boolean") return lib.supportsThinking
    }
    const local = localModels.find((m) => m.name === activeModel)
    if (local && typeof local.supportsThinking === "boolean") return local.supportsThinking
    return true
  }, [activeModel, modelStatus, serverModels, localModels])

  const activeModelLabel = useMemo(() => {
    if (!activeModel) return t("chat.selectModel")
    const id = activeModel.includes(":") ? activeModel.slice(activeModel.indexOf(":") + 1) : activeModel
    if (engine === "llamacpp") {
      const entry = serverModels.find((m) => m.name === id)
      return entry?.name || id
    }
    if (engine === "ollama") {
      return ollamaModels.find((m) => m.name === id)?.displayName || id
    }
    const local = localModels.find((m) => m.name === activeModel)
    return local?.displayName || basename(activeModel)
  }, [activeModel, engine, serverModels, ollamaModels, localModels, t])

  const embeddingLabel = useMemo(() => {
    const path = effective?.embeddingModel
    if (!path) return ""
    return localModels.find((m) => m.name === path)?.displayName || basename(path)
  }, [effective?.embeddingModel, localModels])

  /**
   * Activate a model.
   * llama.cpp models are loaded on the server (the previous one leaves the
   * memory), local models are warmed up in-process.
   */
  const applyModel = async (model: string) => {
    if (!model || switchingModel) return
    setSwitchingModel(true)
    try {
      if (model.startsWith("llamacpp:")) {
        const id = model.slice("llamacpp:".length)
        const res = await switchLlamaCppModel(id, llamaCppUrl || undefined)
        if (!res.success) {
          toast({
            title: t("common.error"),
            description: res.message || t("chat.failedToSwitchModel"),
            variant: "destructive",
          })
          return
        }
        await loadServerModels(llamaCppUrl || undefined)
        await loadSettings()
        toast({ title: t("chat.modelChanged"), description: id })
        return
      }

      const isOllama = model.startsWith("ollama:")
      await updateSetting("modelName", model)
      await updateSetting("llmProvider", isOllama ? "ollama" : "local")
      setSettings((prev) => (prev ? { ...prev, modelName: model, llmProvider: isOllama ? "ollama" : "local" } : prev))
      setEffective((prev) => ({ ...prev, chatModel: model }))

      if (!isOllama) {
        // Warm the local model up so the UI can show it loaded (+ its capabilities)
        try {
          const res = await loadModel(model)
          setModelStatus(res.status)
          if (res.status?.supportsThinking === false) onModelWithoutThinking()
          toast({ title: t("chat.modelChanged"), description: basename(model) })
        } catch {
          await loadModelStatus()
          toast({
            title: t("common.error"),
            description: t("chat.failedToLoadModel"),
            variant: "destructive",
          })
        }
      } else {
        setModelStatus(null)
        toast({ title: t("chat.modelChanged"), description: basename(model) })
      }
    } catch {
      toast({
        title: t("common.error"),
        description: t("chat.failedToSwitchModel"),
        variant: "destructive",
      })
    } finally {
      setSwitchingModel(false)
    }
  }

  const handleUnloadModel = async () => {
    try {
      const res = await unloadModel("chat")
      await loadModelStatus()
      toast({
        title: res.busy ? t("chat.modelUnloadQueued") : t("common.success"),
        description: res.busy ? t("chat.modelUnloadQueuedDescription") : t("chat.modelUnloaded"),
      })
    } catch {
      toast({
        title: t("common.error"),
        description: t("settings.unloadModelFailed"),
        variant: "destructive",
      })
    }
  }

  return {
    settings, effective, localModels, ollamaModels, serverModels, modelStatus, switchingModel,
    llamaCppUrl, engine, activeModel, thinkSupported, activeModelLabel, embeddingLabel,
    loadSettings, loadModelLists, loadModelStatus, applyModel, handleUnloadModel,
  }
}
