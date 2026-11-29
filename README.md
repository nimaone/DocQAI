# DocQAI

English | [فارسی](README.fa.md)

**A local-first, Persian-aware document question-answering app.**
Bring your own documents (PDF / DOCX / TXT), ask questions in Persian or English, and get cited, grounded answers — retrieval, embeddings, the language model and the optional web search all run on your machine or under your own keys.

---

## Highlights

- **Hybrid retrieval** — dense vectors (sqlite-vec KNN, JS-cosine fallback) + BM25 with a Persian stemmer, fused with RRF; optional cross-encoder reranking, query decomposition and neighbour-chunk context expansion.
- **Persian text pipeline** — ZWNJ (نیم‌فاصله) reconstruction from mined corpus statistics with veto lists and trust tiers, Persian stemming, normalization; RTL-first bilingual interface.
- **Agentic retrieval loop (opt-in, off by default)** — a capped reason–act agent on LangGraph that writes its own search queries, reads the chunks it wants to cite and navigates a structural document outline. An adaptive router sends only plausibly multi-part questions to the loop (zero extra model calls), a CRAG-style relevance grade forces one reformulation, and a live web search stands in as the last resort when the documents fail.
- **Live web search (opt-in)** — seven interchangeable providers (Tavily — keyless by default, LangSearch, Brave, self-hosted SearXNG, DuckDuckGo, Bing, Google News) with result caching, per-address connection retries, proxy support and honest anti-bot detection (a bot-challenge page is reported, never fed to the model).
- **Trustworthy answers** — per-paragraph citations, an independent groundedness check with a confidence threshold, and honest degraded modes: when the model or the search fails, the answer says so instead of inventing content.
- **Any LLM backend** — Ollama, a managed llama.cpp server (with a model library and router presets), OpenAI, Anthropic, or any OpenAI-compatible endpoint as a custom provider. Thinking/reasoning streams are shown separately.
- **Practical chat UX** — sessions scoped to the documents you pick, NDJSON streaming with live agent-step traces, a semantic cache that answers repeated questions instantly, and per-session document-picker sync.
- **Quality tooling** — a golden-set evaluation harness with A/B flags for the retrieval experiments, plus 28 test suites / 223 tests.

## Screenshots

Chat with cited, grounded answers — the inline citation chips jump to the exact chunk, and the sources bar collapses to one line:

![Chat with cited answers](docs/screenshots/chat.png)

| Dashboard | Documents |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Documents](docs/screenshots/documents.png) |
| **Document viewer with a structural outline** | **Any LLM backend — local GGUFs or OpenAI-compatible providers** |
| ![Document viewer](docs/screenshots/document-viewer.png) | ![AI model settings](docs/screenshots/settings.png) |
| **Hybrid retrieval knobs + live web search** | **The opt-in agentic loop, query decomposition, groundedness check** |
| ![Retrieval and web search settings](docs/screenshots/settings-retrieval.png) | ![Agentic RAG settings](docs/screenshots/settings-retrieval-agent.png) |

## Architecture

A two-package repository:

```
client/   React 18 + TypeScript + Vite, Tailwind + Radix UI (shadcn), i18next (fa/en), recharts
server/   Express 4, SQLite (sqlite3 + sqlite-vec), node-llama-cpp, JWT auth, pino logging
```

The request flow of one RAG answer:

```
ingest   extract → chunk (+ contextual enrichment) → embed → sqlite-vec index
ask      route (adaptive) → [agentic loop | hybrid retrieval] → (web fallback)
         → RAG prompt → LLM (streaming) → groundedness verify → semantic cache
```

## Features in detail

### Documents
- Upload PDF, DOCX and TXT files; text extraction, cleaning and chunking with overlap.
- Contextual enrichment attaches surrounding context to short chunks at ingest time.
- A **structural outline** per document (numbering/keyword heading detection, zero LLM calls) feeds the agent's `outline` tool and backfills lazily for older documents.
- Uploads, chunks and embeddings live in local SQLite + the local uploads directory; deleting a document removes everything it produced.

### Persian NLP
- **ZWNJ reconstruction** (`faZwnj.js`): joins "حرفه" + "ای" into "حرفه‌ای" using pair statistics mined from Persian corpora, curated pair dictionaries, function-word veto lists and per-pair trust tiers — nothing is joined unless a source says so. Missing data files degrade gracefully to the persian-tools rules.
- Persian stemming for BM25, plus normalization libraries (parsi-text, persian-normalize, virastar).

