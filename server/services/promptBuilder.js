/**
 * Shared helpers of the chat pipeline: settings access, provider resolution,
 * prompt construction and LLM-result normalization.
 *
 * Split out of chatService so the prompt text and the provider rules can be
 * read (and tested) without the retrieval pipeline around them.
 */

const MAX_HISTORY_MESSAGES = 6; // conversation turns passed to the LLM
const MAX_CONTEXT_CHARS = 6000; // cap on context sent to the LLM

function safeSettings() {
  try {
    // Lazy: the settings module pulls half of the app with it.
    const { getSettings } = require('../routes/settingsRoutes');
    return getSettings() || {};
  } catch {
    return {};
  }
}

/** Is the semantic cache turned on? */
function cacheEnabled(settings) {
  return settings.semanticCacheEnabled !== false;
}

/** Cosine similarity two questions must reach to share an answer. */
function cacheThreshold(settings) {
  const value = Number(settings.semanticCacheThreshold);
  if (!Number.isFinite(value)) return 0.95;
  return Math.min(1, Math.max(0, value));
}

/** How long a cached answer stays valid. */
function cacheTtlMs(settings) {
  const minutes = Number(settings.semanticCacheTtlMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return 30 * 60 * 1000;
  return minutes * 60 * 1000;
}

/**
 * Generation speed: the provider value when available, otherwise derived from
 * the token count and the measured duration.
 */
function deriveSpeed(tokensPerSecond, tokenCount, responseTime) {
  if (tokensPerSecond) return tokensPerSecond;
  if (tokenCount && responseTime > 0) {
    const derived = (Number(tokenCount) / responseTime) * 1000;
    if (Number.isFinite(derived) && derived > 0) return Math.round(derived * 10) / 10;
  }
  return tokensPerSecond;
}

/**
 * Resolve { provider, model } from settings.
 * Supports explicit `llmProvider` ('auto' | 'local' | 'llamacpp' | 'ollama' |
 * 'openai' | 'anthropic') and the "provider:model" prefix syntax, e.g.
 * "openai:gpt-4o-mini" or "llamacpp:qwen3-8b".
 */
function resolveProvider(settings) {
  let raw = (settings.modelName || 'llama3.1').trim();
  let provider = (settings.llmProvider || 'auto').toLowerCase();
  // The "custom:" prefix of the active model is more specific than the
  // customModelName setting.
  let customFromPrefix = false;
  // llama.cpp remote models are stored as "llamacpp:<name>" and the custom
  // (OpenAI compatible) models as "custom:<name>"
  if (raw.toLowerCase().startsWith('llamacpp:')) {
    provider = 'llamacpp';
    raw = raw.slice('llamacpp:'.length).trim() || raw;
  }
  if (raw.toLowerCase().startsWith('custom:')) {
    provider = 'custom';
    raw = raw.slice('custom:'.length).trim() || raw;
    customFromPrefix = true;
  }
  if (provider === 'llamacpp') {
    let remote = raw && !/\.gguf$/i.test(raw)
      ? raw
      : ((settings.llamaCppModel || '').trim() || 'default');
    // External llama.cpp server uses model names/aliases, not local GGUF file paths
    if (/\.gguf$/i.test(remote)) remote = 'default';
    return { provider, model: remote };
  }
  if (provider === 'custom') {
    // A bare .gguf path as the model name is the in-process engine, whatever
    // the provider setting says (a stale "custom" selection must not send a
    // file path to the remote API). A model behind a "custom:<id>:<model>"
    // prefix keeps its provider, even when its id ends in ".gguf".
    if (!customFromPrefix && /\.gguf$/i.test(raw)) return { provider: 'local', model: raw };
    if (customFromPrefix) {
      // "custom:<providerId>:<model>": the whole name is passed on, so the
      // provider of the model is known.
      return { provider, model: `custom:${raw}` };
    }
    // No prefix: the first model of the active provider is used.
    const list = Array.isArray(settings.customProviders) ? settings.customProviders : [];
    const active = list.find(p => p.id === settings.activeCustomProviderId) || list[0];
    const model = active ? `custom:${active.id}:${(active.models || [])[0] || 'default'}` : 'custom:default';
    return { provider, model };
  }

  const prefixMatch = raw.match(/^(ollama|openai|anthropic|custom)\s*:\s*(.+)$/i);
  if (prefixMatch) {
    provider = prefixMatch[1].toLowerCase();
    raw = prefixMatch[2].trim();
  }

  if (provider === 'auto') {
    const m = raw.toLowerCase();
    if (m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('o3') || m.includes('openai')) provider = 'openai';
    else if (m.includes('claude')) provider = 'anthropic';
    else provider = 'ollama';
  }

  return { provider, model: raw };
}

function buildRagPrompt(question, sources, history) {
  const settings = safeSettings();
  const promptKeys = Array.from(new Set(['systemPromptRag', 'systemPrompt', ...Object.keys(settings || {}).filter(k => /prompt/i.test(k))]));
  const firstPromptKey = promptKeys.find(k => typeof settings[k] === 'string' && settings[k].trim());
  const systemPrompt = firstPromptKey ? settings[firstPromptKey]
    : `شما یک دستیار هوشمند هستید که پاسخ‌ها را صرفاً با استفاده از محتوای اسناد ارائه‌شده می‌دهید.
قوانین:
- پاسخ را به همان زبان سوال بدهید.
- پاسخ را صرفاً بر اساس محتوای داده شده (Context) بنویسید. اگر پاسخ در اسناد موجود نباشد، صریحاً بگویید.
- منابع مورد استفاده را با نشانه‌هایی مثل [منبع ۱]، [منبع ۲] ارجاع دهید.`;
  const historyText = formatHistory(history);
  // The expanded content (the chunk with its neighbours) is used when the
  // context expansion is on; the chunk itself otherwise. A web result carries
  // its url next to the title so the model can cite the page.
  const contextText = truncateContext(
    sources.map((s, i) => {
      const url = s.url ? ` (${s.url})` : '';
      return `[Source ${i + 1} — ${s.documentName}]${url}\n${s.expandedContent || s.content}`;
    }).join('\n\n')
  );
  // Said only when the context really holds live results: a web page can be
  // newer than the documents, and the model has to attribute it.
  const webNote = sources.some(s => s.sourceType === 'web')
    ? '\nSome sources were fetched live from the web: they may be newer than the documents. Cite them by url.\n'
    : '';

  return `${systemPrompt}
${webNote}${historyText ? `\nConversation history (for follow-up context only, not as factual source):\n${historyText}\n` : ''}
Context:
${contextText}

${languageInstruction(question)}
Question: ${question}

Answer:`;
}

/**
 * The language of the answer.
 *
 * The system prompt is written in Persian, and a model that reads a Persian
 * prompt tends to answer in Persian even when the question is in English. The
 * rule is therefore repeated right before the question, in the language of the
 * question itself.
 */
function languageInstruction(question) {
  const isPersian = /[؀-ۿ]/.test(String(question || ''));
  return isPersian
    ? 'زبان پاسخ: دقیقاً همان زبانی که پرسش با آن نوشته شده است.'
    : 'Answer language: exactly the language the question is written in.';
}

function buildPlainPrompt(question, history) {
  const settings = safeSettings();
  const promptKeys = Array.from(new Set(['systemPromptNonRag', 'systemPrompt', ...Object.keys(settings || {}).filter(k => /prompt/i.test(k))]));
  const firstPromptKey = promptKeys.find(k => typeof settings[k] === 'string' && settings[k].trim());
  const systemPrompt = firstPromptKey ? settings[firstPromptKey]
    : 'شما یک دستیار هوشمند و مفید هستید. به بهترین توان خود به سوالات پاسخ دهید:';
  const historyText = formatHistory(history);
  return `${systemPrompt}
${historyText ? `Conversation history:\n${historyText}\n\n` : ''}
Question: ${question}

Answer:`;
}

function formatHistory(history) {
  if (!Array.isArray(history) || history.length === 0) return '';
  return history
    .slice(-MAX_HISTORY_MESSAGES)
    .filter(m => m && typeof m.content === 'string' && m.content.trim())
    .map(m => `${m.type === 'user' ? 'User' : 'Assistant'}: ${m.content.trim().slice(0, 1000)}`)
    .join('\n');
}

function truncateContext(text) {
  if (text.length <= MAX_CONTEXT_CHARS) return text;
  return text.slice(0, MAX_CONTEXT_CHARS) + '\n... [context truncated]';
}

/**
 * Normalize an LLM result to { answer, reasoning }.
 * Local engine returns { answer, reasoning } for non-streaming thinking calls,
 * a boxed String with .reasoning for some paths, or a plain string otherwise.
 */
function splitReasoning(raw) {
  if (raw && typeof raw === 'object' && typeof raw.answer === 'string') {
    return {
      answer: raw.answer,
      reasoning: raw.reasoning || undefined,
      tokenCount: raw.tokenCount,
      tokensPerSecond: raw.tokensPerSecond,
    };
  }
  const answer = String(raw == null ? '' : raw);
  const reasoning = raw && typeof raw.reasoning === 'string' && raw.reasoning.trim()
    ? raw.reasoning.trim()
    : undefined;
  return { answer, reasoning };
}

/** Honest degraded answer: no invented content, just the retrieved excerpts. */
function buildDegradedRagAnswer(question, sources, error) {
  const excerpts = sources
    .slice(0, 3)
    .map((s, i) => `[Source ${i + 1} — ${s.documentName}]: ${s.content.substring(0, 300)}...`)
    .join('\n\n');
  return `The language model is currently unavailable (${error.message || 'connection failed'}), so I cannot compose a full answer. ` +
    `However, here are the most relevant excerpts from your documents regarding "${question}":\n\n${excerpts}`;
}

module.exports = {
  MAX_HISTORY_MESSAGES, MAX_CONTEXT_CHARS,
  safeSettings, cacheEnabled, cacheThreshold, cacheTtlMs, deriveSpeed,
  resolveProvider,
  buildRagPrompt, buildPlainPrompt, formatHistory, languageInstruction,
  truncateContext, splitReasoning, buildDegradedRagAnswer,
};
