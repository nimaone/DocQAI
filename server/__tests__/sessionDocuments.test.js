/**
 * The document scope of a session is replaceable: the chat page syncs the
 * document picker into the active session (PATCH /:id/documents), so a
 * question never retrieves over the stale — or empty — set the session was
 * created with.
 */

const request = require('supertest');

jest.setTimeout(30000);

jest.mock('../models/Document', () => ({
  find: jest.fn(() => ({ sort: () => Promise.resolve([]), select: () => Promise.resolve([]) })),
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
let authHeader;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  delete require.cache[require.resolve('../server')];
  app = require('../server');
  const { initDb } = require('../db/sqlite');
  await initDb();
  await require('../routes/settingsRoutes').initSettings();
  const unique = 'docsynctest_' + Date.now();
  const reg = await request(app).post('/api/auth/register').send({ username: unique, password: 'testpass123' });
  authHeader = { Authorization: 'Bearer ' + reg.body.token };
});

async function seedDoc(userId, name) {
  const { DocumentRepo } = require('../sqlite_repos/documents');
  return DocumentRepo.create({ userId, name, originalName: name, type: 'txt', size: 10, filePath: 'unused.txt' });
}

describe('PATCH /api/chat-sessions/:id/documents', () => {
  let userId;
  let sessionId;

  beforeAll(async () => {
    const me = await request(app).get('/ping'); // app warm-up
    const { run, get } = require('../db/sqlite');
    const row = await get(`SELECT id FROM users WHERE username LIKE 'docsynctest_%' ORDER BY created_at DESC LIMIT 1`);
    userId = row.id;
    // The exact scenario that broke: a session created without documents.
    const created = await request(app).post('/api/chat-sessions').set(authHeader).send({ name: 'empty start', documentIds: [] });
    sessionId = created.body.session.id;
  });

  test('a document-less session gains its scope from the picker sync', async () => {
    const doc = await seedDoc(userId, 'طلا.txt');
    const res = await request(app)
      .patch(`/api/chat-sessions/${sessionId}/documents`)
      .set(authHeader)
      .send({ documentIds: [doc.id] });

    expect(res.status).toBe(200);
    expect(res.body.session.documents.map((d) => d.id)).toEqual([doc.id]);

    // The session the questions go through now holds the document.
    const fetched = await request(app).get(`/api/chat-sessions/${sessionId}/messages`).set(authHeader);
    expect(fetched.status).toBe(200);
  });

  test('an empty array clears the scope (RAG-less chat)', async () => {
    const res = await request(app)
      .patch(`/api/chat-sessions/${sessionId}/documents`)
      .set(authHeader)
      .send({ documentIds: [] });
    expect(res.status).toBe(200);
    expect(res.body.session.documents).toEqual([]);
  });

  test('unknown document ids are rejected', async () => {
    const res = await request(app)
      .patch(`/api/chat-sessions/${sessionId}/documents`)
      .set(authHeader)
      .send({ documentIds: ['doc_does_not_exist'] });
    expect(res.status).toBe(400);
  });

  test('a non-array body is rejected', async () => {
    const res = await request(app)
      .patch(`/api/chat-sessions/${sessionId}/documents`)
      .set(authHeader)
      .send({ documentIds: 'doc_1' });
    expect(res.status).toBe(400);
  });

  test('another user cannot touch the scope of a foreign session', async () => {
    const otherReg = await request(app).post('/api/auth/register')
      .send({ username: 'otherdocsync_' + Date.now(), password: 'testpass123' });
    const res = await request(app)
      .patch(`/api/chat-sessions/${sessionId}/documents`)
      .set({ Authorization: 'Bearer ' + otherReg.body.token })
      .send({ documentIds: [] });
    expect(res.status).toBe(404);
  });
});
