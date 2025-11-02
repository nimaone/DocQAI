const { run, all, generateId } = require('../db/sqlite');

class ChatMessageRepo {
  static async create({ sessionId, type, content, sources, responseTime }) {
    const id = generateId('msg_');
    const now = new Date().toISOString();
    await run(
      `INSERT INTO chat_messages (id,sessionId,type,content,sources,responseTime,createdAt,updatedAt)
       VALUES (?,?,?,?,?,?,?,?)`,
      [id, sessionId, type, content, sources ? JSON.stringify(sources) : null, responseTime || null, now, now]
    );
    return { id, sessionId, type, content, sources, responseTime, createdAt: now };
  }

  static async listBySessionId(sessionId) {
    const rows = await all(`SELECT * FROM chat_messages WHERE sessionId = ? ORDER BY datetime(createdAt) ASC`, [sessionId]);
    return rows.map(r => ({
      id: r.id,
      sessionId: r.sessionId,
      type: r.type,
      content: r.content,
      timestamp: r.createdAt,
      sources: r.sources ? JSON.parse(r.sources) : undefined,
      responseTime: r.responseTime || undefined
    }));
  }

  static async deleteBySessionId(sessionId) {
    await run(`DELETE FROM chat_messages WHERE sessionId = ?`, [sessionId]);
  }
}

module.exports = { ChatMessageRepo };


