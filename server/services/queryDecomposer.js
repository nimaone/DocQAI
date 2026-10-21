/**
 * Query decomposition for the retrieval.
 *
 * A complex question is broken into standalone sub-questions: every one of
 * them is embedded and retrieved on its own, and the rankings are fused. A
 * single embedding of a multi-part question smears the similarity of all its
 * parts together, so the best chunk for each part never surfaces.
 *
 * The same pass resolves the references of a follow-up question ("and its
 * cost?") into a self-contained question, using the last turns of the
 * conversation.
 *
 * The prompt and the output shape come from the LocalGPT decomposer
 * (`rag_system/retrieval/query_transformer.py`).
 */

const { log } = require('../middleware/security');
const { sendLLMRequest } = require('./llmService');

const MAX_SUB_QUERIES = 10;
const MAX_HISTORY_TURNS = 5;
const DECOMPOSER_MAX_TOKENS = 400;

const DECOMPOSER_PROMPT = `You are an expert at query decomposition for a Retrieval-Augmented Generation (RAG) system.

Return one JSON object and nothing else:
{
  "requires_decomposition": <bool>,
  "reasoning": "<string, at most 50 words>",
  "resolved_query": "<string>",
  "sub_queries": ["<string>"]
}

# CONTEXT RESOLUTION (do this first)

You receive the current user message and the most recent user turns. If the
message contains a pronoun, an ellipsis or a shorthand that can be linked
unambiguously to something in the history, rewrite it into a fully
self-contained question and put the result in "resolved_query". Otherwise copy
the message unchanged.

# WHEN IS DECOMPOSITION REQUIRED?

- MULTI-PART questions joined by "and", "or", "also", commas
- COMPARATIVE or SUPERLATIVE questions (two or more entities)
- TEMPORAL or SEQUENTIAL questions (changes over time)
- ENUMERATIONS (pros, cons, costs, effects)
- ENTITY-SET COMPARISONS (A, B, C ...)

# WHEN IS DECOMPOSITION NOT REQUIRED?

- A single, factual information need
- Ambiguous queries that need a clarification instead of a split

# OUTPUT RULES

1. Decide with "resolved_query", not with the raw message.
2. If "requires_decomposition" is false, "sub_queries" must contain exactly
   "resolved_query".
3. Otherwise produce 2-10 self-contained questions, without pronouns.
4. Keep the language of the question.

# EXAMPLES

Input:
{"query": "What is their revenue?", "chat_history": "What is the email address of the computer vision consultants?"}
Output:
{"requires_decomposition": false, "reasoning": "The pronoun was resolved, one information need.", "resolved_query": "What is the revenue of the computer vision consultants?", "sub_queries": ["What is the revenue of the computer vision consultants?"]}

Input:
{"query": "How did Nvidia's 2024 revenue compare with 2023?", "chat_history": ""}
Output:
{"requires_decomposition": true, "reasoning": "The revenue of two separate years is needed before the comparison.", "resolved_query": "How did Nvidia's 2024 revenue compare with 2023?", "sub_queries": ["What was Nvidia's revenue in 2024?", "What was Nvidia's revenue in 2023?"]}

Input:
{"query": "List the pros, cons and the estimated cost of a vector database.", "chat_history": ""}
Output:
{"requires_decomposition": true, "reasoning": "Three distinct information needs: pros, cons, cost.", "resolved_query": "List the pros, cons and the estimated cost of a vector database.", "sub_queries": ["What are the pros of a vector database?", "What are the cons of a vector database?", "What is the estimated cost of a vector database?"]}

# NOW PROCESS

Input payload:

`;

const DECOMPOSER_EXAMPLE = `{"verdict": "x"}`;

/**
 * Split a question into the queries used for the retrieval.
 *
 * @param {{question:string, history?:Array<{type:string,content:string}>, provider:string, model:string}} args
 * @returns {Promise<{resolvedQuery:string, subQueries:string[], requiresDecomposition:boolean, reasoning:string}>}
 *          the original question when the model could not be asked or answered
 */
async function decomposeQuery({ question, history, provider, model }) {
  const original = String(question || '').trim();
  if (!original) return { resolvedQuery: '', subQueries: [], requiresDecomposition: false, reasoning: '' };

  const prompt = buildPrompt(original, history);

  let raw;
  try {
    raw = await sendLLMRequest(provider, model, prompt, {
      temperature: 0,
      maxTokens: DECOMPOSER_MAX_TOKENS,
      // The answer is plain JSON: no reasoning block needed.
      think: false,
    });
  } catch (error) {
    log.warn({ err: error.message }, 'Query decomposition failed');
    return { resolvedQuery: original, subQueries: [original], requiresDecomposition: false, reasoning: '' };
  }

  const text = typeof raw === 'string' ? raw : (raw && typeof raw.answer === 'string' ? raw.answer : '');
  const parsed = parseDecomposition(text);
  if (!parsed) {
    log.warn('Query decomposition returned no parsable JSON');
    return { resolvedQuery: original, subQueries: [original], requiresDecomposition: false, reasoning: '' };
  }

  const resolvedQuery = String(parsed.resolved_query || '').trim() || original;
  let subQueries = Array.isArray(parsed.sub_queries)
    ? parsed.sub_queries.map(q => String(q || '').trim()).filter(Boolean)
    : [];

  // A decomposition that produced nothing falls back to the resolved query.
  if (subQueries.length === 0) subQueries = [resolvedQuery];

  // Deduplicate, keeping the order.
  subQueries = [...new Set(subQueries)].slice(0, MAX_SUB_QUERIES);

  // The model decided "no decomposition": only the resolved query is used.
  if (parsed.requires_decomposition === false) {
    subQueries = [resolvedQuery];
  }

  return {
    resolvedQuery,
    subQueries,
    requiresDecomposition: parsed.requires_decomposition === true && subQueries.length > 1,
    reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning.trim() : '',
  };
}

function buildPrompt(question, history) {
  const turns = Array.isArray(history) ? history.slice(-MAX_HISTORY_TURNS) : [];
  const snippets = turns
    .filter(turn => turn && turn.type === 'user' && typeof turn.content === 'string' && turn.content.trim())
    .map(turn => turn.content.trim());
  const payload = JSON.stringify({ query: question, chat_history: snippets.join(' | ') }, null, 2);
  return DECOMPOSER_PROMPT + payload;
}

/**
 * Parse the JSON the model produced: plain, inside a code fence, or with a
 * sentence around it.
 */
function parseDecomposition(text) {
  if (!text || typeof text !== 'string') return null;
  const candidates = [text.trim()];

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());

  const firstObject = extractFirstJsonObject(text);
  if (firstObject) candidates.push(firstObject);

  for (const candidate of candidates) {
    try {
      const data = JSON.parse(candidate);
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch {
      // try the next candidate
    }
  }
  return null;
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

module.exports = { decomposeQuery, parseDecomposition, DECOMPOSER_PROMPT, DECOMPOSER_EXAMPLE, MAX_SUB_QUERIES };
