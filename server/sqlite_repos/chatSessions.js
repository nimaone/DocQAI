const { run, get, all, generateId } = require('../db/sqlite');

async function getDocumentsForSession(sessionId) {
  const rows = await all(
    'SELECT d.id, d.name FROM chat_session_documents csd JOIN documents d ON csd.documentId = d.id WHERE csd.sessionId = ?',
    [sessionId]
  );
  return rows.map(r => ({ id: r.id, name: r.name }));
}

class ChatSessionRepo {
  static async create({ userId, name, documentIds }) {
    const id = generateId('ses_');
    const now = new Date().toISOString();
    await run(
      'INSERT INTO chat_sessions (id,user_id,name,lastMessage,lastMessageAt,messageCount,createdAt,updatedAt) VALUES (?,?,?, \'\', ?, 0, ?, ?)',
      [id, userId || '', name, now, now, now]
    );
    for (const docId of documentIds) {
      await run('INSERT OR IGNORE INTO chat_session_documents (sessionId, documentId) VALUES (?, ?)', [id, docId]);
    }
    return this.getById(id, userId);
  }

  static async getById(id, userId) {
    const row = userId
      ? await get('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?', [id, userId])
      : await get('SELECT * FROM chat_sessions WHERE id = ?', [id]);
    if (!row) return null;
    const documents = await getDocumentsForSession(id);
    return { ...row, documents };
  }

  static async listAll(userId) {
    const rows = userId
      ? await all('SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY datetime(lastMessageAt) DESC', [userId])
      : await all('SELECT * FROM chat_sessions ORDER BY datetime(lastMessageAt) DESC');
    const sessions = [];
    for (const row of rows) {
      const documents = await getDocumentsForSession(row.id);
      sessions.push({ ...row, documents });
    }
    return sessions;
  }

  static async update(id, fields, userId) {
    const updates = [];
    const params = [];
    for (const [k, v] of Object.entries(fields)) {
      updates.push(k + ' = ?');
      params.push(v);
    }
    params.push(new Date().toISOString());
    params.push(id);
    if (userId) {
      params.push(userId);
      await run('UPDATE chat_sessions SET ' + updates.join(', ') + ', updatedAt = ? WHERE id = ? AND user_id = ?', params);
    } else {
      await run('UPDATE chat_sessions SET ' + updates.join(', ') + ', updatedAt = ? WHERE id = ?', params);
    }
    return this.getById(id, userId);
  }

  static async delete(id, userId) {
    await run('DELETE FROM chat_session_documents WHERE sessionId = ?', [id]);
    if (userId) {
      await run('DELETE FROM chat_sessions WHERE id = ? AND user_id = ?', [id, userId]);
    } else {
      await run('DELETE FROM chat_sessions WHERE id = ?', [id]);
    }
  }
}

module.exports = { ChatSessionRepo };
