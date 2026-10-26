import type { CustomProvider } from "@/api/settings"

/**
 * The settings form state of the Settings page. The shape of the public
 * settings payload plus the read-only fields the server computes.
 */
export interface Settings {
  modelName: string
  llmProvider: "auto" | "local" | "llamacpp" | "ollama" | "openai" | "anthropic" | "custom"
  llamaCppMode: "bundled" | "external"
  llamaCppUrl: string
  llamaCppModel: string
  llamaCppEmbeddingModel: string
  embeddingModel: string
  chunkSize: number
  chunkOverlap: number
  maxRetrievalResults: number
  similarityThreshold: number
  responseMaxLength: number
  temperature: number
  topP: number
  topK: number
  minP: number
  repeatPenalty: number
  useModelDefaults: boolean
  enableStreaming: boolean
  enableCaching: boolean
  semanticCacheEnabled: boolean
  semanticCacheThreshold: number
  semanticCacheTtlMinutes: number
  answerVerification: boolean
  answerVerificationMinConfidence: number
  queryDecomposition: boolean
  contextExpansion: boolean
  contextExpansionWindow: number
  /** Light Persian stemming in the BM25 keyword search (کتاب ↔ کتاب‌ها). */
  bm25Stemming: boolean
  /** LLM-written context prepended to each chunk before embedding (ingestion). */
  contextualEnrichment: boolean
  customProviders: CustomProvider[]
  activeCustomProviderId: string
  proxyEnabled: boolean
  proxyUrl: string
  /** Read-only: the proxy the server really uses, and where it comes from. */
  proxyEffective?: { enabled: boolean; url: string; source: "setting" | "env" | "off" | "none" }
  /** Web search: live results for questions the documents cannot answer. */
  webSearchProvider: "tavily" | "langsearch" | "brave" | "searxng" | "duckduckgo" | "bing" | "googlenews" | "none"
  /** Read-only: the key itself never comes back from the server. */
  webSearchApiKeySet?: boolean
  webSearchSearxngUrl: string
  webSearchMaxResults: number
  /** Cross-encoder reranker: the top of the hybrid ranking is re-scored. */
  rerankEnabled: boolean
  rerankUrl: string
  rerankModel: string
  rerankCandidates: number
  rerankMinScore: number
  /** Agentic retrieval loop (T4): the model writes the queries and reads the chunks itself. */
  agenticRag: boolean
  /** How many tool calls the agent may make per question (1–6). */
  agenticMaxSteps: number
  /** Which questions enter the loop: only multi-part ones (adaptive) or every RAG question. */
  agenticRouting: "adaptive" | "always"
  /** The loop's last resort (CRAG): when it ends without evidence, a live web search rescues the answer. */
  agenticWebFallback: boolean
  storageLocation: string
  systemPrompt: string
  systemPromptRag: string
  systemPromptNonRag: string
}

/** The setter the page passes to every settings card. */
export type UpdateSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => void
