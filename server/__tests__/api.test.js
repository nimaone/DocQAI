const request = require('supertest');

jest.setTimeout(30000);

// Mocks for Mongoose models used in routes
const findChain = () => ({
  sort: () => Promise.resolve([]),
  limit: () => ({ select: () => Promise.resolve([]) }),
  select: () => Promise.resolve([]),
});

jest.mock('../models/Document', () => ({
  find: jest.fn(() => findChain()),
  countDocuments: jest.fn(() => Promise.resolve(0)),
}));

jest.mock('../models/ChatMessage', () => ({
  countDocuments: jest.fn(() => Promise.resolve(0)),
  find: jest.fn(() => ({ sort: () => ({ limit: () => ({ select: () => Promise.resolve([]) }) }) })),
}));

jest.mock('../models/ChatSession', () => ({
  find: jest.fn(() => ({ populate: () => ({ sort: () => Promise.resolve([]) }) })),
}));

let app;
let authHeader = {};

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  delete require.cache[require.resolve('../server')];
  app = require('../server');
  const { initDb } = require('../db/sqlite');
  await initDb();
  await require('../routes/settingsRoutes').initSettings();
  // Register a test user and grab a JWT for all protected routes
  const unique = 'tester_' + Date.now();
  const reg = await request(app).post('/api/auth/register').send({ username: unique, password: 'testpass123' });
  const token = reg.body.token;
  authHeader = { Authorization: 'Bearer ' + token };
  // Seed the default admin (server startup does this too; ensure it here for determinism)
  await require('../routes/auth').ensureDefaultAdmin();
});

describe('Basic routes', () => {
  test('GET /ping', async () => {
    const res = await request(app).get('/ping');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe('Auth', () => {
  const adminUser = process.env.ADMIN_USERNAME || 'admin';
  const adminPass = process.env.ADMIN_PASSWORD || 'admin';

  test('default admin can log in', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: adminUser, password: adminPass });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.token).toBeDefined();
    expect(res.body.user.role).toBe('admin');
  });

  test('wrong password is rejected with 401', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: adminUser, password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });
});

