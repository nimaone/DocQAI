const { SemanticCache, cosineSimilarity } = require('../services/semanticCache');

const vec = (...values) => values;
const norm = (v) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
};

describe('semantic cache', () => {
  let cache;

  beforeEach(() => {
    cache = new SemanticCache();
  });

  test('cosine similarity of normalized vectors', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBeNaN();
  });

  test('a stored answer is returned for a similar question', () => {
    const q = norm(vec(1, 0, 0));
    cache.store('scope', q, { answer: 'the answer' });
    const hit = cache.lookup('scope', q, { threshold: 0.95 });
    expect(hit).not.toBeNull();
    expect(hit.payload.answer).toBe('the answer');
    expect(hit.similarity).toBeCloseTo(1);
  });

  test('a different question misses the cache', () => {
    cache.store('scope', norm(vec(1, 0, 0)), { answer: 'A' });
    const hit = cache.lookup('scope', norm(vec(0, 1, 0)), { threshold: 0.95 });
    expect(hit).toBeNull();
  });

  test('the scope is the boundary: another session never sees the answer', () => {
    const q = norm(vec(1, 0, 0));
    cache.store('user1::session1::doc1', q, { answer: 'private' });
    expect(cache.lookup('user1::session2::doc1', q, { threshold: 0.95 })).toBeNull();
    expect(cache.lookup('user2::session1::doc1', q, { threshold: 0.95 })).toBeNull();
    expect(cache.lookup('user1::session1::doc2', q, { threshold: 0.95 })).toBeNull();
    expect(cache.lookup('user1::session1::doc1', q, { threshold: 0.95 })).not.toBeNull();
  });

  test('an entry older than the TTL is not reused', () => {
    const q = norm(vec(1, 0, 0));
    const id = cache.store('scope', q, { answer: 'stale' }, { ttlMs: 1000 });
    // Pretend the entry was created ten minutes ago.
    cache.scopes.get('scope').get(id).createdAt -= 10 * 60 * 1000;
    const hit = cache.lookup('scope', q, { threshold: 0.95, ttlMs: 1000 });
    expect(hit).toBeNull();
    // ... and the expired entry is gone from the bucket.
    expect(cache.stats().entries).toBe(0);
  });

  test('the most similar entry wins', () => {
    const q = norm(vec(1, 0, 0));
    cache.store('scope', norm(vec(0.99, 0.1, 0)), { answer: 'near' });
    cache.store('scope', norm(vec(0.9, 0.4, 0)), { answer: 'far' });
    const hit = cache.lookup('scope', q, { threshold: 0.9 });
    expect(hit.payload.answer).toBe('near');
  });

  test('the per-scope entry limit is enforced', () => {
    const c = new SemanticCache({ maxEntriesPerScope: 3 });
    for (let i = 0; i < 10; i++) {
      c.store('scope', norm(vec(i + 1, 0, 0)), { answer: String(i) });
    }
    expect(c.stats().entries).toBe(3);
  });

  test('clearing a session removes every document set of that session', () => {
    cache.store('u::s::doc1', norm(vec(1, 0, 0)), { answer: 'a' });
    cache.store('u::s::doc2', norm(vec(1, 0, 0)), { answer: 'b' });
    cache.store('u::other::doc1', norm(vec(1, 0, 0)), { answer: 'c' });
    expect(cache.clearByPrefix('u::s::')).toBe(2);
    expect(cache.lookup('u::s::doc1', norm(vec(1, 0, 0)), { threshold: 0.95 })).toBeNull();
    expect(cache.lookup('u::other::doc1', norm(vec(1, 0, 0)), { threshold: 0.95 })).not.toBeNull();
  });

  test('the hit and miss counters are reported', () => {
    const q = norm(vec(1, 0, 0));
    cache.store('scope', q, { answer: 'a' });
    cache.lookup('scope', q, { threshold: 0.95 });
    cache.lookup('scope', norm(vec(0, 1, 0)), { threshold: 0.95 });
    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
  });
});
