/**
 * Pure helpers of the hybrid retrieval pipeline.
 *
 * Everything here is a function of its arguments: no settings, no database,
 * no LLM. That keeps the ranking math (BM25, RRF fusion, cosine, the
 * neighbour expansion) unit-testable on its own — the chatService wires them
 * into the live pipeline.
 */

const { stemToken, isSuffixParticle } = require('./faStemmer');

// Retrieval tuning constants
const RRF_K = 60; // Reciprocal Rank Fusion constant
const BM25_K1 = 1.2; // BM25 term saturation (how fast a repeated term stops adding)
const BM25_B = 0.75; // BM25 length normalization (0 = ignore length, 1 = full)
const MIN_TOP_K = 1;
const MAX_TOP_K = 20;
// How deep the vec-index KNN goes per (query x document). RRF reads relative
// ranks only, so 100 neighbours are more than the fusion can feel.
const VEC_DENSE_DEPTH = parseInt(process.env.VEC_DENSE_DEPTH || '100', 10);

/**
 * Okapi BM25 keyword ranking over the candidate chunks.
 *
 * The previous implementation was a plain TF-overlap ratio: every query term
 * counted the same, so a word that appears in almost every chunk ("فارسی")
 * weighed as much as a rare, discriminating one. BM25 adds the IDF factor, so
 * common terms get damped and the rare terms decide the ranking.
 *
 * @param {string} question
 * @param {Array<object>} chunks candidate chunks; the corpus is the chunk set
 * @param {{stem?:boolean}} [options] `stem` runs the light Persian stemmer
 * @returns {Array<object>} matching chunks, `relevance` normalized to 0..1
 */
function keywordSearch(question, chunks, options = {}) {
  const qTerms = [...new Set(tokenize(question, options))];
  if (qTerms.length === 0 || !Array.isArray(chunks) || chunks.length === 0) return [];

  // One pass over the corpus: term frequencies and token count per chunk.
  const stats = chunks.map(chunk => {
    const terms = tokenize(chunk.content, options);
    const tf = new Map();
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
    return { chunk, tf, len: terms.length };
  });

  const N = stats.length;
  const avgdl = stats.reduce((sum, s) => sum + s.len, 0) / N || 1;

  // Document frequency of every query term inside the corpus.
  const df = new Map();
  for (const t of qTerms) {
    let count = 0;
    for (const s of stats) if (s.tf.has(t)) count++;
    df.set(t, count);
  }

  const scored = [];
  for (const s of stats) {
    let score = 0;
    for (const t of qTerms) {
      const f = s.tf.get(t);
      if (!f) continue;
      const n = df.get(t);
      // Lucene-style IDF: always positive, so common terms damp but never invert.
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const norm = BM25_K1 * (1 - BM25_B + (BM25_B * s.len) / avgdl);
      score += idf * ((f * (BM25_K1 + 1)) / (f + norm));
    }
    if (score > 0) scored.push({ chunk: s.chunk, score });
  }
  if (scored.length === 0) return [];

  // Normalize to 0..1: the score doubles as the displayed relevance.
  const max = scored.reduce((m, s) => (s.score > m ? s.score : m), 0);
  return scored
    .map(s => ({ ...s.chunk, relevance: max > 0 ? s.score / max : 0 }))
    .sort((a, b) => (b.relevance - a.relevance) || (a.chunkIndex - b.chunkIndex));
}

/**
 * Attach the neighbouring chunks of the same document to every source.
 *
 * A chunk that stops in the middle of a sentence cannot be answered from: the
 * fact is often in the next chunk. The neighbours are appended to the content
 * of the source (and kept apart in `neighbours`), so the model sees the whole
 * passage. The ranking and the number of sources do not change.
 *
 * @param {Array<object>} sources the ranked sources
 * @param {Array<object>} chunks every chunk of the searched documents
 * @param {number} window how many chunks on each side
 * @returns {Array<object>} the sources with the expanded context
 */
function expandWithNeighbours(sources, chunks, window = 1) {
  if (!Array.isArray(sources) || sources.length === 0) return sources;
  const size = clampInt(window, 0, 3);
  if (size === 0) return sources;

  // index the chunks by document and chunk index
  const byDocument = new Map();
  for (const chunk of chunks) {
    if (!byDocument.has(chunk.documentId)) byDocument.set(chunk.documentId, new Map());
    byDocument.get(chunk.documentId).set(chunk.chunkIndex, chunk);
  }

  return sources.map(source => {
    const index = byDocument.get(source.documentId);
    if (!index) return source;
    const neighbours = [];
    for (let offset = 1; offset <= size; offset++) {
      const before = index.get(source.chunkIndex - offset);
      const after = index.get(source.chunkIndex + offset);
      if (before) neighbours.push(before);
      if (after) neighbours.push(after);
    }
    if (neighbours.length === 0) return source;
    return {
      ...source,
      neighbours: neighbours.map(n => ({
        chunkIndex: n.chunkIndex,
        content: n.content,
      })),
      expandedContent: neighbours.map(n => n.content).join('\n\n') + '\n\n' + source.content,
    };
  });
}

