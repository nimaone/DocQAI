const { run, all, bulkRun, generateId } = require('../db/sqlite');
const EmbeddingService = require('../services/embeddingService');

const encode = EmbeddingService.encodeEmbedding || null;
const decode = EmbeddingService.decodeEmbedding || null;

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
   */
  static async listByDocumentIds(documentIds) {
    if (!documentIds || documentIds.length === 0) return [];
    const placeholders = documentIds.map(() => '?').join(',');
    const rows = await all(
      `SELECT dc.*, d.name AS documentName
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

  static async deleteByDocumentId(documentId) {
    await run(`DELETE FROM document_chunks WHERE documentId = ?`, [documentId]);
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
    return bulkRun(
      `UPDATE document_chunks SET embedding = ?, updatedAt = ? WHERE id = ?`,
      rows
    );
  }
}

module.exports = { DocumentChunkRepo };
