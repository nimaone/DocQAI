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

/**
 * Some errors will not get better by asking again: the key is wrong, the
 * model does not exist, or the daily quota of the free models is used up.
 * Asking again only wastes the time of the caller.
 */
function isPermanentError(error) {
  const status = error && (error.status || error.statusCode);
  const message = String((error && error.message) || '').toLowerCase();
  if (status === 401 || status === 403 || status === 404 || status === 422) return true;
  if (/\b(401|403|404|422)\b/.test(message) && !/rate limit|429/.test(message)) return true;
  // The daily quota of the free models: it is over until tomorrow.
  if (status === 429) {
    return /per-day|per day|daily|quota|insufficient_credits|add .* credits/.test(message);
  }
  return /free-models-per-day|insufficient_credits|insufficient quota|daily limit/.test(message);
}

// Lazy initialization of clients
let openaiClient = null;
let anthropicClient = null;
// One client per base URL + key for the custom (OpenAI compatible) provider
const customClients = new Map();
// One proxy agent per address
const proxyAgents = new Map();

/**
 * The proxy of the machine (HTTPS_PROXY / HTTP_PROXY). Some providers are
 * only reachable through it, so every client that goes to the internet gets
 * the agent.
 *
 * The settings win over the environment: the user can switch the proxy off
 * from the UI without touching the .env.
 */
function proxyAgentOptions() {
  const settings = proxySettings();
  if (!settings.enabled) return {};
  const proxyUrl = String(settings.url || '').trim();
  if (!proxyUrl) return {};
  // One agent per address: switching the proxy on and off must not create a
  // new one every time.
  if (!proxyAgents.has(proxyUrl)) {
    try {
      const { HttpsProxyAgent } = require('https-proxy-agent');
      proxyAgents.set(proxyUrl, new HttpsProxyAgent(proxyUrl));
    } catch (error) {
      log.warn({ err: error.message }, 'The proxy agent is not available');
      return {};
    }
  }
  const agent = proxyAgents.get(proxyUrl);
  return { httpAgent: agent, httpsAgent: agent };
}

/** The proxy of the settings: the address of the environment when it is empty. */
function proxySettings() {
  let settings = {};
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    settings = (getSettings && getSettings()) || {};
  } catch { /* the settings are not loaded yet */ }
  const enabled = settings.proxyEnabled !== false;
  const url = String(
    settings.proxyUrl || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '',
  ).trim();
  return { enabled, url };
}

function getOpenAIClient() {
  if (!openaiClient && process.env.OPENAI_API_KEY) {
    const OpenAI = require('openai');
    openaiClient = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      ...proxyAgentOptions(),
    });
  }
  return openaiClient;
}

/**
 * The custom providers: every endpoint that speaks the OpenAI chat API.
 * A provider has its own base URL, key and list of models. The configuration
 * comes from the settings (the UI) or from the environment
 * (CUSTOM_API_BASE_URL / CUSTOM_API_KEY).
 */
function customProviders() {
  let settings = {};
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    settings = (getSettings && getSettings()) || {};
  } catch { /* the settings are not loaded yet */ }
  const list = Array.isArray(settings.customProviders) ? settings.customProviders : [];
  if (list.length) return list;
  // The environment is a provider of its own.
  const baseUrl = String(process.env.CUSTOM_API_BASE_URL || '').trim();
  if (!baseUrl) return [];
  return [{ id: 'env', name: 'Custom (env)', baseUrl, apiKey: String(process.env.CUSTOM_API_KEY || '').trim(), models: [] }];
}

/** The configuration of one provider (the active one when no id is given). */
function customProviderConfig(providerId) {
  let settings = {};
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    settings = (getSettings && getSettings()) || {};
  } catch { /* the settings are not loaded yet */ }
  const list = customProviders();
  const wanted = String(providerId || settings.activeCustomProviderId || '').trim();
  const provider = (wanted && list.find(p => p.id === wanted)) || list[0] || {};
  return {
    id: provider.id || '',
    name: provider.name || provider.id || '',
    baseUrl: String(provider.baseUrl || '').trim(),
    apiKey: String(provider.apiKey || '').trim(),
    models: Array.isArray(provider.models) ? provider.models : [],
  };
}

