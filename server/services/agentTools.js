/**
 * The tools of the agentic retrieval loop (roadmap T4).
 *
 * A tool is a plain object the control model chooses by name; the registry is
 * a map, so new tools (outline navigation, MCP servers, …) plug in through
 * registerAgentTool without touching the loop itself.
 *
 * Every tool runs against a per-run context: the chunks of the scope
 * documents, loaded once and reused by every call. The search tool is the
 * same hybrid ranking as the static pipeline (dense + BM25, fused with RRF)
 * minus the query decomposition — writing the queries is the agent's job now.
 */

const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const EmbeddingService = require('./embeddingService');
const {
  keywordSearch, rrfFuse, cosineSimilarity, clampInt, clampFloat,
} = require('./retrievalUtils');
const { getOutline } = require('./outlineService');
const { log } = require('../middleware/security');

/** How much of a chunk the search previews show (the full text needs read_chunk). */
const PREVIEW_CHARS = 200;
/** How many hits one search returns. */
const SEARCH_TOP_K = 5;
/** How many outline sections one outline call reports per document. */
const OUTLINE_MAX_SECTIONS = 40;

/**
 * The per-run context: the corpus of the scope documents (with embeddings,
 * loaded in one query) plus everything the tools accumulate while the loop
 * runs (the previews seen so far, the ids of the last search).
 */
async function createToolContext({ documentIds, settings = {} }) {
  let chunks = [];
  try {
    chunks = await DocumentChunkRepo.listByDocumentIds(documentIds || []);
  } catch (e) {
    log.warn({ err: e.message }, 'Agentic loop could not load the document chunks');
  }
  return {
    settings,
    documentIds: (documentIds || []).slice(),
    documentNames: new Map(chunks.map((c) => [c.documentId, c.documentName || c.documentId])),
    chunks,
    byId: new Map(chunks.map((c) => [c.id, c])),
    // Filled by the loop, read by the tools:
    seenPreviews: new Map(),
    lastHitIds: [],
  };
}

/** A short preview of a chunk: enough for the model to decide, not to answer. */
function toPreview(chunk, score) {
  return {
    id: chunk.id,
    documentId: chunk.documentId,
    documentName: chunk.documentName || chunk.documentId,
    chunkIndex: chunk.chunkIndex,
    preview: String(chunk.content || '').slice(0, PREVIEW_CHARS),
    score,
  };
}

/**
 * Hybrid search over the run's corpus. The dense part is the JS cosine scan
 * over the cached chunks (the corpus of one run is small; the sqlite-vec
 * KNN serves the static pipeline). A failing embedding leaves the BM25
 * ranking, exactly like the static path.
 */
async function toolSearch(args, ctx) {
  const query = String((args && args.query) || '').trim();
  if (!query) return { ok: false, error: 'the "query" argument is required' };

  const settings = ctx.settings || {};
  const topK = clampInt(ctx.searchTopK ?? SEARCH_TOP_K, 1, 10);
  const threshold = clampFloat(settings.similarityThreshold ?? 0, 0, 1);

  let vector = null;
  try {
    [vector] = await EmbeddingService.embedTexts([query]);
  } catch (e) {
    log.warn({ err: e.message }, 'Agentic search: embedding failed, keywords only');
  }

  const denseRanked = vector
    ? ctx.chunks
      .filter((c) => Array.isArray(c.embedding) && c.embedding.length === vector.length)
      .map((c) => ({ ...c, relevance: cosineSimilarity(vector, c.embedding) }))
      .filter((c) => Number.isFinite(c.relevance) && c.relevance >= threshold)
      .sort((a, b) => b.relevance - a.relevance)
    : [];

  const keywordRanked = keywordSearch(query, ctx.chunks, { stem: !!settings.bm25Stemming });

  let fused;
  if (denseRanked.length > 0 && keywordRanked.length > 0) fused = rrfFuse(denseRanked, keywordRanked);
  else if (denseRanked.length > 0) fused = denseRanked.map((c) => ({ ...c, retrievalScore: c.relevance }));
  else fused = keywordRanked.map((c) => ({ ...c, retrievalScore: c.relevance }));

  const hits = fused.slice(0, topK);
  ctx.lastHitIds = hits.map((h) => h.id);
  return { ok: true, hits: hits.map((h) => toPreview(h, h.relevance ?? h.retrievalScore ?? 0)) };
}

