const { log } = require('../middleware/security');
const axios = require('axios');
const dotenv = require('dotenv');
const localModelService = require('./localModelService');

dotenv.config();

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
const DEFAULT_LLAMA_CPP_URL = 'http://127.0.0.1:8080';
const LOCAL_LLM_PROVIDER = (process.env.LLM_PROVIDER || 'auto').toLowerCase();
const LOCAL_FALLBACK = true;
const MAX_RETRIES = 3;
const RETRY_DELAY = 1000;

// Lazy initialization of clients
let openaiClient = null;
let anthropicClient = null;

function getOpenAIClient() {
  if (!openaiClient && process.env.OPENAI_API_KEY) {
    const OpenAI = require('openai');
    openaiClient = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
  }
  return openaiClient;
}

function getAnthropicClient() {
  if (!anthropicClient && process.env.ANTHROPIC_API_KEY) {
    const Anthropic = require('@anthropic-ai/sdk');
    anthropicClient = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });
  }
  return anthropicClient;
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function clampTemperature(t) {
  const n = Number(t);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(2, Math.max(0, n));
}

function clampMaxTokens(n, fallback) {
  const v = parseInt(n, 10);
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.min(16000, v);
}

async function sendRequestToOpenAI(model, message, options = {}) {
  // Check if API key is available
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable is not set');
  }

  const openai = getOpenAIClient();
  const params = {
    model: model,
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) params.temperature = temperature;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      const response = await openai.chat.completions.create(params);
      return response.choices[0].message.content;
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to OpenAI');
      if (i === MAX_RETRIES - 1) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

async function sendRequestToAnthropic(model, message, options = {}) {
  // Check if API key is available
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY environment variable is not set');
  }

  const anthropic = getAnthropicClient();
  const params = {
    model: model,
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) params.temperature = temperature;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      log.info({ model, promptChars: message.length }, 'Sending request to Anthropic');
      const response = await anthropic.messages.create(params);
      return response.content[0].text;
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to Anthropic');
      if (i === MAX_RETRIES - 1) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

async function sendRequestToOllama(model, message, ollamaUrl = DEFAULT_OLLAMA_URL, options = {}) {
  const body = {
    model: model,
    prompt: message,
    stream: false
  };
  const ollamaOptions = {};
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) ollamaOptions.temperature = temperature;
  const numPredict = clampMaxTokens(options.maxTokens, 0);
  if (numPredict > 0) ollamaOptions.num_predict = numPredict;
  if (Object.keys(ollamaOptions).length > 0) body.options = ollamaOptions;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      log.info({ model, promptChars: message.length }, 'Sending request to Ollama');

      const response = await axios.post(`${ollamaUrl}/api/generate`, body, {
        timeout: 60000, // 60 second timeout
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        }
      });

      return response.data.response;
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to Ollama');
      if (i === MAX_RETRIES - 1) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

/**
 * Thinking blocks some models emit inline in `content` (instead of the
 * separate `reasoning_content` field). Only literal XML-ish tags belong here —
 * a plain word would match ordinary prose and silently truncate the answer.
 */
const THINK_TAGS = [
  { open: '<think>', close: '</think>' },            // Qwen3, DeepSeek style
  { open: '<thinking>', close: '</thinking>' },      // Alternative
];

/**
 * Split `content` into { answer, reasoning }.
 * - `<think>…</think>` → reasoning between the tags, answer after them.
 * - A closing tag without an opening one → everything before it is reasoning
 *   (the server already split the block off for us).
 * - An opening tag without a closing one → the rest is the answer.
 */
function parseThinking(content) {
  if (typeof content !== 'string') return { answer: content, reasoning: undefined };
  for (const { open, close } of THINK_TAGS) {
    const openIdx = content.indexOf(open);
    if (openIdx !== -1) {
      const closeIdx = content.indexOf(close, openIdx + open.length);
      if (closeIdx === -1) {
        return { answer: content.slice(openIdx + open.length).trim(), reasoning: undefined };
      }
      const reasoning = content.slice(openIdx + open.length, closeIdx).trim() || undefined;
      const answer = content.slice(closeIdx + close.length).trim();
      return { answer, reasoning };
    }
    const closeIdx = content.indexOf(close);
    if (closeIdx !== -1) {
      const reasoning = content.slice(0, closeIdx).trim() || undefined;
      const answer = content.slice(closeIdx + close.length).trim();
      return { answer, reasoning };
    }
  }
  return { answer: content.trim(), reasoning: undefined };
}

