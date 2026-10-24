const { run, all, generateId } = require('../db/sqlite');

/** The section outline rows of one document, in reading order. */
class DocumentOutlineRepo {
  /** Replace the outline of a document in one pass (idempotent rebuilds). */
  static async replaceForDocument(documentId, sections) {
    await run(`DELETE FROM document_outline WHERE documentId = ?`, [documentId]);
    if (!Array.isArray(sections) || sections.length === 0) return 0;
    const now = new Date().toISOString();
    const rows = sections.map((s, position) => [
      generateId('out_'),
      documentId,
      String(s.title || '').slice(0, 300),
      Number.isInteger(s.level) ? s.level : 1,
      Number.isInteger(s.chunkIndex) ? s.chunkIndex : 0,
      position,
      now,
    ]);
    for (let i = 0; i < rows.length; i += 50) {
      const batch = rows.slice(i, i + 50);
      await run(
        `INSERT INTO document_outline (id,documentId,title,level,chunkIndex,position,createdAt)
         VALUES ${batch.map(() => '(?,?,?,?,?,?,?)').join(',')}`,
        batch.flat()
      );
    }
    return rows.length;
  }

  static async listByDocumentId(documentId) {
    const rows = await all(
      `SELECT id, documentId, title, level, chunkIndex, position
       FROM document_outline WHERE documentId = ? ORDER BY position ASC`,
      [documentId]
    );
    return rows.map((r) => ({
      id: r.id,
      documentId: r.documentId,
      title: r.title,
      level: r.level,
      chunkIndex: r.chunkIndex,
      position: r.position,
    }));
  }

  static async deleteByDocumentId(documentId) {
    await run(`DELETE FROM document_outline WHERE documentId = ?`, [documentId]);
  }
}

module.exports = { DocumentOutlineRepo };