/**
 * The name of a model of a custom provider: "custom:<providerId>:<model>".
 * The old "custom:<model>" (one provider only) is still understood: the
 * active provider is used for it.
 */
function parseCustomModel(model) {
  const raw = String(model || '').trim();
  const hit = raw.match(/^custom\s*:\s*(.+)$/i);
  const rest = hit ? hit[1].trim() : raw;
  const list = customProviders();
  // The id of a provider wins: a model name can contain a colon itself.
  const provider = list.find(p => p.id && rest.toLowerCase().startsWith(`${p.id.toLowerCase()}:`));
  if (provider) {
    return { providerId: provider.id, model: rest.slice(provider.id.length + 1).trim() };
  }
  return { providerId: '', model: rest };
}

/** Drop the clients of a provider that is not used anymore. */
function clearCustomClient() {
  customClients.clear();
}

/** The client of a custom provider: one client per base URL + key. */
function getCustomClient(providerId) {
  const { baseUrl, apiKey } = customProviderConfig(providerId);
  if (!baseUrl) throw new Error('Custom provider: no base URL is configured');
  if (!apiKey) throw new Error('Custom provider: no API key is configured');
  const key = `${baseUrl}|${apiKey}`;
  if (!customClients.has(key)) {
    const OpenAI = require('openai');
    customClients.set(key, new OpenAI({ apiKey, baseURL: baseUrl, ...proxyAgentOptions() }));
  }
  return customClients.get(key);
}

function getAnthropicClient() {
  if (!anthropicClient && process.env.ANTHROPIC_API_KEY) {
    const Anthropic = require('@anthropic-ai/sdk');
    anthropicClient = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      ...proxyAgentOptions(),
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

/** Round to one decimal, dropping unusable values. */
function roundMetric(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n * 10) / 10;
}

/** Tokens per second from a token count and a duration (ms). */
function tokensPerSecondFrom(tokens, ms) {
  const t = Number(tokens);
  const d = Number(ms);
  if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(d) || d <= 0) return undefined;
  return roundMetric((t / d) * 1000);
}

/**
 * Consume an OpenAI-compatible SSE stream (llama.cpp, vLLM, LM Studio …).
 * Emits the answer through onChunk and the thinking block through onReasoning.
 */
function consumeSseStream(stream, options = {}) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let content = '';
    let reasoning = '';
    let timings = null;
    let usage = null;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let obj;
      try { obj = JSON.parse(payload); } catch { return; }
      const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
      if (delta) {
        const think = delta.reasoning_content || delta.reasoning || delta.thinking;
        if (typeof think === 'string' && think) {
          reasoning += think;
          if (options.onReasoning) options.onReasoning(think);
        }
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content;
          if (options.onChunk) options.onChunk(delta.content);
        }
      }
      if (obj.timings) timings = obj.timings;
      if (obj.usage) usage = obj.usage;
    };

    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });
    stream.on('end', () => {
      handleLine(buffer);
      resolve({ content, reasoning, timings, usage });
    });
    stream.on('error', (err) => reject(err));
  });
}

