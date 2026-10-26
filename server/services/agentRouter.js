/**
 * The adaptive router of the agentic loop (roadmap 4.5).
 *
 * The 2026 evidence is unambiguous on two things: the agentic loop is
 * 1.5-3.6x more expensive than the static pipeline, and its logic pays off
 * best for ROUTING and query rewriting — not for every question. The router
 * therefore sends only the questions that plausibly need multi-step
 * retrieval into the loop and leaves the rest to the static hybrid pipeline
 * (biasing static: a complex question missed by the router costs nothing —
 * the static pipeline answers it as well as it ever did — while a simple
 * question routed into the loop costs latency).
 *
 * Two gates, in order, ZERO extra model calls:
 *   1. lexical signals (comparison words, several question marks, length) —
 *      free and instant;
 *   2. the query decomposer, when settings.queryDecomposition is on: the
 *      static pipeline would run it for this question anyway, so its
 *      `requires_decomposition` verdict is reused as the router decision.
 *      The result is returned to the caller either way — the static path
 *      consumes it instead of asking the model a second time.
 *
 * settings.agenticRouting: 'adaptive' (default) | 'always' (every RAG
 * question enters the loop — the pre-router behaviour, kept for A/B).
 */

const { decomposeQuery } = require('./queryDecomposer');
const { resolveProvider } = require('./promptBuilder');
const { log } = require('../middleware/security');

/** Explicitly two-sided questions: the strongest lexical signal. */
const COMPARISON_WORDS = [
  'تفاوت', 'مقایسه', 'مقایسه‌ای', 'کدام بهتر', 'فرق',
  'difference', 'differences', 'compare', 'comparison', 'versus', ' vs ',
];

/** Longer than this, a question usually carries more than one information need. */
const MAX_SIMPLE_CHARS = 120;

/**
 * Free lexical check. Conservative on purpose: only POSITIVE signals route
 * into the loop; everything else stays eligible for the decomposer gate.
 */
function lexicalComplexity(question) {
  const text = ` ${String(question || '').toLowerCase()} `;

  const comparison = COMPARISON_WORDS.find((w) => text.includes(w));
  if (comparison) return { complex: true, signal: 'comparison' };

  // Two or more question marks: several questions typed as one.
  const marks = (String(question || '').match(/[؟?]/g) || []).length;
  if (marks >= 2) return { complex: true, signal: 'multi-question' };

  if (String(question || '').trim().length > MAX_SIMPLE_CHARS) {
    return { complex: true, signal: 'length' };
  }
  return { complex: false, signal: '' };
}

/**
 * Decide whether this question enters the agentic loop.
 *
 * @param {{question:string, history?:Array, settings:object}} args
 * @returns {Promise<{use:boolean, reason:string, decomposition:object|null}>}
 *          `decomposition` is the decomposer result when it ran (the caller
 *          feeds it to the static pipeline so no second call happens), and
 *          null otherwise.
 */
async function routeQuery({ question, history = [], settings }) {
  if ((settings.agenticRouting || 'adaptive') === 'always') {
    return { use: true, reason: 'always', decomposition: null };
  }

  const lexical = lexicalComplexity(question);
  if (lexical.complex) {
    return { use: true, reason: `lexical:${lexical.signal}`, decomposition: null };
  }

  // Piggyback: the decomposer call is only made when the static pipeline
  // would have made it anyway (the setting is on). Its verdict routes the
  // question and its sub-queries serve whichever path wins.
  if (settings.queryDecomposition) {
    try {
      const { provider, model } = resolveProvider(settings);
      const decomposition = await decomposeQuery({ question, history, provider, model });
      if (decomposition.requiresDecomposition) {
        return { use: true, reason: 'decomposer', decomposition };
      }
      return { use: false, reason: 'decomposer:single-need', decomposition };
    } catch (e) {
      log.warn({ err: e.message }, 'Router decomposer call failed, staying static');
      return { use: false, reason: 'simple', decomposition: null };
    }
  }

  return { use: false, reason: 'simple', decomposition: null };
}

module.exports = { routeQuery, lexicalComplexity, COMPARISON_WORDS, MAX_SIMPLE_CHARS };
