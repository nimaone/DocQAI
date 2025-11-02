const { run, get, all, generateId } = require('../db/sqlite');
const { DocumentRepo } = require('./documents');

async function getDocumentsForSession(sessionId) {
  const rows = await all(
    `SELECT d.* FROM chat_session_documents csd JOIN documents d ON csd.documentId = d.id WHERE csd.sessionId = ?`,
    [sessionId]
  );
  return rows.map(r => ({ id: r.id, name: r.name }));
}

class ChatSessionRepo {
  static async create({ name, documentIds }) {
    const id = generateId('ses_');
    const now = new Date().toISOString();
    await run(
      `INSERT INTO chat_sessions (id,name,lastMessage,lastMessageAt,messageCount,createdAt,updatedAt)
       VALUES (?,?, '', ?, 0, ?, ?)`,
      [id, name, now, now, now]
    );
    for (const docId of documentIds) {
      await run(`INSERT OR IGNORE INTO chat_session_documents (sessionId, documentId) VALUES (?, ?)`, [id, docId]);
    }
    return this.getById(id);
  }

  static async getById(id) {
    const row = await get(`SELECT * FROM chat_sessions WHERE id = ?`, [id]);
    if (!row) return null;
    const documents = await getDocumentsForSession(id);
    return { ...row, documents };
  }

  static async listAll() {
    const rows = await all(`SELECT * FROM chat_sessions ORDER BY datetime(lastMessageAt) DESC`);
    const sessions = [];
    for (const row of rows) {
      const documents = await getDocumentsForSession(row.id);
      sessions.push({ ...row, documents });
    }
    return sessions;
  }

  static async update(id, fields) {
    const updates = [];
    const params = [];
    for (const [k, v] of Object.entries(fields)) {
      updates.push(`${k} = ?`);
      params.push(v);
    }
    params.push(new Date().toISOString());
    params.push(id);
    await run(`UPDATE chat_sessions SET ${updates.join(', ')}, updatedAt = ? WHERE id = ?`, params);
    return this.getById(id);
  }

  static async delete(id) {
    await run(`DELETE FROM chat_session_documents WHERE sessionId = ?`, [id]);
    await run(`DELETE FROM chat_sessions WHERE id = ?`, [id]);
  }
}

module.exports = { ChatSessionRepo };