/** Consume a newline-delimited JSON stream (Ollama). */
function consumeNdjsonStream(stream, options = {}) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let content = '';
    let reasoning = '';
    let usage = null;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let obj;
      try { obj = JSON.parse(trimmed); } catch { return; }
      const message = obj.message || {};
      if (typeof message.content === 'string' && message.content) {
        content += message.content;
        if (options.onChunk) options.onChunk(message.content);
      }
      const think = message.thinking || obj.thinking;
      if (typeof think === 'string' && think) {
        reasoning += think;
        if (options.onReasoning) options.onReasoning(think);
      }
      if (obj.done) usage = obj;
    };

    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
      }
    });
    stream.on('end', () => {
      handleLine(buffer);
      resolve({ content, reasoning, usage });
    });
    stream.on('error', (err) => reject(err));
  });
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

  const wantsStream = typeof options.onChunk === 'function';

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      const startedAt = Date.now();
      if (wantsStream) {
        const stream = await openai.chat.completions.create({
          ...params,
          stream: true,
          stream_options: { include_usage: true },
        });
        let content = '';
        let reasoning = '';
        let usage = null;
        for await (const chunk of stream) {
          const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
          if (delta) {
            const think = delta.reasoning_content || delta.reasoning;
            if (typeof think === 'string' && think) {
              reasoning += think;
              if (options.onReasoning) options.onReasoning(think);
            }
            if (typeof delta.content === 'string' && delta.content) {
              content += delta.content;
              options.onChunk(delta.content);
            }
          }
          if (chunk.usage) usage = chunk.usage;
        }
        const answer = reasoning ? { answer: content, reasoning: reasoning.trim() } : parseThinking(content);
        return {
          ...answer,
          tokenCount: usage && usage.completion_tokens,
          tokensPerSecond: tokensPerSecondFrom(usage && usage.completion_tokens, Date.now() - startedAt),
        };
      }

      const response = await openai.chat.completions.create(params);
      const usage = response.usage;
      const message_ = response.choices[0].message || {};
      const reasoning = message_.reasoning_content || message_.reasoning;
      const answer = reasoning
        ? { answer: String(message_.content || '').trim(), reasoning: String(reasoning).trim() }
        : parseThinking(message_.content || '');
      return {
        ...answer,
        tokenCount: usage && usage.completion_tokens,
        tokensPerSecond: tokensPerSecondFrom(usage && usage.completion_tokens, Date.now() - startedAt),
      };
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to OpenAI');
      if (i === MAX_RETRIES - 1 || isPermanentError(error)) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

/**
 * A request to a custom OpenAI compatible endpoint.
 * The response is read the same way as the OpenAI one: some gateways return
 * the reasoning in "reasoning_content" and the text in "content".
 */
