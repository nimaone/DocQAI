/**
 * JSON extraction from LLM output.
 *
 * Models wrap their JSON in prose or code fences. The parse helpers of the
 * decomposer, the verifier and the enricher all need the same "find the first
 * balanced object" scan — it lives here once.
 */

/**
 * Parse the JSON the model produced: plain, inside a code fence, or with a
 * sentence around it. Returns null when nothing parses.
 */
function parseJsonObject(text) {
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

module.exports = { parseJsonObject, extractFirstJsonObject };
