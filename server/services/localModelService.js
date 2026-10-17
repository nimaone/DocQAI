/**
 * In-process GGUF inference engine (node-llama-cpp).
 * Loads chat and embedding models from disk into THIS process —
 * no Ollama, no sidecar service, nothing external needs to run.
 *
 * Model resolution:
 *  - NODE_ENV !== 'test' is required to actually load GGUFs.
 *  - chat():  LOCAL_MODEL_CHAT_PATH, or explicit path when the client selects one.
 *  - embed(): LOCAL_MODEL_EMBED_PATH; hash-vector fallback when unavailable.
 *  - scan():  MODEL_SEARCH_DIRS (folders + HF cache model-* snapshots) for the
 *             settings model picker.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
require('dotenv').config(); // ensure .env is loaded even when this module is imported first
const { log } = require('../middleware/security');

// Built via concatenation: a raw tag literal can be stripped by tooling/HTML-ish processing
const THINK_OPEN = '<' + 'think>';
const THINK_CLOSE = '<' + '/think>';

let llamaPromise = null;
let llamaModPromise = null;
let chatModelCached = null;   // {modelPath, promise, refCount, pendingUnload}
let embedModelCached = null;  // {modelPath, promise, refCount}

// Read lazily so .env values are honoured regardless of import order
function chatModelPath() { return process.env.LOCAL_MODEL_CHAT_PATH || ''; }

/**
 * Embedding model resolution:
 *  1. LOCAL_MODEL_EMBED_PATH (explicit)
 *  2. settings.embeddingModel when it points to a real GGUF file (settings picker)
 */