### Retrieval
- One ranking per query (dense + BM25 via RRF); several sub-queries fuse through `mergeQueryRankings`.
- Dense search runs inside SQLite via the sqlite-vec index when available, with a JS cosine fallback.
- Configurable top-K, similarity threshold, per-question embedding reuse.
- Optional cross-encoder reranker served by llama.cpp; optional query decomposition for multi-part questions.

### Agentic loop (roadmap T4)
- Tools: `search` (the same hybrid ranking the static path uses), `read_chunk`, `outline` — plus a registry (`registerAgentTool`) so new tools appear in the control prompt without touching the loop.
- Routing: `adaptive` (lexical signals + the decomposer verdict, both piggy-backed on calls the static path makes anyway) or `always`.
- CRAG-lite: the control model grades its previews inside the same JSON; an "irrelevant" final is refused once and reformulated.
- Last resort: an empty loop (or a document-less session) can fall back to the configured web search (`agenticWebFallback`), producing `sourceType: 'web'` sources identical to the chat's own web toggle.
- Every step is streamed live to the chat (`agentStep` events) and any failure falls back to the static retrieval — the answer is never worse than without the loop.

### Web search
- Providers configured in the Settings page with a live **test button**; the API key never leaves the server.
- Result cache (10 min TTL), max-results clamp, HTML/entity cleaning, URL de-duplication.
- Connection-level retries pinned per resolved address (helps on networks where one address of a host is blocked), an automatic keyless fallback provider, and a readable explanation for every failure class (key, quota, proxy, CAPTCHA, anti-bot).

### Answer quality
- Groundedness verification: an independent judge pass over question + context + answer with a confidence threshold.
- Semantic cache: similar questions reuse the previous answer within TTL and scope, skipping retrieval and the LLM entirely.
- Degraded modes: a dead model surfaces the retrieved excerpts with the reason; a dead search keeps the document answer.

### LLM providers
- `ollama`, `llamacpp` (built-in server manager: start/stop, model library, router presets), `openai`, `anthropic`, and `custom:` OpenAI-compatible providers with per-provider base URLs and keys.
- Model chosen per request via the `provider:model` syntax; sampling controls (temperature, topP, topK, minP, repeatPenalty), response-length caps, thinking/reasoning streaming.
- Outbound network proxy (settings UI or environment) for providers and search engines that need it.

### Security & privacy
- Login with users and JWT (bcrypt-hashed passwords).
- Documents, embeddings and uploads never leave the machine; keys are stored server-side and are never sent back to the browser.
- Web search and external providers are strictly opt-in.

## Getting started

Prerequisites: **Node.js 18+**, and at least one LLM backend — Ollama, or a llama.cpp server (the app can manage one for you from the Settings page).

```bash
# 1) server
cd server
npm install
npm run dev              # API on http://localhost:3000

# 2) client (second terminal)
cd client
npm install
npm run dev              # UI on http://localhost:5173 (proxies /api to :3000)
```

First run: register a user on the login page, open **Settings**, choose the LLM backend and models (the app downloads and serves the local embedding model through node-llama-cpp unless an external server is configured), then upload documents on the **Documents** page and start asking on **Chat**.

Useful environment variables (all optional): `PORT`, `OLLAMA_URL`, `VEC_INDEX=0` (disable the vec index), `EMBEDDING_CONCURRENCY`, `EMBEDDING_BATCH_SIZE`, `WEB_SEARCH_TIMEOUT_MS`, `WEB_SEARCH_RETRIES`. Most configuration lives in the in-app Settings page.

## Tests & evaluation

```bash
cd server
npm test                 # 28 suites / 223 tests (jest, in-memory SQLite, fake embeddings)

npm run eval -- --help   # golden-set retrieval evaluation
npm run eval -- --agentic on --full        # A/B: the agentic loop vs the baseline
npm run eval -- --agentic on --agentic-routing adaptive
```

## Project docs

- [`ROADMAP.md`](ROADMAP.md) — the research-driven roadmap, the 2026 agentic-RAG literature survey and the experiment log (Persian).
- The Settings page is self-documenting: every quality feature (reranker, decomposition, expansion, verification, cache, agentic loop, web search, proxy) is a toggle with a description.

## License

[MIT](LICENSE) © Nima Baselizadeh — free to use, change and ship, also commercially.
