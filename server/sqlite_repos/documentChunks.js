const { run, all, bulkRun, generateId } = require('../db/sqlite');
const EmbeddingService = require('../services/embeddingService');
const vecIndex = require('../db/vecIndex');

const encode = EmbeddingService.encodeEmbedding || null;
const decode = EmbeddingService.decodeEmbedding || null;

/**
 * Keep the sqlite-vec index in step with the chunk rows. Best-effort: when the
 * extension is missing the write is skipped (the queries then use the JS scan)
 * and the next backfill() repairs the gap.
 */
async function syncVecIndex(entries) {
  try {
    await vecIndex.insertChunks(entries);
  } catch (e) {
    // A failing index write must never fail the document pipeline.
    require('../middleware/security').log.warn({ err: e.message }, 'Vector index sync failed');
  }
}

/** Store a vector as a compact BLOB (or NULL when there is no vector). */
function encodeVector(vector) {
  if (!vector) return null;
  if (encode && Array.isArray(vector)) {
    try {
      return encode(vector);
    } catch (e) {
      return Buffer.from(JSON.stringify(vector));
    }
  }
  return Buffer.from(JSON.stringify(vector));
}

function decodeRow(row) {
  if (!row) return null;
  let embedding;
  if (decode && row.embedding != null) {
    try {
      embedding = decode(row.embedding);
    } catch (e) {
      embedding = undefined;
    }
  } else if (typeof row.embedding === 'string') {
    try {
      embedding = JSON.parse(row.embedding);
    } catch (e) {
      embedding = undefined;
    }
  } else if (Array.isArray(row.embedding)) {
    embedding = row.embedding;
  }

  return row && {
    id: row.id,
    documentId: row.documentId,
    content: row.content,
    chunkIndex: row.chunkIndex,
    metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
    embedding,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

class DocumentChunkRepo {
  /**
   * Insert every chunk of a document in ONE transaction — with the embedding
   * already attached, so no second write pass is needed.
   * @returns {Promise<string[]>} the ids of the new chunks (same order)
   */
  static async insertMany(chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) return [];
    const now = new Date().toISOString();
    const ids = [];
    const rows = chunks.map((c) => {
      const id = generateId('chk_');
      ids.push(id);
      return [
        id,
        c.documentId,
        c.content,
        c.chunkIndex,
        JSON.stringify(c.metadata || {}),
        encodeVector(c.embedding),
        now,
        now,
      ];
    });
    await bulkRun(
      `INSERT INTO document_chunks (id,documentId,content,chunkIndex,metadata,embedding,createdAt,updatedAt)
       VALUES (?,?,?,?,?,?,?,?)`,
      rows
    );
    // The vec index takes the same rows (the ids are fresh, no conflicts).
    if (vecIndex.isAvailable()) {
      await syncVecIndex(chunks
        .map((c, i) => ({ id: ids[i], documentId: c.documentId, embedding: c.embedding }))
        .filter((e) => Array.isArray(e.embedding) || Buffer.isBuffer(e.embedding)));
    }
    return ids;
  }

  static async listByDocumentId(documentId) {
    const rows = await all(
      `SELECT * FROM document_chunks WHERE documentId = ? ORDER BY chunkIndex ASC`,
      [documentId]
    );
    return rows.map(decodeRow);
  }

  /**
   * List chunks for multiple documents in a single query
   * (avoids N+1 query loop in chatService).
   * @param {string[]} documentIds
   * @param {{includeEmbeddings?: boolean}} [options] when false the embedding
   *        blobs are not fetched — the vec index serves the dense ranking, so
   *        decoding every vector in JS (the old bottleneck) is not needed.
   */
  static async listByDocumentIds(documentIds, options = {}) {
    if (!documentIds || documentIds.length === 0) return [];
    const includeEmbeddings = options.includeEmbeddings !== false;
    const placeholders = documentIds.map(() => '?').join(',');
    const embedCol = includeEmbeddings ? 'dc.embedding, ' : '';
    const rows = await all(
      `SELECT dc.id, dc.documentId, dc.content, dc.chunkIndex, dc.metadata, ${embedCol}dc.createdAt, dc.updatedAt, d.name AS documentName
       FROM document_chunks dc
       JOIN documents d ON dc.documentId = d.id
       WHERE dc.documentId IN (${placeholders})
       ORDER BY dc.documentId ASC, dc.chunkIndex ASC`,
      documentIds
    );
    return rows.map((r) => {
      const decoded = decodeRow(r);
      decoded.documentName = r.documentName;
      return decoded;
    });
  }

  /**
   * The chunks of the scope documents that have no embedding yet. The lazy
   * backfill used to spot them by looking at every loaded chunk; with the
   * embeddings skipped (vec index active) the database says it directly.
   */
  static async listIdsWithoutEmbedding(documentIds) {
    if (!documentIds || documentIds.length === 0) return [];
    const placeholders = documentIds.map(() => '?').join(',');
    return all(
      `SELECT id, documentId FROM document_chunks
       WHERE embedding IS NULL AND documentId IN (${placeholders})`,
      documentIds
    );
  }

  static async deleteByDocumentId(documentId) {
    await run(`DELETE FROM document_chunks WHERE documentId = ?`, [documentId]);
    if (vecIndex.isAvailable()) {
      try {
        await vecIndex.removeDocument(documentId);
      } catch (e) {
        require('../middleware/security').log.warn({ err: e.message }, 'Vector index delete failed');
      }
    }
  }

  static async updateEmbeddingById(id, embeddingVector) {
    const now = new Date().toISOString();
    await run(
      `UPDATE document_chunks SET embedding = ?, updatedAt = ? WHERE id = ?`,
      [encodeVector(embeddingVector), now, id]
    );
  }

  /**
   * Write many embeddings in ONE transaction.
   * @param {Array<{id: string, embedding: number[]}>} entries
   */
  static async updateEmbeddings(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return 0;
    const now = new Date().toISOString();
    const rows = entries.map((e) => [encodeVector(e.embedding), now, e.id]);
    const written = await bulkRun(
      `UPDATE document_chunks SET embedding = ?, updatedAt = ? WHERE id = ?`,
      rows
    );
    // vec0 has no UPDATE: syncEmbeddings replaces those chunk vectors.
    if (vecIndex.isAvailable()) {
      try {
        await vecIndex.syncEmbeddings(entries);
      } catch (e) {
        require('../middleware/security').log.warn({ err: e.message }, 'Vector index sync failed');
      }
    }
    return written;
  }
}

module.exports = { DocumentChunkRepo };