describe('Settings API', () => {
  test('GET /api/settings returns defaults', async () => {
    const res = await request(app).get('/api/settings').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.settings).toBeDefined();
    expect(res.body.settings.modelName).toBeDefined();
  });

  test('PUT /api/settings updates values', async () => {
    const res = await request(app)
      .put('/api/settings')
      .set(authHeader)
      .send({ settings: { temperature: 0.3 } })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(200);
    const getRes = await request(app).get('/api/settings').set(authHeader);
    expect(getRes.body.settings.temperature).toBe(0.3);
  });

  test('GET /api/settings/models returns available models', async () => {
    const res = await request(app).get('/api/settings/models').set(authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.models)).toBe(true);
    // The library starts empty on machines without any configured GGUF models.
    for (const model of res.body.models) {
      expect(model).toHaveProperty('name');
      expect(model).toHaveProperty('provider');
    }
  });

  test('PUT /api/settings with invalid payload returns 400', async () => {
    const res = await request(app)
      .put('/api/settings')
      .set(authHeader)
      .send({ settings: 123 })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('PATCH /api/settings/:key updates a single setting value', async () => {
    const res = await request(app)
      .patch('/api/settings/temperature')
      .set(authHeader)
      .send({ value: 0.25 })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const getRes = await request(app).get('/api/settings').set(authHeader);
    expect(getRes.body.settings.temperature).toBe(0.25);
  });

  test('PATCH /api/settings/:key validates type', async () => {
    const res = await request(app)
      .patch('/api/settings/enableStreaming')
      .set(authHeader)
      .send({ value: 'not-a-boolean' })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('PATCH /api/settings/llamaCppEmbeddingModel persists the value', async () => {
    const res = await request(app)
      .patch('/api/settings/llamaCppEmbeddingModel')
      .set(authHeader)
      .send({ value: 'nomic-embed-text' })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const getRes = await request(app).get('/api/settings').set(authHeader);
    expect(getRes.body.settings.llamaCppEmbeddingModel).toBe('nomic-embed-text');
  });

  test('PATCH /api/settings/llamaCppEmbeddingModel rejects a .gguf path', async () => {
    const res = await request(app)
      .patch('/api/settings/llamaCppEmbeddingModel')
      .set(authHeader)
      .send({ value: 'C:/models/embed.gguf' })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});

describe('Document API', () => {
  test('GET /api/documents returns empty list initially', async () => {
    const res = await request(app).get('/api/documents').set(authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.documents)).toBe(true);
    expect(res.body.documents.length).toBe(0);
  });
});

describe('Document Management (EPIC 3)', () => {
  const waitFor = async (predicate, { timeoutMs = 10000, intervalMs = 200 } = {}) => {
    const start = Date.now();
    let lastError;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        const result = await predicate();
        if (result) return result;
      } catch (e) {
        lastError = e;
      }
      if (Date.now() - start > timeoutMs) {
        throw lastError || new Error('waitFor timeout');
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  };

  test('Upload, process, retrieve, and delete a document', async () => {
    // Upload a small TXT document
    const uploadRes = await request(app)
      .post('/api/documents/upload')
      .set(authHeader)
      .attach('document', Buffer.from('Hello world. This is a test document for chunking.'), 'sample.txt');
    expect(uploadRes.status).toBe(202);
    expect(uploadRes.body.success).toBe(true);
    expect(uploadRes.body.document?._id).toBeDefined();
    const documentId = uploadRes.body.document._id;

    // Wait for processing to complete (status becomes processed)
    await waitFor(async () => {
      const res = await request(app).get('/api/documents').set(authHeader);
      expect(res.status).toBe(200);
      const doc = res.body.documents.find((d) => d._id === documentId);
      return doc && (doc.status === 'processed' || doc.status === 'error') ? doc : undefined;
    });

    // Get document content
    const contentRes = await request(app).get(`/api/documents/${documentId}/content`).set(authHeader);
    expect(contentRes.status).toBe(200);
    expect(contentRes.body.success).toBe(true);
    expect(typeof contentRes.body.content).toBe('string');
    expect(contentRes.body.content.length).toBeGreaterThan(0);

    // Get document chunks
    const chunksRes = await request(app).get(`/api/documents/${documentId}/chunks`).set(authHeader);
    expect(chunksRes.status).toBe(200);
    expect(chunksRes.body.success).toBe(true);
    expect(Array.isArray(chunksRes.body.chunks)).toBe(true);
    expect(chunksRes.body.chunks.length).toBeGreaterThan(0);
    expect(chunksRes.body.chunks[0]).toHaveProperty('_id');
    expect(chunksRes.body.chunks[0]).toHaveProperty('content');
    expect(chunksRes.body.chunks[0]).toHaveProperty('chunkIndex');

    // Delete document
    const delRes = await request(app).delete(`/api/documents/${documentId}`).set(authHeader);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);

    // Verify it is gone
    const listAfter = await request(app).get('/api/documents').set(authHeader);
    expect(listAfter.status).toBe(200);
    expect(listAfter.body.documents.find((d) => d._id === documentId)).toBeUndefined();
  });
});

describe('Dashboard API', () => {
  test('GET /api/dashboard/stats returns stats', async () => {
    const res = await request(app).get('/api/dashboard/stats').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.stats).toBeDefined();
  });

  test('GET /api/dashboard/recent-documents returns last 5 docs', async () => {
    // Upload two docs to ensure there is data
    await request(app).post('/api/documents/upload').set(authHeader).attach('document', Buffer.from('Doc A content.'), 'a.txt');
    await request(app).post('/api/documents/upload').set(authHeader).attach('document', Buffer.from('Doc B content.'), 'b.txt');
    const res = await request(app).get('/api/dashboard/recent-documents').set(authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.documents)).toBe(true);
  });

  test('GET /api/dashboard/recent-queries returns last 5 queries', async () => {
    // Create a session and send a question to generate a user message
    const up = await request(app).post('/api/documents/upload').set(authHeader).attach('document', Buffer.from('Q doc.'), 'q.txt');
    const docId = up.body.document._id;
    const createRes = await request(app).post('/api/chat-sessions').set(authHeader).send({ name: 'Dash Test', documentIds: [docId] }).set('Content-Type', 'application/json');
    const sessionId = createRes.body.session.id || createRes.body.session._id || createRes.body.session?.id;
    await request(app).post(`/api/chat-sessions/${sessionId}/messages`).set(authHeader).send({ question: 'Recent query check?' }).set('Content-Type', 'application/json');
    const res = await request(app).get('/api/dashboard/recent-queries').set(authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.queries)).toBe(true);
  });
});

