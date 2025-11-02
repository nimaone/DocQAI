const { run, all, generateId } = require('../db/sqlite');

const mapRow = (row) => row && ({
  id: row.id,
  documentId: row.documentId,
  content: row.content,
  chunkIndex: row.chunkIndex,
  metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
  embedding: row.embedding ? JSON.parse(row.embedding) : undefined,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
});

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
    return rows.map(mapRow);
  }

  static async deleteByDocumentId(documentId) {
    await run(`DELETE FROM document_chunks WHERE documentId = ?`, [documentId]);
  }

  static async updateEmbeddingById(id, embeddingVector) {
    const now = new Date().toISOString();
    await run(
      `UPDATE document_chunks SET embedding = ?, updatedAt = ? WHERE id = ?`,
      [JSON.stringify(embeddingVector), now, id]
    );
  }
}

module.exports = { DocumentChunkRepo };


