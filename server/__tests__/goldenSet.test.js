const fs = require('fs');
const path = require('path');
const { all, initDb } = require('../db/sqlite');

const GOLDEN_FILE = path.join(__dirname, '..', 'test', 'golden', 'questions.json');
const VALID_CATEGORIES = ['single-hop', 'multi-hop', 'comparative', 'negative'];
const VALID_LANGUAGES = ['fa', 'en'];

describe('golden question set', () => {
  let golden;
  let chunkIds;
  let docIds;
  // The test database is in memory and empty: the cross-check against the
  // real corpus only runs where the corpus is loaded.
  let corpusLoaded = false;

  beforeAll(async () => {
    golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
    await initDb();
    const rows = await all('SELECT id, documentId FROM document_chunks');
    chunkIds = new Set(rows.map(r => r.id));
    docIds = new Set(rows.map(r => r.documentId));
    corpusLoaded = rows.length > 0;
  });

  test('the file is valid JSON with the questions array', () => {
    expect(Array.isArray(golden.questions)).toBe(true);
    expect(golden.questions.length).toBeGreaterThanOrEqual(50);
  });

  test('the question ids are unique', () => {
    const ids = golden.questions.map(q => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('every question has a valid shape', () => {
    for (const q of golden.questions) {
      expect(typeof q.id).toBe('string');
      expect(typeof q.question).toBe('string');
      expect(q.question.trim().length).toBeGreaterThan(5);
      expect(VALID_CATEGORIES).toContain(q.category);
      expect(VALID_LANGUAGES).toContain(q.language);
      expect(Array.isArray(q.documentIds)).toBe(true);
      expect(q.documentIds.length).toBeGreaterThan(0);
      expect(Array.isArray(q.expectedSources)).toBe(true);
    }
  });

  test('every expected source chunk exists and belongs to one of the documents', () => {
    if (!corpusLoaded) {
      // The corpus is not loaded in this environment (in-memory test database).
      return;
    }
    for (const q of golden.questions) {
      for (const id of q.expectedSources) {
        expect(chunkIds.has(id)).toBe(true);
      }
      for (const id of q.documentIds) {
        expect(docIds.has(id)).toBe(true);
      }
    }
  });

  test('a factual question expects at least one source, a negative one expects none', () => {
    for (const q of golden.questions) {
      if (q.category === 'negative') {
        expect(q.expectedSources.length).toBe(0);
      } else {
        expect(q.expectedSources.length).toBeGreaterThan(0);
      }
    }
  });

  test('the set covers both languages and every category', () => {
    const languages = new Set(golden.questions.map(q => q.language));
    const categories = new Set(golden.questions.map(q => q.category));
    expect(languages).toEqual(new Set(VALID_LANGUAGES));
    for (const category of VALID_CATEGORIES) {
      expect(categories.has(category)).toBe(true);
    }
  });

  test('the multi-hop and comparative questions have more than one source', () => {
    for (const q of golden.questions) {
      if (q.category === 'multi-hop' || q.category === 'comparative') {
        expect(q.expectedSources.length).toBeGreaterThan(1);
      }
    }
  });
});