describe('Chat & Query System (EPIC 4)', () => {
  test('Create a session, ask a question, list messages, and delete the session', async () => {
    // First, upload a tiny TXT doc to ensure there is context
    const uploadRes = await request(app)
      .post('/api/documents/upload')
      .set(authHeader)
      .attach('document', Buffer.from('Chat test document. It mentions Orca model and GPT-4.'), 'chat.txt');
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document._id;

    // Create session with that document
    const createRes = await request(app)
      .post('/api/chat-sessions')
      .set(authHeader)
      .send({ name: 'Test Session', documentIds: [docId] })
      .set('Content-Type', 'application/json');
    expect(createRes.status).toBe(200);
    expect(createRes.body.success).toBe(true);
    const sessionId = createRes.body.session.id || createRes.body.session._id || createRes.body.session?.id;
    expect(sessionId).toBeDefined();

    // Ask a question
    const askRes = await request(app)
      .post(`/api/chat-sessions/${sessionId}/messages`)
      .set(authHeader)
      .send({ question: 'What does the document say about Orca?' })
      .set('Content-Type', 'application/json');
    expect(askRes.status).toBe(200);
    expect(askRes.body.success).toBe(true);
    expect(askRes.body.assistantMessage?.content).toBeDefined();

    // List messages
    const listMsgs = await request(app).get(`/api/chat-sessions/${sessionId}/messages`).set(authHeader);
    expect(listMsgs.status).toBe(200);
    expect(Array.isArray(listMsgs.body.messages)).toBe(true);
    expect(listMsgs.body.messages.length).toBeGreaterThanOrEqual(2); // user + assistant

    // Delete session
    const delRes = await request(app).delete(`/api/chat-sessions/${sessionId}`).set(authHeader);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
  });

  test('The answer keeps the model that produced it', async () => {
    const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
    const createRes = await request(app)
      .post('/api/chat-sessions')
      .set(authHeader)
      .send({ name: 'Model attribution', documentIds: [] })
      .set('Content-Type', 'application/json');
    const sessionId = createRes.body.session.id || createRes.body.session._id;
    const userId = createRes.body.session.user_id;

    const created = await ChatMessageRepo.create({
      sessionId,
      userId,
      type: 'assistant',
      content: 'Hi',
      model: 'llamacpp:Qwen3-4B-Thinking-2507-Q8_0',
    });
    expect(created.model).toBe('llamacpp:Qwen3-4B-Thinking-2507-Q8_0');

    const messages = await ChatMessageRepo.listBySessionId(sessionId, userId);
    const assistant = messages.find((m) => m.type === 'assistant');
    expect(assistant?.model).toBe('llamacpp:Qwen3-4B-Thinking-2507-Q8_0');

    await request(app).delete(`/api/chat-sessions/${sessionId}`).set(authHeader);
  });

  test('Deleting a question removes it and everything after it', async () => {
    const createRes = await request(app)
      .post('/api/chat-sessions')
      .set(authHeader)
      .send({ name: 'Edit question', documentIds: [] })
      .set('Content-Type', 'application/json');
    const sessionId = createRes.body.session.id || createRes.body.session._id;
    const userId = createRes.body.session.user_id;

    const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
    await ChatMessageRepo.create({ sessionId, userId, type: 'user', content: 'first' });
    await ChatMessageRepo.create({ sessionId, userId, type: 'assistant', content: 'answer' });
    await ChatMessageRepo.create({ sessionId, userId, type: 'user', content: 'second' });

    const list = await request(app).get(`/api/chat-sessions/${sessionId}/messages`).set(authHeader);
    expect(list.body.messages.length).toBe(3);
    const firstId = list.body.messages[0].id;

    const del = await request(app).delete(`/api/chat-sessions/${sessionId}/messages/${firstId}`).set(authHeader);
    expect(del.status).toBe(200);
    expect(del.body.success).toBe(true);
    expect(del.body.removed).toBe(3);

    const after = await request(app).get(`/api/chat-sessions/${sessionId}/messages`).set(authHeader);
    expect(after.body.messages.length).toBe(0);

    await request(app).delete(`/api/chat-sessions/${sessionId}`).set(authHeader);
  });
});

