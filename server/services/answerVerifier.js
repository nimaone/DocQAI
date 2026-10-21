/**
 * Answer verification (groundedness check).
 *
 * A second, independent LLM call that reads the question, the retrieved
 * context and the generated answer, and decides whether the answer is really
 * supported by the documents. The prompt and the output shape come from the
 * LocalGPT verifier (`rag_system/agent/verifier.py`): a few-shot prompt that
 * asks for one line of JSON.
 *
 * The verdict is only meaningful with a confidence above zero: a zero means
 * the model did not return parsable JSON, and that must never be shown as
 * "the answer is not grounded".
 */

const { log } = require('../middleware/security');
const { sendLLMRequest } = require('./llmService');

const MAX_CONTEXT_CHARS = 4000;
const VERIFIER_MAX_TOKENS = 300;

const VERDICTS = ['SUPPORTED', 'NOT_SUPPORTED', 'NEEDS_CLARIFICATION'];

const VERIFIER_PROMPT = `You are an automated fact-checker. Determine whether the ANSWER is fully supported by the CONTEXT and output a single line of JSON.

# EXAMPLES

<QUERY>
What color is the sky?
</QUERY>
<CONTEXT>
During the day, the sky appears blue due to Rayleigh scattering.
</CONTEXT>
<ANSWER>
The sky is blue during the day.
</ANSWER>
<OUTPUT>
{"verdict": "SUPPORTED", "is_grounded": true, "reasoning": "The context explicitly supports that the sky is blue during the day.", "confidence_score": 100}
</OUTPUT>

<QUERY>
Where are apples and oranges grown?
</QUERY>
<CONTEXT>
Apples are grown in orchards.
</CONTEXT>
<ANSWER>
Apples are grown in orchards and oranges are grown in groves.
</ANSWER>
<OUTPUT>
{"verdict": "NOT_SUPPORTED", "is_grounded": false, "reasoning": "The context mentions orchards, but not oranges or groves.", "confidence_score": 80}
</OUTPUT>

<QUERY>
How long is the process?
</QUERY>
<CONTEXT>
The first step takes 3 days. The second step takes 5 days.
</CONTEXT>
<ANSWER>
The process takes 3 days.
</ANSWER>
<OUTPUT>
{"verdict": "NEEDS_CLARIFICATION", "is_grounded": false, "reasoning": "The answer omits the 5 days required for the second step.", "confidence_score": 70}
</OUTPUT>

# RULES

- "verdict" is one of: SUPPORTED, NOT_SUPPORTED, NEEDS_CLARIFICATION
- "is_grounded" is true only when every claim of the answer is in the CONTEXT
- "confidence_score" is an integer between 0 and 100
- "reasoning" explains the verdict in the same language as the ANSWER
- answer with the JSON object only, no text around it

# TASK

<QUERY>
"{query}"
</QUERY>
<CONTEXT>
{context}
</CONTEXT>
<ANSWER>
{answer}
</ANSWER>
<OUTPUT>
`;

/**
 * Check whether an answer is grounded in the given context.
 *
 * @param {{question:string, context:string, answer:string, provider:string, model:string}} args
 * @returns {Promise<{verdict:string, grounded:boolean, confidence:number, reasoning:string}|null>}
 *          null when the check could not run or the answer could not be parsed
 */
async function verifyAnswer({ question, context, answer, provider, model }) {
  if (!answer || !String(answer).trim()) return null;
  const prompt = buildPrompt(question, context, answer);

  let raw;
  try {
    raw = await sendLLMRequest(provider, model, prompt, {
      temperature: 0,
      maxTokens: VERIFIER_MAX_TOKENS,
      // The verdict is plain JSON: the model must not waste tokens on a
      // reasoning block.
      think: false,
    });
  } catch (error) {
    log.warn({ err: error.message }, 'Answer verification failed');
    return null;
  }

  const text = typeof raw === 'string'
    ? raw
    : (raw && typeof raw.answer === 'string' ? raw.answer : '');

  const parsed = parseVerification(text);
  if (!parsed) {
    log.warn('Answer verification returned no parsable JSON');
    return null;
  }
  return parsed;
}

function buildPrompt(question, context, answer) {
  return VERIFIER_PROMPT
    .replace('{query}', String(question || '').slice(0, 1000))
    .replace('{context}', String(context || '').slice(0, MAX_CONTEXT_CHARS))
    .replace('{answer}', String(answer || '').slice(0, 4000));
}

/**
 * Parse the JSON the model produced. The model may wrap it in a code fence or
 * add a sentence around it, so the first balanced object is used.
 */
function parseVerification(text) {
  if (!text || typeof text !== 'string') return null;
  const candidates = [text.trim()];

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());

  const firstObject = extractFirstJsonObject(text);
  if (firstObject) candidates.push(firstObject);

  for (const candidate of candidates) {
    const parsed = tryParse(candidate);
    if (parsed) return parsed;
  }
  return null;
}

function tryParse(candidate) {
  let data;
  try {
    data = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const rawVerdict = String(data.verdict || '').toUpperCase();
  const verdict = VERDICTS.includes(rawVerdict) ? rawVerdict : 'NOT_SUPPORTED';
  const confidence = clampConfidence(data.confidence_score);

  // A zero confidence means the model did not really judge anything.
  if (confidence <= 0) return null;

  const grounded = typeof data.is_grounded === 'boolean'
    ? data.is_grounded
    : verdict === 'SUPPORTED';

  return {
    verdict,
    grounded,
    confidence,
    reasoning: typeof data.reasoning === 'string' ? data.reasoning.trim() : '',
  };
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

function clampConfidence(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

module.exports = { verifyAnswer, parseVerification, VERIFIER_PROMPT, MAX_CONTEXT_CHARS };