async function sendRequestToCustom(model, message, options = {}) {
  const client = getCustomClient(options.providerId);
  const params = {
    model,
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) params.temperature = temperature;
  // "Think off": the gateway is asked to not return a reasoning block.
  if (options.think === false) params.include_reasoning = false;

  const wantsStream = typeof options.onChunk === 'function';

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      const started = Date.now();
      if (wantsStream) {
        const stream = await client.chat.completions.create({
          ...params,
          stream: true,
          stream_options: { include_usage: true },
        });
        let content = '';
        let reasoning = '';
        let usage = null;
        for await (const chunk of stream) {
          const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
          if (delta) {
            const think = delta.reasoning_content || delta.reasoning;
            if (typeof think === 'string' && think) {
              reasoning += think;
              if (options.onReasoning) options.onReasoning(think);
            }
            if (typeof delta.content === 'string' && delta.content) {
              content += delta.content;
              options.onChunk(delta.content);
            }
          }
          if (chunk.usage) usage = chunk.usage;
        }
        const answer = reasoning ? { answer: content, reasoning: reasoning.trim() } : parseThinking(content);
        return {
          ...answer,
          tokenCount: usage && usage.completion_tokens,
          tokensPerSecond: tokensPerSecondFrom(usage && usage.completion_tokens, Date.now() - started),
        };
      }

      const response = await client.chat.completions.create(params);
      const usage = response.usage;
      const message_ = response.choices[0].message || {};
      const reasoning = message_.reasoning_content || message_.reasoning;
      const answer = reasoning
        ? { answer: String(message_.content || '').trim(), reasoning: String(reasoning).trim() }
        : parseThinking(message_.content || '');
      return {
        ...answer,
        tokenCount: usage && usage.completion_tokens,
        tokensPerSecond: tokensPerSecondFrom(usage && usage.completion_tokens, Date.now() - started),
      };
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to the custom provider');
      if (i === MAX_RETRIES - 1 || isPermanentError(error)) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

async function sendRequestToAnthropic(model, message, options = {}) {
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

  const wantsStream = typeof options.onChunk === 'function';

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      log.info({ model, promptChars: message.length }, 'Sending request to Anthropic');
      const startedAt = Date.now();

      if (wantsStream) {
        const stream = await anthropic.messages.create({ ...params, stream: true });
        let content = '';
        let reasoning = '';
        let outputTokens;
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta) {
            if (event.delta.type === 'text_delta' && event.delta.text) {
              content += event.delta.text;
              options.onChunk(event.delta.text);
            } else if (event.delta.type === 'thinking_delta' && event.delta.thinking) {
              reasoning += event.delta.thinking;
              if (options.onReasoning) options.onReasoning(event.delta.thinking);
            }
          } else if (event.type === 'message_delta' && event.usage) {
            outputTokens = event.usage.output_tokens;
          }
        }
        const answer = reasoning ? { answer: content, reasoning: reasoning.trim() } : parseThinking(content);
        return {
          ...answer,
          tokenCount: outputTokens,
          tokensPerSecond: tokensPerSecondFrom(outputTokens, Date.now() - startedAt),
        };
      }

      const response = await anthropic.messages.create(params);
      const blocks = response.content || [];
      const content = blocks.filter((c) => c.type === 'text').map((c) => c.text).join('');
      const reasoning = blocks.filter((c) => c.type === 'thinking').map((c) => c.thinking).join('');
      const usage = response.usage;
      const answer = reasoning ? { answer: content.trim(), reasoning: reasoning.trim() } : parseThinking(content);
      return {
        ...answer,
        tokenCount: usage && usage.output_tokens,
        tokensPerSecond: tokensPerSecondFrom(usage && usage.output_tokens, Date.now() - startedAt),
      };
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to Anthropic');
      if (i === MAX_RETRIES - 1 || isPermanentError(error)) throw error;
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

  const wantsStream = typeof options.onChunk === 'function';

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      log.info({ model, promptChars: message.length }, 'Sending request to Ollama');
      const startedAt = Date.now();

      if (wantsStream) {
        body.stream = true;
        const response = await axios.post(`${ollamaUrl}/api/generate`, body, {
          responseType: 'stream',
          timeout: 600000,
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
        });
        const { content, reasoning, usage } = await consumeNdjsonStream(response.data, options);
        const evalCount = usage && usage.eval_count;
        const evalMs = usage && usage.eval_duration ? usage.eval_duration / 1e6 : undefined;
        const answer = reasoning ? { answer: content, reasoning: reasoning.trim() } : parseThinking(content);
        return {
          ...answer,
          tokenCount: evalCount,
          tokensPerSecond: tokensPerSecondFrom(evalCount, evalMs) || tokensPerSecondFrom(evalCount, Date.now() - startedAt),
        };
      }

      const response = await axios.post(`${ollamaUrl}/api/generate`, body, {
        timeout: 60000, // 60 second timeout
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        }
      });

      const data = response.data || {};
      const answer = data.thinking
        ? { answer: String(data.response || '').trim(), reasoning: String(data.thinking).trim() }
        : parseThinking(data.response || '');
      const evalMs = data.eval_duration ? data.eval_duration / 1e6 : undefined;
      return {
        ...answer,
        tokenCount: data.eval_count,
        tokensPerSecond: tokensPerSecondFrom(data.eval_count, evalMs) || tokensPerSecondFrom(data.eval_count, Date.now() - startedAt),
      };
    } catch (error) {
      log.error({ attempt: i + 1, err: error.message }, 'Error sending request to Ollama');
      if (i === MAX_RETRIES - 1 || isPermanentError(error)) throw error;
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
  const wantsStream = typeof options.onChunk === 'function';
  const body = {
    model: model || 'default',
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
    stream: wantsStream,
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) body.temperature = temperature;
  if (typeof options.topP === 'number') body.top_p = options.topP;
  // Explicit thinking mode: llama.cpp forwards the flag to the chat template
  // (Qwen3 & friends switch their thinking block with it).
  if (typeof options.think === 'boolean') {
    body.chat_template_kwargs = { enable_thinking: options.think };
  }

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      log.info({ model, promptChars: message.length, stream: wantsStream }, 'Sending request to llama.cpp server');

      if (wantsStream) {
        const response = await axios.post(`${baseUrl}/v1/chat/completions`, body, {
          responseType: 'stream',
          timeout: 600000,
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        });
        const { content, reasoning, timings, usage } = await consumeSseStream(response.data, options);
        const answer = reasoning
          ? { answer: content.trim(), reasoning: reasoning.trim() }
          : parseThinking(content);
        return {
          ...answer,
          tokenCount: usage && usage.completion_tokens,
          tokensPerSecond: roundMetric(timings && timings.predicted_per_second),
        };
      }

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
      const timings = response.data && response.data.timings;
      const usage = response.data && response.data.usage;
      const metrics = {
        tokenCount: usage && usage.completion_tokens,
        tokensPerSecond: roundMetric(timings && timings.predicted_per_second),
      };
      // Handle llama.cpp server's reasoning_content field (OpenAI-compatible)
      if (typeof reasoningContent === 'string' && reasoningContent.trim()) {
        return { answer: content.trim(), reasoning: reasoningContent.trim(), ...metrics };
      }
      // Fallback: parse thinking tags from content
      return { ...parseThinking(content), ...metrics };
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
  // chat() returns { answer, reasoning, tokenCount } — the metrics are kept so
  // the UI can show the generation speed of the in-process engine as well.
  if (result && typeof result === 'object' && typeof result.answer === 'string') {
    return {
      answer: result.answer,
      reasoning: result.reasoning,
      tokenCount: result.tokenCount,
    };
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
  const prefix = String(model || '').match(/^(llamacpp|custom)\s*:\s*(.+)$/i);
  if (prefix) return prefix[1].toLowerCase();
  // An existing GGUF file is always the in-process engine — before the
  // 'custom' check, so a stale custom selection cannot send a file path to a
  // remote API.
  if (model && /\.(gguf)$/i.test(model)) return 'local';
  if (p === 'custom') return 'custom';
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
    const hit = String(m || '').match(/^(?:llamacpp|ollama|openai|anthropic|custom)\s*:\s*(.+)$/i);
    return hit ? hit[1].trim() : m;
  };

  try {
    switch (requested) {
      case 'openai':
        return await sendRequestToOpenAI(stripPrefix(model), message, options);
      case 'custom': {
        // The name of the model carries the id of the provider:
        // "custom:<providerId>:<model>".
        const { providerId, model: customModel } = parseCustomModel(model);
        return await sendRequestToCustom(customModel, message, { ...options, providerId });
      }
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
    // A model of a remote provider has no local file: the local fallback can
    // only help when the model comes from ollama or llama.cpp.
    const localFallbackPossible = provider !== 'custom' && provider !== 'openai' && provider !== 'anthropic';
    if (LOCAL_FALLBACK && localFallbackPossible) {
      log.warn({ err: err.message, requested }, 'Remote provider failed; falling back to in-process local model');
      return sendRequestToLocal(message, { ...options, modelLocalPath: model });
    }
    throw err;
  }
}
module.exports = {
  sendLLMRequest,
  parseThinking,
  consumeSseStream,
  customProviderConfig,
  customProviders,
  parseCustomModel,
  proxyAgentOptions,
  proxySettings,
  clearCustomClient,
};


