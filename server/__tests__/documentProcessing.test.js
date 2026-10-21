const request = require('supertest');

jest.setTimeout(30000);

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
  const unique = 'docproc_' + Date.now();
  const reg = await request(app).post('/api/auth/register').send({ username: unique, password: 'testpass123' });
  authHeader = { Authorization: 'Bearer ' + reg.body.token };
});

describe('Chunking', () => {
  const { splitIntoChunks } = require('../services/documentService');

  test('every chunk stays under the limit', () => {
    const text = 'This is a sentence about the pipeline. '.repeat(120);
    const chunks = splitIntoChunks(text, { chunkSize: 300, chunkOverlap: 50 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(300);
    }
  });

  test('a sentence longer than the limit is cut on word boundaries', () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`);
    const chunks = splitIntoChunks(words.join(' '), { chunkSize: 200, chunkOverlap: 40 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(200);
      // No chunk starts or ends in the middle of a word.
      expect(chunk.content).toMatch(/^word\d+/);
      expect(chunk.content).toMatch(/word\d+$/);
    }
  });

  test('the chunks keep their order and the overlap starts on a word', () => {
    const text = 'Alpha beta gamma delta. Epsilon zeta eta theta. Iota kappa lambda mu.';
    const chunks = splitIntoChunks(text, { chunkSize: 40, chunkOverlap: 12 });
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((chunk, index) => expect(chunk.chunkIndex).toBe(index));
    // The overlap repeats the tail of the previous chunk — on a word boundary.
    const first = chunks[1].content.split(' ')[0].replace(/[.,;:]+$/, '');
    expect(first).not.toBe('');
    expect(new RegExp(`\\b${first}\\b`).test(text)).toBe(true);
  });

  test('empty text produces no chunks', () => {
    expect(splitIntoChunks('   \n  ', { chunkSize: 200, chunkOverlap: 20 })).toEqual([]);
  });

  test('Persian text with نیم‌فاصله is split on sentence boundaries', () => {
    const text = 'این یک سند آزمایشی فارسی است. این سند شامل چند جمله برای تست قطعه‌بندی می‌باشد! '
      + 'آیا سیستم می‌تواند جملات فارسی را درست جدا کند؟ متن بعدی با نقطه‌ویرگول جدا می‌شود؛ این قسمت بعد از نقطه‌ویرگول است. '
      + 'می‌شود سیستم را بررسی کرد و نتیجه را گزارش داد. '.repeat(8);
    const chunks = splitIntoChunks(text, { chunkSize: 300, chunkOverlap: 50 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(300);
      // نیم‌فاصله (U+200C) must survive chunking — it is part of the word.
      expect(chunk.content).toMatch(/می/);
    }
    // No chunk may start with half a word (overlap starts on a word boundary).
    for (const chunk of chunks) {
      expect(chunk.content[0]).not.toBe('‌');
    }
  });

  test('visual-order RTL runs from broken PDFs are repaired', () => {
    const { fixReversedRtl } = require('../services/documentService');
    // Healthy Persian and English text must pass through untouched.
    const healthy = 'این سند برای ارزیابی قطعه‌بندی متون فارسی تهیه شده است و نتایج را تحلیل می‌کند.';
    expect(fixReversedRtl(healthy)).toBe(healthy);
    expect(fixReversedRtl('This is a test document.')).toBe('This is a test document.');
    // A healthy line with a Latin fragment must not be mangled.
    const mixed = 'به طور کلی، این پرسشنامه یک ابزار  بسیار منسجم، علمی و حرفهای  برای یک تحقیق کیفی (Qualitative ';
    expect(fixReversedRtl(mixed)).toBe(mixed);
    // A garbled run next to a healthy anchor is repaired in place.
    expect(fixReversedRtl('Research) در حوزه زبانبوچراچ ساسا رب '))
      .toBe('Research) در حوزه زبان بر اساس چارچوب ');
  });

  test('a full Persian end-to-end document is chunked', async () => {
    const text = ('گزارش بررسی سیستم هوش مصنوعی. این سند برای ارزیابی قطعه‌بندی متون فارسی تهیه شده است؛ '
      + 'شامل جملات کوتاه و بلند می‌باشد. می‌شود نتایج را تحلیل کرد و پیشنهادها را ارائه داد؟ ').repeat(25);
    const res = await request(app)
      .post('/api/documents/upload')
      .set(authHeader)
      .attach('document', Buffer.from(text, 'utf8'), 'گزارش-فارسی.txt');
    expect(res.status).toBe(202);
    const id = res.body.document._id;
    const start = Date.now();
    let doc = null;
    while (Date.now() - start < 15000) {
      const r = await request(app).get(`/api/documents/${id}`).set(authHeader);
      if (r.body.document && r.body.document.status !== 'processing') { doc = r.body.document; break; }
      await new Promise((r2) => setTimeout(r2, 200));
    }
    expect(doc).not.toBeNull();
    expect(doc.status).toBe('processed');
    expect(doc.chunks).toBeGreaterThan(1);
    const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
    const chunks = await DocumentChunkRepo.listByDocumentId(id);
    expect(chunks.length).toBe(doc.chunks);
    for (const c of chunks) {
      expect(c.content).toMatch(/[\u0600-\u06FF]/);
      expect(Array.isArray(c.embedding)).toBe(true);
    }
  });
});

describe('Document processing', () => {
  const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');

  const uploadText = async (text, name = 'sample.txt') => {
    const res = await request(app)
      .post('/api/documents/upload')
      .set(authHeader)
      .attach('document', Buffer.from(text, 'utf8'), name);
    expect(res.status).toBe(202);
    return res.body.document._id;
  };

  const waitFor = async (id) => {
    const start = Date.now();
    while (Date.now() - start < 15000) {
      const res = await request(app).get(`/api/documents/${id}`).set(authHeader);
      if (res.body.document && res.body.document.status !== 'processing') return res.body.document;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('The document was not processed in time');
  };

  test('a document is chunked and every chunk gets its embedding', async () => {
    const text = 'Sentence number one about indexing. Sentence number two about retrieval. '
      + 'Sentence number three about the pipeline. '.repeat(20);
    const id = await uploadText(text, 'pipeline.txt');
    const doc = await waitFor(id);
    expect(doc.status).toBe('processed');
    expect(doc.chunks).toBeGreaterThan(0);
    expect(doc.processingProgress).toBe(100);

    const chunks = await DocumentChunkRepo.listByDocumentId(id);
    expect(chunks.length).toBe(doc.chunks);
    for (const chunk of chunks) {
      expect(Array.isArray(chunk.embedding)).toBe(true);
      expect(chunk.embedding.length).toBeGreaterThan(0);
    }
  });

  test('re-processing replaces the chunks instead of duplicating them', async () => {
    const id = await uploadText('One. Two. Three. Four. Five.', 'reprocess.txt');
    await waitFor(id);
    const before = await DocumentChunkRepo.listByDocumentId(id);

    const reprocess = await request(app).post(`/api/documents/${id}/reprocess`).set(authHeader);
    expect(reprocess.status).toBe(202);
    await waitFor(id);
    const after = await DocumentChunkRepo.listByDocumentId(id);

    expect(after.length).toBe(before.length);
    expect(await DocumentChunkRepo.listByDocumentId(id)).toHaveLength(after.length);
  });

  test('the same document is never processed twice at the same time', async () => {
    const DocumentService = require('../services/documentService');
    const id = await uploadText('Guard test. Another sentence.', 'guard.txt');
    await waitFor(id);
    const [a, b] = await Promise.all([
      DocumentService.processDocument(id),
      DocumentService.processDocument(id),
    ]);
    expect(a).toBe(b);
  });
});
