const axios = require('axios');
const { log } = require('../middleware/security');

/**
 * Cross-encoder reranking for the hybrid retrieval.
 *
 * BM25 + dense + RRF order the candidates, but a cross-encoder that reads the
 * question AND the chunk together judges relevance better than either signal
 * alone — this is where the multi-hop and comparative questions were weakest
 * (nDCG@5 0.612 / 0.564 in the golden set).
 *
 * The model runs behind a llama.cpp server: start it with a reranking GGUF
 * (bge-reranker-v2-m3 is multilingual, Persian included) on its own port:
 *
 *   llama-server -m bge-reranker-v2-m3-Q8_0.gguf --port 8081 --reranking
 *
 * It then speaks the Cohere-style /v1/rerank endpoint:
 *   POST /v1/rerank { model, query, documents, top_n }
 *   -> { results: [{ index, relevance_score }, ...] } (best first)
 *
 * Configuration lives in the settings (rerankEnabled / rerankUrl /
 * rerankModel). The service is opt-in and failure-tolerant: a request that
 * fails leaves the RRF order in place (see chatService).
 */

const DEFAULT_URL = 'http://127.0.0.1:8081';
const DEFAULT_MODEL = 'bge-reranker-v2-m3';
const TIMEOUT_MS = Number(process.env.RERANK_TIMEOUT_MS) || 30000;
// A reranker scores a pair (question, document); huge documents only cost
// time. The chunks are ~1000 chars, so this cap almost never bites.
const MAX_DOC_CHARS = Number(process.env.RERANK_DOC_MAX_CHARS) || 6000;
// "v1/rerank" first; an older llama.cpp only knows "/rerank".
const ENDPOINTS = ['/v1/rerank', '/rerank'];
// base -> the endpoint that answered, so the second call skips the 404.
const endpointCache = new Map();

/**
 * The configuration of the reranker. The settings win; overrides (the test
 * button) win over the settings.
 * @param {{enabled?: boolean, baseUrl?: string, model?: string}} [overrides]
 */
function readConfig(overrides = {}) {
  let stored = {};
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    stored = (getSettings && getSettings()) || {};
  } catch { /* settings not loaded yet */ }
  const baseUrl = String(overrides.baseUrl ?? stored.rerankUrl ?? '').trim().replace(/\/+$/, '')
    || DEFAULT_URL;
  return {
    enabled: overrides.enabled ?? !!stored.rerankEnabled,
    baseUrl,
    model: String(overrides.model ?? stored.rerankModel ?? '').trim() || DEFAULT_MODEL,
  };
}

/** Is the reranker switched on? (No network probe — the first call finds out.) */
function isAvailable(overrides) {
  return readConfig(overrides).enabled;
}

function clampDoc(text) {
  return String(text || '').slice(0, MAX_DOC_CHARS);
}

/**
 * Score the documents against the query.
 * @param {string} query the question as the user asked it
 * @param {string[]} documents one text per candidate (order matters: the
 *        returned index refers to this array)
 * @param {{baseUrl?: string, model?: string, topN?: number}} [options]
 * @returns {Promise<Array<{index:number, score:number}>>} best first
 */
async function rerank(query, documents, options = {}) {
  if (!query || !Array.isArray(documents) || documents.length === 0) return [];
  const config = readConfig(options);
  const topN = Number.isInteger(options.topN) && options.topN > 0 ? options.topN : documents.length;
  const body = {
    model: config.model,
    query: String(query),
    documents: documents.map(clampDoc),
    top_n: topN,
  };

  const endpoints = endpointCache.has(config.baseUrl)
    ? [endpointCache.get(config.baseUrl)]
    : ENDPOINTS;
  let lastError = null;
  for (const endpoint of endpoints) {
    try {
      const response = await axios.post(
        `${config.baseUrl}${endpoint}`,
        body,
        { timeout: TIMEOUT_MS }
      );
      endpointCache.set(config.baseUrl, endpoint);
      return parseResults(response.data, documents.length);
    } catch (err) {
      lastError = err;
      // A wrong path is worth the second try; anything else is not.
      const status = err.response && err.response.status;
      if (status !== 404) break;
    }
  }
  throw lastError || new Error('Rerank request failed');
}

/**
 * Normalize the response: { results: [{index, relevance_score}] } sorted by
 * score. Only indexes that really exist are kept, so a confused server cannot
 * reorder the chunks.
 */
function parseResults(data, documentCount) {
  const results = data && Array.isArray(data.results) ? data.results : [];
  const out = [];
  for (const r of results) {
    const index = Number(r.index);
    const score = Number(r.relevance_score !== undefined ? r.relevance_score : r.score);
    if (!Number.isInteger(index) || index < 0 || index >= documentCount) continue;
    if (!Number.isFinite(score)) continue;
    out.push({ index, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

/** A human-readable reason for the settings page. */
function explainError(error) {
  const code = error && error.code;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ECONNRESET') {
    const config = readConfig();
    return `No reranker answered at ${config.baseUrl}. Is the llama.cpp server running? (llama-server -m bge-reranker-v2-m3-Q8_0.gguf --port 8081 --reranking)`;
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') {
    return 'The reranker was too slow to answer (timeout).';
  }
  const status = error && error.response && error.response.status;
  if (status === 404) {
    return 'The endpoint /v1/rerank (and /rerank) was not found. The server must run with --reranking and a reranking model.';
  }
  return String((error && error.message) || error);
}

module.exports = { rerank, isAvailable, readConfig, parseResults, explainError };