/** Network-level failures (server down / wrong host) as opposed to HTTP errors. */
const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN',
  'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ETIMEDOUT',
]);

function isConnectionError(error) {
  if (!error) return false;
  if (error.response) return false; // the server answered — not a connection problem
  const code = error.code || error.errno;
  if (code && CONNECTION_ERROR_CODES.has(code)) return true;
  return /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|socket hang up/i.test(error.message || '');
}

/** Parse a URL into { host, port } (default port inferred from the protocol). */
function urlHostPort(url) {
  try {
    const u = new URL(String(url));
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    return { host: u.hostname, port: String(port) };
  } catch {
    return null;
  }
}

/**
 * Best-effort: bring the bundled llama.cpp server back up when the request
 * failed because nothing was listening. Never awaited by the caller (starting
 * a model can take minutes) — the retry loop gives it time to come up.
 */
function nudgeBundledServer(baseUrl) {
  if (process.env.NODE_ENV === 'test') return;
  try {
    const manager = require('./llamaServerManager');
    const bundled = urlHostPort(manager.baseUrl());
    const target = urlHostPort(baseUrl);
    if (!bundled || !target) return;
    if (bundled.host !== target.host || bundled.port !== target.port) return;
    if (manager.isRunning()) return;
    log.warn({ base: baseUrl }, 'llama.cpp server is not running — starting the bundled server');
    manager.start().catch((err) => {
      log.warn({ err: err.message }, 'Could not start the bundled llama.cpp server');
    });
  } catch (err) {
    log.warn({ err: err.message }, 'Bundled llama.cpp restart skipped');
  }
}

async function sendRequestToLlamaCpp(model, message, options = {}) {
  let baseUrl = 'http://127.0.0.1:8080';
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    const s = getSettings && getSettings();
    const fromSettings = s && typeof s.llamaCppUrl === 'string' && s.llamaCppUrl.trim();
    baseUrl = (fromSettings || process.env.LLAMA_CPP_URL || DEFAULT_LLAMA_CPP_URL).replace(/\/+$/, '');
  } catch {
    baseUrl = (process.env.LLAMA_CPP_URL || DEFAULT_LLAMA_CPP_URL).replace(/\/+$/, '');
  }
  const body = {
    model: model || 'default',
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
    stream: false,
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) body.temperature = temperature;
  if (typeof options.topP === 'number') body.top_p = options.topP;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      log.info({ model, promptChars: message.length }, 'Sending request to llama.cpp server');
      const response = await axios.post(`${baseUrl}/v1/chat/completions`, body, {
        timeout: 120000,
        headers: { 'Content-Type': 'application/json' },
      });
      const content = response.data && response.data.choices && response.data.choices[0]
        && response.data.choices[0].message && response.data.choices[0].message.content;
      const msg = response.data && response.data.choices && response.data.choices[0]
        && response.data.choices[0].message;
      const reasoningContent = msg && (msg.reasoning_content || msg.reasoning);
      if (typeof content !== 'string') throw new Error('Invalid llama.cpp response');
      // Handle llama.cpp server's reasoning_content field (OpenAI-compatible)
      if (typeof reasoningContent === 'string' && reasoningContent.trim()) {
        return { answer: content.trim(), reasoning: reasoningContent.trim() };
      }
      // Fallback: parse thinking tags from content
      return parseThinking(content);
    } catch (error) {
      const offline = isConnectionError(error);
      log.error({ attempt: i + 1, err: error.message, offline }, 'Error sending request to llama.cpp');
      if (i === MAX_RETRIES - 1) {
        if (offline) {
          const err = new Error(`llama.cpp server at ${baseUrl} is unreachable (${error.code || error.message}). Make sure the server is running and the URL is correct.`);
          err.cause = error;
          throw err;
        }
        throw error;
      }
      if (offline) {
        nudgeBundledServer(baseUrl);
        // The server may still be starting up — wait longer before retrying.
        await sleep(RETRY_DELAY * (2 ** i));
      } else {
        await sleep(RETRY_DELAY);
      }
    }
  }
}

/**
 * In-process GGUF fallback: runs the model inside this Node process.
 * Used when LLM_PROVIDER=local, when provider==='auto' resolves to local,
 * or when a remote provider fails (LOCAL_FALLBACK).
 */
