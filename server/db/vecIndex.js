const { db, run, all, bulkRun } = require('./sqlite');
const { log } = require('../middleware/security');

/**
 * Vector index over the chunk embeddings, powered by sqlite-vec.
 *
 * The dense retrieval used to load every chunk of the scope documents and
 * compute the cosine similarity one by one in JavaScript. This module moves
 * that scan into SQLite: a `vec0` virtual table per embedding dimension keeps
 * the vectors (and the documentId as metadata), and a KNN query returns the
 * nearest chunks without any blob ever reaching Node.
 *
 * The tables are exact (a linear scan in C), so the ranking is identical to
 * the JavaScript scan — only much faster. One table per dimension lets a
 * change of the embedding model coexist with the old vectors.
 *
 * Everything here is best-effort: when the extension cannot be loaded the
 * module turns into a no-op and the retrieval falls back to the JS scan.
 */

// One KNN per (query × document): how deep each of them goes. RRF only reads
// relative ranks, so a depth of 100 is more than the fusion can feel.
const DEFAULT_KNN_DEPTH = 100;
const BACKFILL_BATCH = 500;

let loadPromise = null;
let available = false;
let unavailableReason = '';
let version = null;
// The dim -> table cache ("1024" -> "vec_chunks_1024"), loaded once.
let tableCache = null;

/** Load the extension into the shared connection. Idempotent, memoized. */
function ensureReady() {
  if (!loadPromise) {
    loadPromise = (async () => {
      if (process.env.VEC_INDEX === '0') {
        unavailableReason = 'disabled by VEC_INDEX=0';
        return false;
      }
      try {
        const sqliteVec = require('sqlite-vec');
        await new Promise((resolve, reject) => {
          db.loadExtension(sqliteVec.getLoadablePath(), (err) => (err ? reject(err) : resolve()));
        });
        const row = await all('SELECT vec_version() AS v');
        version = row && row[0] && row[0].v;
        available = true;
        tableCache = await loadTableNames();
        log.info({ version }, `Vector index ready (sqlite-vec ${version})`);
        return true;
      } catch (e) {
        unavailableReason = e.message;
        tableCache = new Set();
        log.warn({ err: e.message }, 'sqlite-vec could not be loaded, the dense retrieval stays on the JS scan');
        return false;
      }
    })();
  }
  return loadPromise;
}

async function loadTableNames() {
  const rows = await all(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'vec_chunks_%'`
  );
  return new Set((rows || []).map((r) => r.name));
}

/** Forget the table cache and read the names again (after a DROP). */
async function reloadTables() {
  if (available) tableCache = await loadTableNames();
  return tableCache;
}

/** `vec_chunks_1024` — the dimension is part of the name, digits only. */
function tableNameForDim(dim) {
  const n = parseInt(dim, 10);
  if (!Number.isInteger(n) || n <= 0 || n > 65536) return null;
  return `vec_chunks_${n}`;
}

async function hasTable(dim) {
  if (!available) return false;
  const name = tableNameForDim(dim);
  return !!name && tableCache.has(name);
}

/** Create the vec0 table of one dimension (idempotent). */
async function ensureTable(dim) {
  const name = tableNameForDim(dim);
  if (!name) throw new Error(`Invalid embedding dimension: ${dim}`);
  if (tableCache.has(name)) return name;
  await run(
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING vec0(
       chunk_id TEXT PRIMARY KEY,
       documentId TEXT METADATA,
       embedding FLOAT[${dim}] distance_metric=cosine
     )`
  );
  tableCache.add(name);
  return name;
}

/** A number[] (or legacy JSON string) as the float32 BLOB vec0 expects. */
function toVectorBlob(embedding) {
  if (Buffer.isBuffer(embedding)) return embedding;
  if (Array.isArray(embedding)) {
    return Buffer.from(Float32Array.from(embedding).buffer);
  }
  if (typeof embedding === 'string') {
    try {
      const parsed = JSON.parse(embedding);
      if (Array.isArray(parsed)) return Buffer.from(Float32Array.from(parsed).buffer);
    } catch { /* not a JSON vector */ }
  }
  return null;
}

/**
 * Insert chunk vectors. The entries are grouped by dimension; an entry whose
 * dimension has no table gets one created. Rows that already exist (same
 * chunk_id) are replaced — vec0 has no UPDATE, so replace = DELETE + INSERT.
 * @param {Array<{id:string, documentId:string, embedding:Buffer|number[]}>} entries
 * @returns {Promise<number>} how many vectors were written
 */
async function insertChunks(entries) {
  if (!available || !Array.isArray(entries) || entries.length === 0) return 0;
  const byDim = new Map();
  for (const e of entries) {
    if (!e || !e.id || !e.documentId) continue;
    const blob = toVectorBlob(e.embedding);
    if (!blob) continue;
    const dim = blob.length / 4;
    if (!Number.isInteger(dim) || dim === 0) continue;
    if (!byDim.has(dim)) byDim.set(dim, []);
    byDim.get(dim).push([e.id, e.documentId, blob]);
  }
  let written = 0;
  for (const [dim, rows] of byDim) {
    const table = await ensureTable(dim);
    const ids = rows.map((r) => r[0]);
    await deleteChunks(table, ids);
    await bulkRun(`INSERT INTO ${table} (chunk_id, documentId, embedding) VALUES (?,?,?)`, rows);
    written += rows.length;
  }
  return written;
}

