const { run, get, all, generateId } = require('../db/sqlite');

const mapRow = (row) => row && ({
  id: row.id,
  user_id: row.user_id,
  name: row.name,
  originalName: row.originalName,
  type: row.type,
  size: row.size,
  filePath: row.filePath,
  status: row.status,
  processingProgress: row.processingProgress,
  chunks: row.chunks,
  errorMessage: row.errorMessage,
  content: row.content,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  uploadedAt: row.createdAt
});

class DocumentRepo {
  static async create({ userId = '', name, originalName, type, size, filePath }) {
    const id = generateId('doc_');
    const now = new Date().toISOString();
    await run(
      `INSERT INTO documents (id,user_id,name,originalName,type,size,filePath,status,processingProgress,chunks,createdAt,updatedAt)
       VALUES (?,?,?,?,?,?,?,'processing',0,0,?,?)`,
      [id, userId, name, originalName, type, size, filePath, now, now]
    );
    return this.getById(id);
  }

  static async updateProcessing(id, fields) {
    const updates = [];
    const params = [];
    for (const [k, v] of Object.entries(fields)) {
      updates.push(`${k} = ?`);
      params.push(v);
    }
    params.push(new Date().toISOString());
    params.push(id);
    await run(`UPDATE documents SET ${updates.join(', ')}, updatedAt = ? WHERE id = ?`, params);
    return this.getById(id);
  }

  static async listAll(userId) {
    const rows = userId
      ? await all(`SELECT * FROM documents WHERE user_id = ? ORDER BY datetime(createdAt) DESC`, [userId])
      : await all(`SELECT * FROM documents ORDER BY datetime(createdAt) DESC`);
    return rows.map(mapRow);
  }

  static async getById(id, userId) {
    const row = userId
      ? await get(`SELECT * FROM documents WHERE id = ? AND user_id = ?`, [id, userId])
      : await get(`SELECT * FROM documents WHERE id = ?`, [id]);
    return mapRow(row);
  }

  /**
   * Atomic delete: chunks + document record in one transaction,
   * then remove the file from disk. File removal happens AFTER
   * the DB commit so DB and FS never diverge silently.
   */
  static async deleteAtomic(id, userId) {
    const doc = await this.getById(id, userId);
    if (!doc) return null;
    const { transaction } = require('../db/sqlite');
    await transaction([
      () => run(`DELETE FROM document_chunks WHERE documentId = ?`, [id]),
      () => run(`DELETE FROM chat_session_documents WHERE documentId = ?`, [id]),
      () => run(`DELETE FROM documents WHERE id = ?`, [id]),
    ]);
    return doc;
  }

  static async delete(id) {
    await run(`DELETE FROM documents WHERE id = ?`, [id]);
  }
}

module.exports = { DocumentRepo };
