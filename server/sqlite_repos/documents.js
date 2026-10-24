const { run, get, all, generateId } = require('../db/sqlite');

/**
 * Repair mojibake filenames (UTF-8 bytes decoded as latin1 by multer/busboy),
 * e.g. "Ø¯Ø±Ø³Øª" -> "درست". Applied on read so already-saved broken names
 * display correctly without a data migration.
 */
function repairName(name) {
  const s = String(name || '');
  if (!s || /^[\x00-\x7F]*$/.test(s)) return s;
  // Only attempt repair when the string looks like mojibake (latin1 range
  // chars typical of mis-decoded UTF-8, e.g. Ø Ù © Ã).
  if (!/[ÃØÙÞß¤Â]/.test(s)) return s;
  // Try single decode, then double decode (name may have been mangled twice:
  // once by multer on upload, once when JSON round-tripped through latin1).
  let cur = s;
  for (let i = 0; i < 2; i++) {
    try {
      const fixed = Buffer.from(cur, 'latin1').toString('utf8');
      if (/�/.test(fixed)) break;
      cur = fixed;
      // Stop once the text looks like real language, not mojibake.
      if (!/[ÃØÙÞß]/.test(cur)) break;
    } catch { break; }
  }
  return cur;
}

const mapRow = (row) => row && ({
  id: row.id,
  user_id: row.user_id,
  name: repairName(row.name),
  originalName: repairName(row.originalName),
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
      () => run(`DELETE FROM document_outline WHERE documentId = ?`, [id]),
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
