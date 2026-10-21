/**
 * Semantic cache for chat answers.
 *
 * A hit is not an exact text match: the question is embedded and compared with
 * the cosine similarity against the questions already answered in the same
 * scope. A scope is the safety boundary — an answer is only reused inside the
 * session (and document set) it was produced for, so an answer about document A
 * can never leak into a session about document B.
 *
 * The cache lives in the process memory: it is a speed optimization, not a
 * source of truth, and a restart simply starts with a cold cache.
 */

const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_MAX_ENTRIES_PER_SCOPE = 32;
const DEFAULT_MAX_TOTAL_ENTRIES = 500;

class SemanticCache {
  constructor(options = {}) {
    // scope -> Map(entryId -> entry)
    this.scopes = new Map();
    this.maxEntriesPerScope = options.maxEntriesPerScope ?? DEFAULT_MAX_ENTRIES_PER_SCOPE;
    this.maxTotalEntries = options.maxTotalEntries ?? DEFAULT_MAX_TOTAL_ENTRIES;
    this.hits = 0;
    this.misses = 0;
    this.nextId = 1;
  }

  /**
   * Look for an answer to a question that is similar enough to a cached one.
   *
   * @param {string} scope the cache bucket (session + user + document set)
   * @param {number[]} vector the question embedding (L2 normalized)
   * @param {{threshold?:number, ttlMs?:number}} opts
   * @returns {{payload:object, similarity:number, ageMs:number}|null}
   */
  lookup(scope, vector, opts = {}) {
    if (!scope || !Array.isArray(vector) || vector.length === 0) return null;
    const threshold = Number.isFinite(opts.threshold) ? opts.threshold : 0.95;
    const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_TTL_MS;
    const bucket = this.scopes.get(scope);
    if (!bucket || bucket.size === 0) {
      this.misses += 1;
      return null;
    }

    const now = Date.now();
    let best = null;
    for (const entry of bucket.values()) {
      const ageMs = now - entry.createdAt;
      if (ageMs > ttlMs) {
        this.removeEntry(scope, entry.id);
        continue;
      }
      const similarity = cosineSimilarity(vector, entry.vector);
      if (similarity >= threshold && (!best || similarity > best.similarity)) {
        best = { entryId: entry.id, payload: entry.payload, similarity, ageMs };
      }
    }

    if (!best) {
      this.misses += 1;
      return null;
    }

    // Touch the entry so the eviction keeps the useful ones.
    const entry = bucket.get(best.entryId);
    if (entry) entry.lastUsedAt = now;
    this.hits += 1;
    return { payload: best.payload, similarity: best.similarity, ageMs: best.ageMs };
  }

  /**
   * Remember an answer for a question.
   *
   * @param {string} scope
   * @param {number[]} vector the question embedding
   * @param {object} payload the answer to reuse (answer, sources, model, ...)
   * @param {{ttlMs?:number}} opts
   */
  store(scope, vector, payload, opts = {}) {
    if (!scope || !Array.isArray(vector) || vector.length === 0 || !payload) return null;
    const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_TTL_MS;
    const now = Date.now();
    const id = String(this.nextId++);

    let bucket = this.scopes.get(scope);
    if (!bucket) {
      bucket = new Map();
      this.scopes.set(scope, bucket);
    }
    bucket.set(id, {
      id,
      vector: Float32Array.from(vector),
      payload,
      createdAt: now,
      lastUsedAt: now,
      ttlMs,
    });

    this.evict(scope, bucket);
    return id;
  }

  /** Drop every entry of one scope (e.g. the session was deleted). */
  clearScope(scope) {
    return this.scopes.delete(scope);
  }

  /** Drop every scope that starts with the prefix (all document sets of a session). */
  clearByPrefix(prefix) {
    let removed = 0;
    for (const scope of [...this.scopes.keys()]) {
      if (scope.startsWith(prefix)) {
        this.scopes.delete(scope);
        removed += 1;
      }
    }
    return removed;
  }

  /** Drop everything (used by the tests and by a settings reset). */
  clear() {
    this.scopes.clear();
    this.hits = 0;
    this.misses = 0;
  }

  stats() {
    let entries = 0;
    for (const bucket of this.scopes.values()) entries += bucket.size;
    return { scopes: this.scopes.size, entries, hits: this.hits, misses: this.misses };
  }

  /** Remove one entry and forget its scope when it becomes empty. */
  removeEntry(scope, id) {
    const bucket = this.scopes.get(scope);
    if (!bucket) return false;
    const removed = bucket.delete(id);
    if (bucket.size === 0) this.scopes.delete(scope);
    return removed;
  }

  /**
   * Enforce the limits: the oldest entries of a scope go first, and when the
   * whole cache is too big the globally oldest entry is dropped.
   */
  evict(scope, bucket) {
    while (bucket.size > this.maxEntriesPerScope) {
      const oldest = this.oldestOf(bucket);
      if (!oldest) break;
      bucket.delete(oldest.id);
    }
    if (this.scopes.size > 1) {
      let total = 0;
      const perScope = [];
      for (const [scopeKey, scopeBucket] of this.scopes) {
        total += scopeBucket.size;
        perScope.push({ scopeKey, scopeBucket });
        if (total > this.maxTotalEntries) break;
      }
      if (total > this.maxTotalEntries) {
        let oldest = null;
        for (const { scopeKey, scopeBucket } of perScope) {
          const candidate = this.oldestOf(scopeBucket);
          if (candidate && (!oldest || candidate.lastUsedAt < oldest.lastUsedAt)) {
            oldest = { ...candidate, scopeKey };
          }
        }
        if (oldest) this.removeEntry(oldest.scopeKey, oldest.id);
      }
    }
  }

  oldestOf(bucket) {
    let oldest = null;
    for (const entry of bucket.values()) {
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) oldest = entry;
    }
    return oldest;
  }
}

/** Dot product of two L2 normalized vectors: the cosine similarity. */
function cosineSimilarity(a, b) {
  if (!Array.isArray(a) && !ArrayBuffer.isView(a)) return NaN;
  if (!Array.isArray(b) && !ArrayBuffer.isView(b)) return NaN;
  if (a.length !== b.length) return NaN;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

module.exports = new SemanticCache();
module.exports.SemanticCache = SemanticCache;
module.exports.cosineSimilarity = cosineSimilarity;
module.exports.DEFAULT_TTL_MS = DEFAULT_TTL_MS;
