const { run, get, all, generateId } = require('../db/sqlite');

const mapRow = (row) => row && ({
  id: row.id,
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
  static async create({ name, originalName, type, size, filePath }) {
    const id = generateId('doc_');
    const now = new Date().toISOString();
    await run(
      `INSERT INTO documents (id,name,originalName,type,size,filePath,status,processingProgress,chunks,createdAt,updatedAt)
       VALUES (?,?,?,?,?,?, 'processing', 0, 0, ?, ?)`,
      [id, name, originalName, type, size, filePath, now, now]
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

  static async listAll() {
    const rows = await all(`SELECT * FROM documents ORDER BY datetime(createdAt) DESC`);
    return rows.map(mapRow);
  }

  static async getById(id) {
    const row = await get(`SELECT * FROM documents WHERE id = ?`, [id]);
    return mapRow(row);
  }

  static async delete(id) {
    await run(`DELETE FROM documents WHERE id = ?`, [id]);
  }
}

module.exports = { DocumentRepo };