/**
 * Reciprocal Rank Fusion of dense + keyword rankings.
 */
function rrfFuse(denseRanked, keywordRanked, k = RRF_K) {
  const fused = new Map();
  const addList = (list) => {
    list.forEach((c, rank) => {
      const entry = fused.get(c.id) || { chunk: c, score: 0 };
      entry.score += 1 / (k + rank + 1);
      // keep dense relevance for display whenever available
      if (Number.isFinite(c.relevance) && !Number.isFinite(entry.chunk.relevance)) {
        entry.chunk = { ...entry.chunk, relevance: c.relevance };
      }
      fused.set(c.id, entry);
    });
  };
  addList(denseRanked);
  addList(keywordRanked);

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ chunk, score }) => ({ ...chunk, retrievalScore: round4(score) }));
}

/**
 * Fuse the rankings of several queries (the sub-questions of a decomposed
 * question) with RRF. The relevance shown to the user is the best semantic
 * score of the chunk over all the queries.
 */
function mergeQueryRankings(perQuery, k = RRF_K) {
  const fused = new Map();
  for (const { fused: list } of perQuery) {
    list.forEach((c, rank) => {
      const entry = fused.get(c.id) || { chunk: c, score: 0 };
      entry.score += 1 / (k + rank + 1);
      fused.set(c.id, entry);
    });
  }

  // The best dense score of every chunk over all the queries.
  const best = new Map();
  for (const { dense, keyword } of perQuery) {
    for (const c of dense) {
      const current = best.get(c.id);
      if (!current || c.relevance > (current.dense ?? -Infinity)) {
        best.set(c.id, { ...current, dense: c.relevance });
      }
    }
    for (const c of keyword) {
      const current = best.get(c.id) || {};
      if (current.dense === undefined) {
        current.bm25 = Math.max(current.bm25 || 0, c.relevance);
        best.set(c.id, current);
      }
    }
  }

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ chunk, score }) => {
      const scores = best.get(chunk.id) || {};
      const relevance = scores.dense !== undefined ? scores.dense : (scores.bm25 ?? chunk.relevance ?? 0);
      return { ...chunk, relevance, retrievalScore: round4(score) };
    });
}

/** Dot product; embeddings from the service are L2-normalized so this is cosine. */
function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return NaN;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * Arabic letter variants that Persian documents often mix in, folded to their
 * Persian equivalent so a query matches a document written in the other form.
 */
const CHAR_FOLD = new Map([
  ['ي', 'ی'], // ARABIC YEH      -> FARSI YEH
  ['ى', 'ی'], // ALEF MAKSURA    -> FARSI YEH
  ['ك', 'ک'], // ARABIC KAF      -> KEHEH
  ['ة', 'ه'], // TEH MARBUTA     -> HEH
  ['ـ', ''], // TATWEEL          -> removed
]);

/** Unicode-aware tokenizer: keeps Persian/Arabic/Latin tokens, drops 1-char noise.
 * With `stem` on, the Persian light stemmer conflates the word forms of the
 * query and the chunks (کتاب / کتاب‌ها / کتابها → کتاب). */
function tokenize(text, options = {}) {
  if (!text) return [];
  const matches = foldText(text).toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!matches) return [];
  const tokens = matches.filter(t => t.length > 1);
  if (!options.stem) return tokens;
  return tokens
    .filter(t => !isSuffixParticle(t))
    .map(t => stemToken(t));
}

/** Fold Arabic-Indic digits to ASCII and unify Arabic/Persian letter forms. */
function foldText(text) {
  return text
    .replace(/[٠-٩]/g, d => String.fromCharCode(d.charCodeAt(0) - 0x0660))
    .replace(/[يىكةـ]/g, ch => CHAR_FOLD.get(ch) ?? ch);
}

function clampInt(v, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function clampFloat(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function round2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function round4(n) {
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
}

module.exports = {
  RRF_K, BM25_K1, BM25_B, MIN_TOP_K, MAX_TOP_K, VEC_DENSE_DEPTH,
  CHAR_FOLD,
  tokenize, foldText, keywordSearch, expandWithNeighbours,
  rrfFuse, mergeQueryRankings, cosineSimilarity,
  clampInt, clampFloat, round2, round4,
};
