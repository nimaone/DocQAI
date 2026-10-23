const { log } = require('../middleware/security');
const { sendLLMRequest } = require('./llmService');

/**
 * Contextual enrichment of the chunks (roadmap 1.4, Anthropic-style
 * "contextual retrieval").
 *
 * An embedded chunk is a disembodied fragment: the vector of «او در ۱۳۷۸
 * فارغ‌التحصیل شد» carries no trace of WHO graduated. A short LLM-written
 * context sentence is therefore prepended to the chunk before embedding —
 * «معرفی اعضای تیم در سند X: سال و رشتهٔ فارغ‌التحصیلی کاووه» — so the
 * vector becomes findable by questions that never use the chunk's own words.
 *
 * Scope, deliberately narrow:
 * - only the EMBEDDING changes (context + '\n\n' + chunk is embedded);
 *   the stored content, the BM25 tokens, the prompt and the citations all
 *   keep the bare chunk — the context is saved in chunk.metadata.context;
 * - ingestion-time only: query latency and quota are untouched, but an old
 *   document needs a reprocess to pick the contexts up;
 * - batched (8 chunks per call, one JSON answer) to respect the free-tier
 *   request budgets;
 * - a failing model never breaks the pipeline: those chunks are embedded
 *   without a context, exactly as before.
 */

const BATCH_SIZE = parseInt(process.env.CONTEXTUAL_ENRICHMENT_BATCH || '8', 10);
const PREVIEW_CHARS = 600;
const MAX_CONTEXT_WORDS = 30;

const ENRICHER_PROMPT = `You situate document chunks for a Retrieval-Augmented Generation (RAG) index.

For every numbered chunk, write ONE short context sentence (at most ${MAX_CONTEXT_WORDS} words)
that names the document the chunk belongs to and what the chunk is about, so the sentence
alone makes the chunk findable by a question that uses none of the chunk's own words.

Rules:
1. Return one JSON object and nothing else: {"contexts": ["<context of chunk 1>", "<context of chunk 2>", ...]}
2. Exactly one string per input chunk, same order, same count.
3. Write each context in the language of its chunk.
4. Mention the document title and the subject of the chunk; never invent facts the chunk does not imply.
5. No preamble, no markdown fence.

# EXAMPLE

Document: "Team Handbook"
Chunks:
1. "Sara joined in 2019 and leads the design guild."
2. "The office closes at 6pm."

Output:
{"contexts": ["A member introduction of the Team Handbook: Sara, her start year and her role in the design guild.", "An office rule of the Team Handbook: the daily closing time of the office."]}

# NOW PROCESS

Input payload:

`;

/**
 * @param {{documentName:string, chunks:string[], provider:string, model:string,
 *          onProgress?:(done:number,total:number)=>void}} args
 * @returns {Promise<string[]>} one context per chunk ('' when there is none)
 */
async function enrichChunks({ documentName, chunks, provider, model, onProgress }) {
  const total = chunks.length;
  const contexts = new Array(total).fill('');
  if (!total) return contexts;

  let done = 0;
  for (let start = 0; start < total; start += BATCH_SIZE) {
    const batch = chunks.slice(start, start + BATCH_SIZE);
    try {
      const raw = await sendLLMRequest(provider, model, buildPrompt(documentName, batch), {
        temperature: 0,
        maxTokens: Math.min(3000, 120 + batch.length * 90),
        // Plain JSON: no reasoning block needed.
        think: false,
      });
      const text = typeof raw === 'string' ? raw : (raw && typeof raw.answer === 'string' ? raw.answer : '');
      const parsed = parseContexts(text, batch.length);
      if (parsed) {
        for (let i = 0; i < batch.length; i++) contexts[start + i] = parsed[i];
      } else {
        log.warn({ batch: batch.length }, 'Contextual enrichment returned no parsable JSON');
      }
    } catch (error) {
      // One unreachable model must not stop the document: these chunks are
      // embedded without a context, like before the feature existed.
      log.warn({ err: error.message }, 'Contextual enrichment failed for a batch');
    }
    done += batch.length;
    if (onProgress) {
      try { onProgress(done, total); } catch { /* progress must not break the pipeline */ }
    }
  }
  return contexts;
}

function buildPrompt(documentName, batch) {
  const listed = batch
    .map((content, i) => `${i + 1}. ${JSON.stringify(String(content || '').slice(0, PREVIEW_CHARS))}`)
    .join('\n');
  return `${ENRICHER_PROMPT}Document: ${JSON.stringify(String(documentName || '').slice(0, 200))}\nChunks:\n${listed}`;
}

/**
 * Parse the model's answer: {"contexts": [...]}. Plain, fenced, or wrapped in
 * a sentence — the array is padded/truncated to the expected count so the
 * alignment with the chunks can never slip.
 * @returns {string[]|null}
 */
function parseContexts(text, expectedCount) {
  if (!text || typeof text !== 'string') return null;
  const candidates = [text.trim()];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const first = extractFirstJsonObject(text);
  if (first) candidates.push(first);

  for (const candidate of candidates) {
    try {
      const data = JSON.parse(candidate);
      if (data && typeof data === 'object' && Array.isArray(data.contexts)) {
        return align(data.contexts, expectedCount);
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/** One clean string per chunk: trim, drop non-strings, pad, truncate. */
function align(list, expectedCount) {
  const out = new Array(expectedCount).fill('');
  for (let i = 0; i < expectedCount; i++) {
    const value = list[i];
    if (typeof value === 'string' && value.trim()) out[i] = value.trim();
  }
  return out;
}

/** The first balanced {...} block of a text. */
function extractFirstJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

module.exports = { enrichChunks, parseContexts, buildPrompt, BATCH_SIZE };