function embedModelPath() {
  if (process.env.LOCAL_MODEL_EMBED_PATH) return process.env.LOCAL_MODEL_EMBED_PATH;
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    const s = getSettings && getSettings();
    const em = s && s.embeddingModel;
    if (em && /\.gguf$/i.test(em) && fileExists(em)) return em;
  } catch { /* settings not loaded yet */ }
  return '';
}
// Leave a couple of cores for the HTTP event loop
const THREADS = Math.max(2, os.cpus().length - 2);
const CONTEXT_SIZE = parseInt(process.env.LOCAL_CONTEXT_SIZE || '4096', 10);
const CLOUD_QUANT = /q4|q8|q6|q5/i;
function searchDirs() {
  return (process.env.MODEL_SEARCH_DIRS || '')
    .split(/[;,]/)
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function fileExists(p) {
  try { return !!p && fs.existsSync(p); } catch { return false; }
}

function getLlama() {
  if (!llamaPromise) {
    llamaPromise = import('node-llama-cpp')
      // gpu: false -> CPU must be forced: the prebuilt Vulkan binary crashes
      // ("device lost", exit code 3221226505) on some drivers/models
      .then(mod => mod.getLlama({ build: 'never', gpu: false }))
      .catch(err => {
        llamaPromise = null;
        throw err;
      });
  }
  return llamaPromise;
}

/** Loaded model types from node-llama-cpp (LlamaChatSession etc). */
function getMod() {
  if (!llamaModPromise) {
    llamaModPromise = import('node-llama-cpp')
      .catch(err => { llamaModPromise = null; throw err; });
  }
  return llamaModPromise;
}

/** Selectively dispose cache entries that are no longer in use. */
function disposeModel(cached, kind) {
  if (!cached || cached.refCount > 0) return; // busy → keep in memory
  cached.promise
    .then(model => model && model.dispose().catch(() => {}))
    .catch(() => {});
  if (kind === 'chat') chatModelCached = null;
  else embedModelCached = null;
}

/**
 * Explicit "unload model from memory" (settings / chat UI).
 * A chat currently running holds the model: in that case we mark it for
 * unload and it is released right after the current request finishes.
 */
function unloadChatModel() {
  const entry = chatModelCached;
  if (!entry) return chatModelStatus();
  if (entry.refCount > 0) {
    entry.pendingUnload = true;
    const status = chatModelStatus();
    return { ...status, busy: true, pendingUnload: true };
  }
  entry.promise
    .then(model => model && model.dispose().catch(() => {}))
    .catch(() => {});
  if (chatModelCached === entry) chatModelCached = null;
  const status = chatModelStatus();
  return { ...status, busy: false };
}

/** Same for the embedding model (never marked busy — embeddings are quick). */
function unloadEmbedModel() {
  const entry = embedModelCached;
  disposeModel(entry, 'embed');
  const p = embedModelPath();
  return {
    wasLoaded: !!entry,
    availablePath: fileExists(p) ? p : null,
  };
}

/** Shared chat model (loaded once, reused for all requests). */
async function getChatModel(modelPathOverride) {
  const modelPath = modelPathOverride || chatModelPath();
  if (!fileExists(modelPath)) return null;
  if (chatModelCached) {
    if (chatModelCached.modelPath === modelPath) return chatModelCached.promise;
    disposeModel(chatModelCached, 'chat');
  }
  const entry = { modelPath, promise: null, refCount: 0, loaded: false, error: null, supportsThinking: null, info: null };
  chatModelCached = entry;
  entry.promise = (async () => {
    try {
      const llama = await getLlama();
      const t0 = Date.now();
      const model = await llama.loadModel({ modelPath });
      entry.loaded = true;
      entry.supportsThinking = await detectThinkingSupport(model);
      entry.info = pickModelInfo(model);
      log.info(
        { modelPath, loadMs: Date.now() - t0, size: model.size, supportsThinking: entry.supportsThinking, arch: entry.info && entry.info.arch },
        'Local chat model loaded in-process'
      );
      return model;
    } catch (err) {
      log.error({ err: err.message, modelPath }, 'Failed to load local chat model');
      entry.loaded = false;
      entry.error = err.message;
      if (chatModelCached === entry) chatModelCached = null;
      return null;
    }
  })();
  return entry.promise;
}

/**
 * Thinking/reasoning capability of a loaded model.
 * node-llama-cpp drives reasoning through the chat wrapper (thought segments),
 * not a prompt flag, so we resolve the same wrapper the chat session will use.
 * Returns true/false, or null when it cannot be determined.
 */
async function detectThinkingSupport(model) {
  try {
    const mod = await getMod();
    if (typeof mod.resolveChatWrapper !== 'function') return null;
    const wrapper = mod.resolveChatWrapper(model, { warningLogs: false });
    if (!wrapper) return null;
    if (typeof wrapper.reasoning === 'boolean') return wrapper.reasoning; // Jinja templates
    const segments = wrapper.settings && wrapper.settings.segments;
    if (segments && segments.thought) return true; // explicit chain-of-thought segment
    const name = String(wrapper.wrapperName || '').toLowerCase();
    if (['qwen', 'deepseek', 'seed', 'harmony', 'muse'].some(n => name.includes(n))) return true;
    return false;
  } catch {
    return null;
  }
}

/**
 * The model's own profile, straight from its GGUF metadata: name, family and
 * the context length it was trained for. Used as per-model defaults by the UI.
 */
function pickModelInfo(model) {
  try {
    const fi = model && model.fileInfo;
    const arch = fi && fi.metadata && fi.metadata.general && fi.metadata.general.architecture || null;
    const archMeta = arch && fi.metadata[arch];
    const metaCtx = archMeta && archMeta.context_length != null ? Number(archMeta.context_length) : null;
    return {
      name: fi && fi.metadata && fi.metadata.general && fi.metadata.general.name || path.basename(modelPathOf(model)),
      arch: arch ? String(arch) : null,
      trainContextSize: model.trainContextSize || null,
      contextLength: Number.isFinite(metaCtx) && metaCtx > 0 ? metaCtx : (model.trainContextSize || null),
    };
  } catch {
    return null;
  }
}

function modelPathOf(model) {
  // LlamaModel keeps its source path; fall back to the cached entry
  try { return model.path || model.modelPath || ''; } catch { return ''; }
}

/** Current state of the in-process chat model (for the settings UI). */
function chatModelStatus() {
  const entry = chatModelCached;
  const envPath = chatModelPath();
  return {
    activePath: fileExists(envPath) ? envPath : null,
    modelPath: entry ? entry.modelPath : null,
    loaded: !!(entry && entry.loaded),
    supportsThinking: entry ? entry.supportsThinking : null,
    info: entry ? entry.info : null,
    error: entry ? entry.error : null,
  };
}

/** Load a model (warm it up) and report its status + capabilities. */
async function preloadChatModel(modelPath) {
  await getChatModel(modelPath || undefined);
  return chatModelStatus();
}

/** Shared embedding model. */
async function getEmbedModel(modelPathOverride) {
  const modelPath = modelPathOverride || embedModelPath();
  if (!fileExists(modelPath)) return null;
  if (embedModelCached) {
    if (embedModelCached.modelPath === modelPath) return embedModelCached.promise;
    disposeModel(embedModelCached, 'embed');
  }
  const promise = (async () => {
    try {
      const llama = await getLlama();
      const t0 = Date.now();
      const model = await llama.loadModel({ modelPath });
      log.info({ modelPath, loadMs: Date.now() - t0, size: model.size }, 'Local embedding model loaded in-process');
      return model;
    } catch (err) {
      log.error({ err: err.message, modelPath }, 'Failed to load local embedding model');
      embedModelCached = null;
      return null;
    }
  })();
  embedModelCached = { modelPath, promise, refCount: 0 };
  return promise;
}

// Serialise generation on CPU models to avoid RAM/context blowups
let chatLock = Promise.resolve();
let embedLock = Promise.resolve();

function enqueueChat(fn) {
  const run = chatLock.then(fn, fn);
  chatLock = run.then(() => {}, () => {});
  return run;
}

function enqueueEmbed(fn) {
  const run = embedLock.then(fn, fn);
  embedLock = run.then(() => {}, () => {});
  return run;
}

/**
 * Chat completion with the in-process model.
 * @param {string} prompt full prompt text
 * @param {{temperature?:number, maxTokens?:number, modelPath?:string, systemPrompt?:string}} options
 * @returns {Promise<string|null>} null when no local chat model is available
 */
function chat(prompt, options = {}) {
  return enqueueChat(async () => {
    const model = await getChatModel(options.modelPath);
    if (!model) return null;
    chatModelCached.refCount += 1;
    try {
      const contextSize = Math.min(CONTEXT_SIZE, model.trainContextSize);
      const context = await model.createContext({ contextSize, threads: THREADS });
      const { LlamaChatSession } = await getMod();
      const systemPrompt = options.systemPrompt !== undefined
        ? options.systemPrompt
        : 'You are a helpful assistant. Always answer in the same language as the user question.';
      const session = new LlamaChatSession({ contextSequence: context.getSequence(), systemPrompt });

      // Sampling params. When `useModelDefaults` is on we leave everything to
      // the engine/chat-template defaults of the loaded model (the model's own
      // recommendations); explicit user values are only applied when the user
      // opts out of model defaults in settings.
      const useModelDefaults = options.useModelDefaults !== false;
      const maxTokens = clampInt(options.maxTokens, 1, 16000) || 1024;

      const promptOptions = { maxTokens };
      if (!useModelDefaults) {
        const temperature = clampTemp(options.temperature);
        if (temperature !== undefined) promptOptions.temperature = temperature;
        const topP = clamp01(options.topP);
        if (topP !== undefined) promptOptions.topP = topP;
        const minP = clamp01(options.minP);
        if (minP !== undefined) promptOptions.minP = minP;
        const topK = parseInt(options.topK, 10);
        if (Number.isFinite(topK) && topK >= 1) promptOptions.topK = Math.min(200, topK);
        const repeatPenalty = Number(options.repeatPenalty);
        if (Number.isFinite(repeatPenalty) && repeatPenalty >= 1) promptOptions.repeatPenalty = Math.min(2, repeatPenalty);
      }
      // node-llama-cpp has no `think` prompt flag: reasoning is bounded through the
      // thought-token budget. 0 closes the thought segment immediately (thinking OFF);
      // undefined lets the model's chat wrapper decide (thinking ON / default).
      if (options.think === false) {
        promptOptions.budgets = { thoughtTokens: 0 };
      }

      // The answer is streamed without its thinking block, while the reasoning text
      // itself is forwarded through onReasoning so the UI can show it separately.
      let onChunk = options.onChunk;
      if (typeof onChunk === 'function') {
        const emitChunk = options.onChunk;
        const emitReasoning = typeof options.onReasoning === 'function' ? options.onReasoning : null;
        let buf = '';
        let state = 'start'; // start | think | answer
        onChunk = (text) => {
          buf += String(text || '');
          if (state === 'answer') {
            emitChunk(buf);
            buf = '';
            return;
          }
          if (state === 'start') {
            if (buf.length < THINK_OPEN.length && THINK_OPEN.startsWith(buf)) return; // partial tag
            if (buf.startsWith(THINK_OPEN)) {
              buf = buf.slice(THINK_OPEN.length);
              state = 'think';
            } else {
              state = 'answer';
              emitChunk(buf);
              buf = '';
              return;
            }
          }
          if (state === 'think') {
            const close = buf.indexOf(THINK_CLOSE);
            if (close === -1) {
              // keep a possible partial closing tag buffered
              const keep = THINK_CLOSE.length - 1;
              const safe = buf.length > keep ? buf.slice(0, buf.length - keep) : '';
              if (safe) {
                if (emitReasoning) emitReasoning(safe);
                buf = buf.slice(safe.length);
              }
              return;
            }
            const thinking = buf.slice(0, close);
            if (thinking && emitReasoning) emitReasoning(thinking);
            const rest = buf.slice(close + THINK_CLOSE.length);
            buf = '';
            state = 'answer';
            if (rest) emitChunk(rest);
          }
        };
      }
      if (typeof onChunk === 'function') promptOptions.onTextChunk = onChunk;

      let answer;
      try {
        answer = await session.prompt(prompt, promptOptions);
      } finally {
        // nothing to retry: reasoning is controlled via the thought-token budget
      }
      // Always strip a trace block from the final saved answer
      const rawAnswer = String(answer || '');
      const cleaned = rawAnswer.includes(THINK_CLOSE)
        ? rawAnswer.split(THINK_CLOSE).pop().trim()
        : rawAnswer.trim();
      try { await context.dispose(); } catch { /* ignore */ }
      return cleaned;
    } finally {
      // Keep the model warm between requests unless the user asked to unload it
      const cur = chatModelCached;
      if (cur) cur.refCount -= 1;
      if (cur && cur.pendingUnload && cur.refCount <= 0) {
        chatModelCached = null;
        cur.promise
          .then(m => m && m.dispose().catch(() => {}))
          .catch(() => {});
      }
    }
  });
}

/**
 * Embeddings with the in-process model. Returns null when no embed model is
 * available so callers can fall back to the hash-based vector.
 */
function embed(text) {
  return enqueueEmbed(async () => {
    const model = await getEmbedModel();
    if (!model) return null;
    embedModelCached.refCount += 1;
    try {
      const context = await model.createEmbeddingContext();
      const embedding = await context.getEmbeddingFor(String(text || ''));
      const raw = embedding && (Array.isArray(embedding) ? embedding : embedding.vector);
      if (!Array.isArray(raw) || raw.length === 0) return null;
      const v = Array.from(raw); // plain number[]
      // llama.cpp returns raw pooled vectors — L2 normalize so the dot product equals cosine similarity
      let norm = 0;
      for (const x of v) norm += x * x;
      norm = Math.sqrt(norm) || 1;
      return v.map(x => x / norm);
    } finally {
      // Keep the embedding model warm between requests
      embedModelCached.refCount -= 1;
    }
  });
}

/** Deterministic hashed vector (no external model). Stable across restarts. */
function hashEmbedding(text, dim = 256) {
  const vec = new Array(dim).fill(0);
  const tokens = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dim;
    vec[idx] += 1;
    vec[Math.abs(Math.imul(h, 31)) % dim] += 0.5;
  }
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map(v => v / norm);
}