async function sendRequestToLocal(message, options = {}) {
  if (options.modelLocalPath && !localModelService.fileExistsSafe(options.modelLocalPath)) {
    throw new Error(`Local model file not found: ${options.modelLocalPath}`);
  }
  const result = await localModelService.chat(message, {
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    modelPath: options.modelLocalPath || undefined, // per-request model switch
    onChunk: options.onChunk,   // streaming chunks (local engine only)
    onReasoning: options.onReasoning, // thinking block, forwarded separately
    think: options.think,       // explicit on/off for thinking-capable models
  });
  if (result === null) {
    throw new Error('No local chat model configured (set LOCAL_MODEL_CHAT_PATH)');
  }
  // Non-streaming chat() returns { answer, reasoning } when thinking was emitted;
  // streaming callers already got reasoning via onReasoning — keep returning text.
  if (result && typeof result === 'object' && typeof result.answer === 'string') {
    if (typeof options.onReasoning === 'function' || options.onChunk) return result.answer;
    const boxed = new String(result.answer);
    boxed.reasoning = result.reasoning;
    return boxed;
  }
  return result;
}

/**
 * Resolve the effective provider.
 * - modelName selects an existing GGUF file -> always local (in-process)
 * - LLM_PROVIDER=local / settings provider local -> always local
 * - 'llamacpp' (settings or prefix "llamacpp:model") -> external llama.cpp server
 * - LLM_PROVIDER=auto   -> local when a chat model path is configured, else remote
 * - other values        -> remote (openai/anthropic/ollama), with local fallback on failure
 */
function resolveProviderRequested(provider, model) {
  const p = (provider || '').toLowerCase();
  if (p === 'llamacpp') return 'llamacpp';
  if (p === 'local') return 'local';
  const prefix = String(model || '').match(/^(llamacpp)\s*:\s*(.+)$/i);
  if (prefix) return 'llamacpp';
  if (model && /\.(gguf)$/i.test(model)) return 'local'; // explicit GGUF path in settings
  if (LOCAL_LLM_PROVIDER === 'local') return 'local';
  if (LOCAL_LLM_PROVIDER === 'auto' && process.env.LOCAL_MODEL_CHAT_PATH) return 'local';
  return p || 'ollama';
}

async function sendLLMRequest(provider, model, message, options = {}) {
  const requested = resolveProviderRequested(provider, model);
  const ollamaUrl = options.ollamaUrl || process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;

  if (requested === 'local') {
    return sendRequestToLocal(message, { ...options, modelLocalPath: model });
  }

  // Strip the "llamacpp:name" prefix before sending; the server routes by URL.
  const stripPrefix = (m) => {
    const hit = String(m || '').match(/^(?:llamacpp|ollama|openai|anthropic)\s*:\s*(.+)$/i);
    return hit ? hit[1].trim() : m;
  };

  try {
    switch (requested) {
      case 'openai':
        return await sendRequestToOpenAI(stripPrefix(model), message, options);
      case 'anthropic':
        return await sendRequestToAnthropic(stripPrefix(model), message, options);
      case 'ollama':
        return await sendRequestToOllama(stripPrefix(model), message, ollamaUrl, options);
      case 'llamacpp': {
        let remoteModel = stripPrefix(model);
        if (!remoteModel || /\.gguf$/i.test(remoteModel)) {
          try {
            const { getSettings } = require('../routes/settingsRoutes');
            const s = getSettings && getSettings();
            if (s && s.llamaCppModel && s.llamaCppModel.trim()) remoteModel = s.llamaCppModel.trim();
            else remoteModel = 'default';
          } catch { remoteModel = 'default'; }
        }
        // External llama.cpp server uses model names/aliases, not local GGUF file paths
        if (/\.gguf$/i.test(remoteModel)) remoteModel = 'default';
        // A router server only knows its own model ids — resolve "default" to one of them
        try {
          const llamaCppService = require('./llamaCppService');
          remoteModel = await llamaCppService.resolveModelName(remoteModel);
        } catch { /* keep the current name */ }
        return await sendRequestToLlamaCpp(remoteModel, message, options);
      }
      default:
        throw new Error(`Unsupported LLM provider: ${provider}`);
    }
  } catch (err) {
    if (LOCAL_FALLBACK) {
      log.warn({ err: err.message, requested }, 'Remote provider failed; falling back to in-process local model');
      return sendRequestToLocal(message, { ...options, modelLocalPath: model });
    }
    throw err;
  }
}
module.exports = {
  sendLLMRequest,
  parseThinking,
};