/**
 * Read one chunk in full. This is how a chunk becomes evidence: the model
 * sees short previews from search and admits into the answer only what it
 * actually read (roadmap 4.6, evidence admission).
 */
async function toolReadChunk(args, ctx) {
  const chunkId = String((args && args.chunkId) || '').trim();
  if (!chunkId) return { ok: false, error: 'the "chunkId" argument is required' };
  const chunk = ctx.byId.get(chunkId);
  if (!chunk) return { ok: false, error: `no chunk with id "${chunkId}" — use an id from a search preview` };
  return {
    ok: true,
    chunk: {
      id: chunk.id,
      documentId: chunk.documentId,
      documentName: chunk.documentName || chunk.documentId,
      chunkIndex: chunk.chunkIndex,
      content: String(chunk.content || ''),
    },
  };
}

/**
 * The registry. Built-in: search + read_chunk. registerAgentTool adds more
 * (it returns a restore function so tests and optional tools can detach
 * themselves again).
 */
const TOOLS = new Map();

function registerAgentTool(def) {
  if (!def || typeof def.name !== 'string' || typeof def.execute !== 'function') {
    throw new Error('A tool needs at least a name and an execute function');
  }
  TOOLS.set(def.name, def);
  return () => TOOLS.delete(def.name);
}

/** The tools of one run: a snapshot, so registering mid-run changes nothing. */
function listAgentTools() {
  return Array.from(TOOLS.values());
}

/**
 * The section outline of a document (roadmap 4.3): where the document goes
 * and which chunk every section starts at. The model navigates first, then
 * searches and reads inside the right section — instead of anchoring on the
 * first table-of-contents chunk the search happens to return.
 */
async function toolOutline(args, ctx) {
  const requested = String((args && args.documentId) || '').trim();
  const ids = requested ? [requested] : ctx.documentIds;
  if (ids.length === 0) return { ok: false, error: 'no documents in scope' };

  const parts = [];
  const outline = [];
  for (const id of ids) {
    let sections = [];
    try {
      sections = await getOutline(id);
    } catch (e) {
      log.warn({ err: e.message, documentId: id }, 'Outline tool could not read the outline');
    }
    const name = ctx.documentNames.get(id) || id;
    if (sections.length === 0) {
      parts.push(`[${name}] no outline — no recognizable section headings`);
      continue;
    }
    const shown = sections.slice(0, OUTLINE_MAX_SECTIONS);
    const more = sections.length > shown.length ? `\n  … +${sections.length - shown.length} more sections` : '';
    parts.push(`[${name}] ${sections.length} sections:\n`
      + shown.map((s) => `  [chunk ${s.chunkIndex}] ${s.title}`).join('\n')
      + more);
    for (const s of sections) outline.push({ documentId: id, ...s });
  }
  return { ok: true, observation: parts.join('\n\n'), outline };
}

registerAgentTool({
  name: 'search',
  description: 'Search the documents of the session with ONE standalone query (hybrid: dense vectors + BM25 keywords). Returns short previews of the best chunks.',
  args: { query: 'the standalone search query, in the language of the question' },
  execute: toolSearch,
});

registerAgentTool({
  name: 'read_chunk',
  description: 'Read one chunk in full by its id (an id from a search preview) and admit it as evidence for the answer. Only chunks read this way become evidence.',
  args: { chunkId: 'the id of a chunk from a search preview' },
  execute: toolReadChunk,
});

registerAgentTool({
  name: 'outline',
  description: 'List the section outline of the documents (section titles with the chunk each section starts at) to navigate before searching. Reads better BEFORE the first search.',
  args: { documentId: 'optional — only one document of the scope' },
  execute: toolOutline,
});

module.exports = {
  createToolContext,
  toPreview,
  registerAgentTool,
  listAgentTools,
  SEARCH_TOP_K,
  PREVIEW_CHARS,
  OUTLINE_MAX_SECTIONS,
};
