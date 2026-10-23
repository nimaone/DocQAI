/**
 * The sqlite-vec index: KNN correctness against the JS cosine, the sync hooks
 * (insert / replace / delete) and the incremental backfill.
 *
 * The tests run against the real extension on the in-memory test database.
 * They are skipped when the extension cannot load (a platform without a
 * prebuilt vec0 binary): the app then uses the JS scan everywhere anyway.
 */

const { initDb, run } = require('../db/sqlite');
const vecIndex = require('../db/vecIndex');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');

// The skip decision has to be taken when the file is loaded (before any
// beforeAll could run), so it can only look at the binary being there. A
// binary that exists but fails to LOAD surfaces as a failing test with the
// reason — that is information, not noise.
let hasBinary = false;
try {
  require('sqlite-vec').getLoadablePath();
  hasBinary = true;
} catch { /* no prebuilt vec0 for this platform */ }

let extensionOk = false;

beforeAll(async () => {
  await initDb();
  extensionOk = await vecIndex.ensureReady();
});

/** Plain JS cosine — the value the KNN path has to reproduce. */
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

(hasBinary ? describe : describe.skip)('vecIndex (sqlite-vec)', () => {
  const query = [1, 0, 0, 0];

  beforeAll(() => {
    // A load that failed despite the binary being present is a real problem:
    // say why instead of failing every test with a cryptic error.
    if (!extensionOk) {
      throw new Error(`sqlite-vec failed to load: ${vecIndex.unavailableReason()}`);
    }
  });

  beforeEach(async () => {
    // A clean index: drop the dim tables of the previous test.
    for (const t of await vecIndex.stats()) await run(`DROP TABLE ${t.name}`);
    await vecIndex.reloadTables();
    // The chunk rows need their parent rows (foreign keys are on).
    await run(`INSERT OR IGNORE INTO users (id, username, password_hash, role, created_at)
               VALUES ('u1', 'u1', 'x', 'user', '2026-01-01')`);
    for (const doc of ['dA', 'dB', 'dBack']) {
      await run(`INSERT OR IGNORE INTO documents (id, user_id, name, originalName, type, size, filePath, status, createdAt, updatedAt)
                 VALUES (?, 'u1', ?, ?, 'txt', 1, 'C:\\x', 'processed', '2026-01-01', '2026-01-01')`,
        [doc, doc, doc]);
    }
    await run(`DELETE FROM document_chunks`);
  });

  test('KNN ranks like the JS cosine and stays inside the document scope', async () => {
    await vecIndex.insertChunks([
      { id: 'v1', documentId: 'dA', embedding: [1, 0, 0, 0] },
      { id: 'v2', documentId: 'dA', embedding: [0, 1, 0, 0] },
      { id: 'v3', documentId: 'dB', embedding: [0.9, 0.1, 0, 0] },
    ]);

    const onlyA = await vecIndex.knnSearch(query, ['dA'], 10);
    expect(onlyA.map((h) => h.id)).toEqual(['v1', 'v2']);

    const both = await vecIndex.knnSearch(query, ['dA', 'dB'], 10);
    expect(both.map((h) => h.id)).toEqual(['v1', 'v3', 'v2']);
    // The similarity is the cosine, not another distance scale.
    expect(both[0].similarity).toBeCloseTo(cosine(query, [1, 0, 0, 0]), 5);
    expect(both[1].similarity).toBeCloseTo(cosine(query, [0.9, 0.1, 0, 0]), 5);
  });

  test('an unknown dimension is not served (the JS scan takes over)', async () => {
    expect(await vecIndex.hasTable(4)).toBe(false);
    expect(await vecIndex.knnSearch([1, 0, 0, 0], ['dA'], 10)).toBeNull();
  });

  test('removeDocument drops only the vectors of that document', async () => {
    await vecIndex.insertChunks([
      { id: 'k1', documentId: 'dA', embedding: [1, 0, 0, 0] },
      { id: 'k2', documentId: 'dB', embedding: [1, 0, 0, 0] },
    ]);
    await vecIndex.removeDocument('dA');
    const hits = await vecIndex.knnSearch(query, ['dA', 'dB'], 10);
    expect(hits.map((h) => h.id)).toEqual(['k2']);
  });

  test('syncEmbeddings replaces the vector of a chunk (vec0 has no UPDATE)', async () => {
    // A chunk row + a first vector…
    await run(
      `INSERT INTO document_chunks (id, documentId, content, chunkIndex, metadata, createdAt, updatedAt)
       VALUES ('r1', 'dA', 'text', 0, '{}', '2026-01-01', '2026-01-01')`
    );
    await vecIndex.insertChunks([{ id: 'r1', documentId: 'dA', embedding: [0, 1, 0, 0] }]);
    // …then the lazy backfill rewrites it to point somewhere else.
    await vecIndex.syncEmbeddings([{ id: 'r1', embedding: [1, 0, 0, 0] }]);
    const hits = await vecIndex.knnSearch(query, ['dA'], 10);
    expect(hits).toHaveLength(1);
    expect(hits[0].similarity).toBeCloseTo(1, 5);
  });

  test('backfill indexes the stored embeddings once (incremental)', async () => {
    // Rows from a time before the index existed: written directly, so the
    // repo sync hook of insertMany (which indexes as it writes) is bypassed.
    const { encodeEmbedding } = require('../services/embeddingService');
    for (const [id, content, vector] of [
      ['b1', 'one', [1, 0, 0, 0]],
      ['b2', 'two', [0, 1, 0, 0]],
    ]) {
      await run(
        `INSERT INTO document_chunks (id, documentId, content, chunkIndex, metadata, embedding, createdAt, updatedAt)
         VALUES (?, 'dBack', ?, 0, '{}', ?, '2026-01-01', '2026-01-01')`,
        [id, content, encodeEmbedding(vector)]
      );
    }
    const first = await vecIndex.backfill();
    expect(first.inserted).toBe(2);
    // The second pass finds nothing new.
    const second = await vecIndex.backfill();
    expect(second.inserted).toBe(0);

    const hits = await vecIndex.knnSearch(query, ['dBack'], 10);
    expect(hits.map((h) => h.similarity)).toEqual([
      expect.closeTo(1, 5),
      expect.closeTo(0, 5),
    ]);
  });
});
