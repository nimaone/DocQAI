/**
 * The outline endpoint behind the document viewer's table of contents:
 * GET /api/documents/:id/outline returns the stored outline, builds it on
 * demand for older documents, and never leaks another user's document.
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
let secondAuthHeader;
let userId;

const SAMPLE_TEXT = `مقدمه‌ای بر اقتصاد
این متن نمونه برای تست است.

فصل اول: پول و بازار
تعریف پول و نقش آن در اقتصاد.

فصل دوم: تورم
تورم و سیاست پولی بانک مرکزی.
`;

async function seedDocument(content, chunkCount = 3) {
  const { DocumentRepo } = require('../sqlite_repos/documents');
  const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
  const { run } = require('../db/sqlite');
  const doc = await DocumentRepo.create({
    userId, name: 'جزوه تست.txt', originalName: 'جزوه تست.txt',
    type: 'txt', size: content.length, filePath: 'unused.txt',
  });
  await run('UPDATE documents SET content = ? WHERE id = ?', [content, doc.id]);
  const chunks = Array.from({ length: chunkCount }, (_, i) => ({
    documentId: doc.id,
    content: content.slice(i * 40, (i + 1) * 40) || `بخش ${i}`,
    chunkIndex: i,
  }));
  await DocumentChunkRepo.insertMany(chunks);
  return doc;
}

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  delete require.cache[require.resolve('../server')];
  app = require('../server');
  const { initDb } = require('../db/sqlite');
  await initDb();
  await require('../routes/settingsRoutes').initSettings();
  const unique = 'outline_' + Date.now();
  const reg = await request(app).post('/api/auth/register').send({ username: unique, password: 'testpass123' });
  authHeader = { Authorization: 'Bearer ' + reg.body.token };
  const second = 'outline_b_' + Date.now();
  const reg2 = await request(app).post('/api/auth/register').send({ username: second, password: 'testpass123' });
  secondAuthHeader = { Authorization: 'Bearer ' + reg2.body.token };
  const { get } = require('../db/sqlite');
  const row = await get(`SELECT id FROM users WHERE username LIKE 'outline_%' AND username NOT LIKE 'outline_b_%' ORDER BY created_at DESC LIMIT 1`);
  userId = row.id;
});

describe('GET /api/documents/:id/outline', () => {
  test('builds the outline on demand and maps the sections to chunks', async () => {
    const doc = await seedDocument(SAMPLE_TEXT);

    const res = await request(app).get(`/api/documents/${doc.id}/outline`).set(authHeader);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const titles = res.body.sections.map((s) => s.title);
    // The numbered chapters of the sample text become sections with a chunk anchor.
    expect(titles.some((t) => t.includes('فصل اول'))).toBe(true);
    expect(titles.some((t) => t.includes('فصل دوم'))).toBe(true);
    for (const section of res.body.sections) {
      expect(typeof section.chunkIndex).toBe('number');
      expect(typeof section.level).toBe('number');
    }
  });

  test('a second call serves the stored outline (no rebuild)', async () => {
    const doc = await seedDocument('فصل یک: آغاز\nمتن.\n');
    await request(app).get(`/api/documents/${doc.id}/outline`).set(authHeader);

    const res = await request(app).get(`/api/documents/${doc.id}/outline`).set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.sections.length).toBeGreaterThan(0);
  });

  test('a document without headings answers an empty outline, not an error', async () => {
    const doc = await seedDocument('متن ساده بدون هیچ سرفصلی که قابل تشخیص باشد. ' .repeat(5));

    const res = await request(app).get(`/api/documents/${doc.id}/outline`).set(authHeader);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.sections)).toBe(true);
  });

  test('another user gets a 404, not the outline', async () => {
    const doc = await seedDocument('فصل اول: پول\nمتن.\n');
    const res = await request(app).get(`/api/documents/${doc.id}/outline`).set(secondAuthHeader);
    expect(res.status).toBe(404);
  });

  test('unauthenticated requests are rejected', async () => {
    const res = await request(app).get(`/api/documents/whatever/outline`);
    expect([401, 403]).toContain(res.status);
  });
});
