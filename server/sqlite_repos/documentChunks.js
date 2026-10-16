const { run, all, generateId } = require('../db/sqlite');
const EmbeddingService = require('../services/embeddingService');

const encode = EmbeddingService.encodeEmbedding || null;
const decode = EmbeddingService.decodeEmbedding || null;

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
  static async insertMany(chunks) {
    const now = new Date().toISOString();
    for (const c of chunks) {
      const id = generateId('chk_');
      await run(
        `INSERT INTO document_chunks (id,documentId,content,chunkIndex,metadata,embedding,createdAt,updatedAt)
         VALUES (?,?,?,?,?,?,?,?)`,
        [id, c.documentId, c.content, c.chunkIndex, JSON.stringify(c.metadata || {}), null, now, now]
      );
    }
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
    let stored = null;
    if (encode && Array.isArray(embeddingVector)) {
      try {
        stored = encode(embeddingVector);
      } catch (e) {
        stored = Buffer.from(JSON.stringify(embeddingVector));
      }
    } else {
      stored = JSON.stringify(embeddingVector);
    }
    await run(
      `UPDATE document_chunks SET embedding = ?, updatedAt = ? WHERE id = ?`,
      [stored, now, id]
    );
  }
}

module.exports = { DocumentChunkRepo };
