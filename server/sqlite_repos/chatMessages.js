const { run, all, generateId } = require('../db/sqlite');

class ChatMessageRepo {
  static async create({ sessionId, userId, type, content, sources, responseTime, reasoning, model, tokensPerSecond, tokenCount }) {
    const id = generateId('msg_');
    const now = new Date().toISOString();
    await run(
      'INSERT INTO chat_messages (id,sessionId,user_id,type,content,sources,responseTime,reasoning,model,tokensPerSecond,tokenCount,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, sessionId, userId || '', type, content, sources ? JSON.stringify(sources) : null, responseTime || null, reasoning || null, model || null, tokensPerSecond || null, tokenCount || null, now, now]
    );
    return { id, sessionId, type, content, sources, responseTime, reasoning, model, tokensPerSecond, tokenCount, createdAt: now, timestamp: now };
  }

  static async listBySessionId(sessionId, userId) {
    const rows = userId
      ? await all('SELECT * FROM chat_messages WHERE sessionId = ? AND user_id = ? ORDER BY datetime(createdAt) ASC', [sessionId, userId])
      : await all('SELECT * FROM chat_messages WHERE sessionId = ? ORDER BY datetime(createdAt) ASC', [sessionId]);
    return rows.map(r => ({
      id: r.id,
      sessionId: r.sessionId,
      type: r.type,
      content: r.content,
      timestamp: r.createdAt,
      sources: r.sources ? JSON.parse(r.sources) : undefined,
      responseTime: r.responseTime || undefined,
      reasoning: r.reasoning || undefined,
      model: r.model || undefined,
      tokensPerSecond: r.tokensPerSecond || undefined,
      tokenCount: r.tokenCount || undefined
    }));
  }

  static async countByUser(userId, type) {
    const rows = await all('SELECT COUNT(*) as cnt FROM chat_messages WHERE user_id = ? AND type = ?', [userId, type]);
    return (rows && rows[0] && rows[0].cnt) || 0;
  }

  static async recentByUser(userId, type, limit) {
    return all(
      'SELECT id, content, createdAt FROM chat_messages WHERE user_id = ? AND type = ? ORDER BY datetime(createdAt) DESC LIMIT ?',
      [userId, type, limit]
    );
  }

  static async deleteBySessionId(sessionId) {
    await run('DELETE FROM chat_messages WHERE sessionId = ?', [sessionId]);
  }
}

module.exports = { ChatMessageRepo };
