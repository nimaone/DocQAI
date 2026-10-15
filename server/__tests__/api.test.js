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

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../server')];
  app = require('../server');
  const { initDb } = require('../db/sqlite');
  await initDb();
  await require('../routes/settingsRoutes').initSettings();
});

describe('Basic routes', () => {
  test('GET /ping', async () => {
    const res = await request(app).get('/ping');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe('Settings API', () => {
  test('GET /api/settings returns defaults', async () => {
    const res = await request(app).get('/api/settings');
    expect(res.status).toBe(200);
    expect(res.body.settings).toBeDefined();
    expect(res.body.settings.modelName).toBeDefined();
  });

  test('PUT /api/settings updates values', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ settings: { temperature: 0.3 } })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(200);
    const getRes = await request(app).get('/api/settings');
    expect(getRes.body.settings.temperature).toBe(0.3);
  });

  test('GET /api/settings/models returns available models', async () => {
    const res = await request(app).get('/api/settings/models');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.models)).toBe(true);
    expect(res.body.models.length).toBeGreaterThan(0);
    expect(res.body.models[0]).toHaveProperty('name');
  });

  test('PUT /api/settings with invalid payload returns 400', async () => {
    const res = await request(app)
      .put('/api/settings')
      .send({ settings: 123 })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('PATCH /api/settings/:key updates a single setting value', async () => {
    const res = await request(app)
      .patch('/api/settings/temperature')
      .send({ value: 0.25 })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const getRes = await request(app).get('/api/settings');
    expect(getRes.body.settings.temperature).toBe(0.25);
  });

  test('PATCH /api/settings/:key validates type', async () => {
    const res = await request(app)
      .patch('/api/settings/enableStreaming')
      .send({ value: 'not-a-boolean' })
      .set('Content-Type', 'application/json');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});

describe('Document API', () => {
  test('GET /api/documents returns empty list initially', async () => {
    const res = await request(app).get('/api/documents');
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
      .attach('document', Buffer.from('Hello world. This is a test document for chunking.'), 'sample.txt');
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.success).toBe(true);
    expect(uploadRes.body.document?._id).toBeDefined();
    const documentId = uploadRes.body.document._id;

    // Wait for processing to complete (status becomes processed)
    await waitFor(async () => {
      const res = await request(app).get('/api/documents');
      expect(res.status).toBe(200);
      const doc = res.body.documents.find((d) => d._id === documentId);
      return doc && (doc.status === 'processed' || doc.status === 'error') ? doc : undefined;
    });

    // Get document content
    const contentRes = await request(app).get(`/api/documents/${documentId}/content`);
    expect(contentRes.status).toBe(200);
    expect(contentRes.body.success).toBe(true);
    expect(typeof contentRes.body.content).toBe('string');
    expect(contentRes.body.content.length).toBeGreaterThan(0);

    // Get document chunks
    const chunksRes = await request(app).get(`/api/documents/${documentId}/chunks`);
    expect(chunksRes.status).toBe(200);
    expect(chunksRes.body.success).toBe(true);
    expect(Array.isArray(chunksRes.body.chunks)).toBe(true);
    expect(chunksRes.body.chunks.length).toBeGreaterThan(0);
    expect(chunksRes.body.chunks[0]).toHaveProperty('_id');
    expect(chunksRes.body.chunks[0]).toHaveProperty('content');
    expect(chunksRes.body.chunks[0]).toHaveProperty('chunkIndex');

    // Delete document
    const delRes = await request(app).delete(`/api/documents/${documentId}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);

    // Verify it is gone
    const listAfter = await request(app).get('/api/documents');
    expect(listAfter.status).toBe(200);
    expect(listAfter.body.documents.find((d) => d._id === documentId)).toBeUndefined();
  });
});

describe('Dashboard API', () => {
  test('GET /api/dashboard/stats returns stats', async () => {
    const res = await request(app).get('/api/dashboard/stats');
    expect(res.status).toBe(200);
    expect(res.body.stats).toBeDefined();
  });

  test('GET /api/dashboard/recent-documents returns last 5 docs', async () => {
    // Upload two docs to ensure there is data
    await request(app).post('/api/documents/upload').attach('document', Buffer.from('Doc A content.'), 'a.txt');
    await request(app).post('/api/documents/upload').attach('document', Buffer.from('Doc B content.'), 'b.txt');
    const res = await request(app).get('/api/dashboard/recent-documents');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.documents)).toBe(true);
  });

  test('GET /api/dashboard/recent-queries returns last 5 queries', async () => {
    // Create a session and send a question to generate a user message
    const up = await request(app).post('/api/documents/upload').attach('document', Buffer.from('Q doc.'), 'q.txt');
    const docId = up.body.document._id;
    const createRes = await request(app).post('/api/chat-sessions').send({ name: 'Dash Test', documentIds: [docId] }).set('Content-Type', 'application/json');
    const sessionId = createRes.body.session.id || createRes.body.session._id || createRes.body.session?.id;
    await request(app).post(`/api/chat-sessions/${sessionId}/messages`).send({ question: 'Recent query check?' }).set('Content-Type', 'application/json');
    const res = await request(app).get('/api/dashboard/recent-queries');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.queries)).toBe(true);
  });
});

describe('Chat & Query System (EPIC 4)', () => {
  test('Create a session, ask a question, list messages, and delete the session', async () => {
    // First, upload a tiny TXT doc to ensure there is context
    const uploadRes = await request(app)
      .post('/api/documents/upload')
      .attach('document', Buffer.from('Chat test document. It mentions Orca model and GPT-4.'), 'chat.txt');
    expect(uploadRes.status).toBe(200);
    const docId = uploadRes.body.document._id;

    // Create session with that document
    const createRes = await request(app)
      .post('/api/chat-sessions')
      .send({ name: 'Test Session', documentIds: [docId] })
      .set('Content-Type', 'application/json');
    expect(createRes.status).toBe(200);
    expect(createRes.body.success).toBe(true);
    const sessionId = createRes.body.session.id || createRes.body.session._id || createRes.body.session?.id;
    expect(sessionId).toBeDefined();

    // Ask a question
    const askRes = await request(app)
      .post(`/api/chat-sessions/${sessionId}/messages`)
      .send({ question: 'What does the document say about Orca?' })
      .set('Content-Type', 'application/json');
    expect(askRes.status).toBe(200);
    expect(askRes.body.success).toBe(true);
    expect(askRes.body.assistantMessage?.content).toBeDefined();

    // List messages
    const listMsgs = await request(app).get(`/api/chat-sessions/${sessionId}/messages`);
    expect(listMsgs.status).toBe(200);
    expect(Array.isArray(listMsgs.body.messages)).toBe(true);
    expect(listMsgs.body.messages.length).toBeGreaterThanOrEqual(2); // user + assistant

    // Delete session
    const delRes = await request(app).delete(`/api/chat-sessions/${sessionId}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
  });
});