async function embedOrFallback(text) {
  const v = await embed(text);
  if (Array.isArray(v) && v.length > 0) return v;
  return hashEmbedding(text);
}

async function embedTexts(texts) {
  const out = [];
  for (const t of texts) {
    out.push(await embedOrFallback(t));
  }
  return out;
}

function finalizeEmbeddingCache() {
  if (embedModelCached) disposeModel(embedModelCached, 'embed');
}

function clampTemp(t) {
  const n = Number(t);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(2, Math.max(0, n));
}

function clamp01(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return undefined;
  return Math.min(1, Math.max(0, x));
}

function clampInt(n, min, max) {
  const v = parseInt(n, 10);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function getStatus() {
  return {
    chatModel: fileExists(chatModelPath()) ? chatModelPath() : null,
    embedModel: fileExists(embedModelPath()) ? embedModelPath() : null,
    searchDirs: searchDirs(),
  };
}

/** fs.existsSync that never throws (used by callers to validate paths). */
function fileExistsSafe(p) {
  return fileExists(p);
}

/** Recursively list *.gguf under a single directory (skips deep huge trees). */
function scanDir(dir) {
  if (!fileExists(dir)) return [];
  const out = [];
  const walk = (d, depth) => {
    if (depth > 5) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (['.locks', 'blobs', 'refs', '.no_exist'].includes(e.name)) continue;
        walk(full, depth + 1);
      } else if (/\.gguf$/i.test(e.name) && !/mmproj|proj-|-f16/i.test(e.name)) {
        try {
          const stat = fs.statSync(full);
          out.push({ path: full, name: e.name, dir, size: stat.size });
        } catch { /* skip unreadable */ }
      }
    }
  };
  walk(dir, 0);
  return out;
}

/** All local GGUF models found in MODEL_SEARCH_DIRS. */
function scan() {
  const found = [];
  const seen = new Set();
  for (const dir of searchDirs()) {
    for (const m of scanDir(dir)) {
      if (seen.has(m.path)) continue;
      seen.add(m.path);
      found.push({
        path: m.path,
        name: m.name,
        provider: 'local',
        kind: CLOUD_QUANT.test(m.name) || /embed/i.test(m.name) ? 'gguf' : 'gguf',
        size: m.size,
      });
    }
  }
  return found;
}

module.exports = {
  getChatModel,
  getEmbedModel,
  chat,
  embed,
  embedTexts,
  hashEmbedding,
  getStatus,
  scan,
  chatModelPath,
  embedModelPath,
  fileExistsSafe,
  chatModelStatus,
  preloadChatModel,
  unloadChatModel,
  unloadEmbedModel,
};