/** DELETE by chunk_id, the ids split into batches (an IN list has a limit). */
async function deleteChunks(table, ids) {
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const placeholders = batch.map(() => '?').join(',');
    await run(`DELETE FROM ${table} WHERE chunk_id IN (${placeholders})`, batch);
  }
}

/**
 * Chunk embeddings were (re)written: the callers know ids + vectors but not
 * the documentId the vec table needs, so it is read here.
 * @param {Array<{id:string, embedding:number[]}>} entries
 */
async function syncEmbeddings(entries) {
  if (!available || !Array.isArray(entries) || entries.length === 0) return 0;
  const ids = entries.map((e) => e.id);
  const found = [];
  for (let start = 0; start < ids.length; start += 500) {
    const batch = ids.slice(start, start + 500);
    const placeholders = batch.map(() => '?').join(',');
    const rows = await all(
      `SELECT id, documentId FROM document_chunks WHERE id IN (${placeholders})`,
      batch
    );
    found.push(...rows);
  }
  const byId = new Map(entries.map((e) => [e.id, e.embedding]));
  return insertChunks(found
    .filter((r) => byId.has(r.id))
    .map((r) => ({ id: r.id, documentId: r.documentId, embedding: byId.get(r.id) })));
}

/** A document is gone: its vectors go with it, from every dim table. */
async function removeDocument(documentId) {
  if (!available || !documentId) return;
  for (const table of tableCache) {
    await run(`DELETE FROM ${table} WHERE documentId = ?`, [documentId]).catch((e) => {
      log.warn({ err: e.message, table }, 'Vector index delete failed');
    });
  }
}

/**
 * Exact KNN per document, merged into one ranking. Cosine distance is
 * comparable across documents, so per-document top-k merged is the global
 * top-k. `k` may exceed what a document has.
 * @param {number[]} vector the query embedding
 * @param {string[]} documentIds the scope documents
 * @param {number} [k] how many neighbours per document (default 100)
 * @returns {Promise<Array<{id:string, similarity:number}>|null>} sorted best
 *          first; null when the index cannot serve this vector
 */
async function knnSearch(vector, documentIds, k = DEFAULT_KNN_DEPTH) {
  if (!available || !Array.isArray(vector) || !Array.isArray(documentIds)) return null;
  const dim = vector.length;
  if (!await hasTable(dim)) return null;
  const table = tableNameForDim(dim);
  const blob = Buffer.from(Float32Array.from(vector).buffer);
  const out = [];
  for (const documentId of documentIds) {
    const rows = await all(
      `SELECT chunk_id AS id, distance FROM ${table}
       WHERE embedding MATCH ? AND k = ? AND documentId = ?`,
      [blob, k, documentId]
    );
    for (const r of rows || []) {
      // cosine distance -> cosine similarity (what the JS scan reports too)
      out.push({ id: r.id, similarity: 1 - r.distance });
    }
  }
  out.sort((a, b) => b.similarity - a.similarity);
  return out;
}

/**
 * Fill the index from the embeddings already stored in document_chunks.
 * Incremental: the ids that exist in a dim table are skipped, so it is cheap
 * to call on every start.
 * @returns {Promise<{tables:Array<{name:string,count:number}>,inserted:number}>}
 */
async function backfill() {
  if (!await ensureReady()) return { tables: [], inserted: 0 };
  let inserted = 0;
  let lastId = '';
  // keyset pagination: stable even while new chunks are written
  for (;;) {
    const rows = await all(
      `SELECT id, documentId, embedding FROM document_chunks
       WHERE embedding IS NOT NULL AND id > ? ORDER BY id LIMIT ?`,
      [lastId, BACKFILL_BATCH]
    );
    if (!rows || rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    const entries = [];
    for (const r of rows) {
      const blob = toVectorBlob(r.embedding);
      if (blob) entries.push({ id: r.id, documentId: r.documentId, embedding: blob });
    }
    if (entries.length === 0) continue;

    // Only the missing ones: an INSERT over an existing chunk_id fails.
    const byDim = new Map();
    for (const e of entries) {
      const dim = e.embedding.length / 4;
      if (!byDim.has(dim)) byDim.set(dim, []);
      byDim.get(dim).push(e);
    }
    for (const [dim, dimEntries] of byDim) {
      const table = await ensureTable(dim);
      const existing = new Set((await all(`SELECT chunk_id FROM ${table}`)).map((r) => r.chunk_id));
      const missing = dimEntries.filter((e) => !existing.has(e.id));
      if (missing.length === 0) continue;
      await bulkRun(
        `INSERT INTO ${table} (chunk_id, documentId, embedding) VALUES (?,?,?)`,
        missing.map((e) => [e.id, e.documentId, e.embedding])
      );
      inserted += missing.length;
    }
  }
  const tables = await stats();
  if (inserted > 0 || tables.length > 0) {
    log.info({ inserted, tables: tables.map((t) => `${t.name}:${t.count}`).join(', ') }, 'Vector index backfill done');
  }
  return { tables, inserted };
}

/** Row counts of the dim tables (for logs and the eval output). */
async function stats() {
  if (!available) return [];
  const out = [];
  for (const name of [...tableCache].sort()) {
    const rows = await all(`SELECT count(*) AS n FROM ${name}`).catch(() => []);
    out.push({ name, count: rows && rows[0] ? rows[0].n : 0 });
  }
  return out;
}

module.exports = {
  ensureReady,
  isAvailable: () => available,
  unavailableReason: () => unavailableReason,
  version: () => version,
  hasTable,
  insertChunks,
  syncEmbeddings,
  removeDocument,
  knnSearch,
  backfill,
  stats,
  reloadTables,
};
