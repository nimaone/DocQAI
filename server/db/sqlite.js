const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3').verbose();

const dataDir = path.join(__dirname, '..', 'data');
const dbPath = path.join(dataDir, 'docqai.sqlite3');

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Use in-memory database during tests to ensure isolation and determinism
const db = process.env.NODE_ENV === 'test'
  ? new sqlite3.Database(':memory:')
  : new sqlite3.Database(dbPath);

// Enable foreign key enforcement (OFF by default in SQLite)
function enableForeignKeys() {
  return new Promise((resolve, reject) => {
    db.run('PRAGMA foreign_keys = ON', (err) => (err ? reject(err) : resolve()));
  });
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, function (err, row) {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, function (err, rows) {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

/**
 * All write transactions go through ONE queue: SQLite refuses to start a
 * transaction while another one is open, and a bulk write (the chunks of a
 * document) must not be interleaved with a delete.
 */
let writeChain = Promise.resolve();
function withWriteLock(fn) {
  const result = writeChain.then(fn, fn);
  writeChain = result.then(() => {}, () => {});
  return result;
}

/**
 * Run multiple statements inside a single transaction.
 * Rolls back automatically if any step throws.
 */
async function transaction(steps) {
  return withWriteLock(async () => {
    await run('BEGIN TRANSACTION');
    try {
      const results = [];
      for (const step of steps) {
        results.push(await step());
      }
      await run('COMMIT');
      return results;
    } catch (err) {
      await run('ROLLBACK').catch(() => {});
      throw err;
    }
  });
}

/**
 * Run ONE statement for many rows inside a single transaction.
 * Writing N chunks one by one cost N round trips and N fsyncs — this is a
 * single one. All statements go through the queue of the database, so their
 * order (BEGIN → rows → COMMIT) is guaranteed.
 * @param {string} sql
 * @param {Array<any[]>} rows
 * @returns {Promise<number>} the number of written rows
 */
function bulkRun(sql, rows) {
  return withWriteLock(() => new Promise((resolve, reject) => {
    if (!Array.isArray(rows) || rows.length === 0) return resolve(0);
    let error = null;
    const last = rows.length - 1;
    db.serialize(() => {
      db.run('BEGIN TRANSACTION');
      rows.forEach((params, i) => {
        db.run(sql, params, (err) => {
          if (err && !error) error = err;
          if (i === last) {
            // The transaction ends here: no other transaction can be open
            // (the write lock guarantees it), so rolling back is safe.
            db.run(error ? 'ROLLBACK' : 'COMMIT', (commitErr) => {
              if (error) reject(error);
              else if (commitErr) reject(commitErr);
              else resolve(rows.length);
            });
          }
        });
      });
    });
  }));
}

async function ensureColumn(table, column, definition) {
  const cols = await all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    await run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/**
 * Create/migrate the schema. Safe to call more than once: the work is shared
 * through one promise so concurrent callers cannot race the ALTER TABLE
 * migrations ("duplicate column name").
 */
let initPromise = null;

function initDb() {
  if (!initPromise) {
    initPromise = runInitDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function runInitDb() {
  await enableForeignKeys();

  await run(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`);

  await run(`CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    originalName TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    filePath TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'processing',
    processingProgress INTEGER NOT NULL DEFAULT 0,
    chunks INTEGER NOT NULL DEFAULT 0,
    errorMessage TEXT,
    content TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  await ensureColumn('documents', 'user_id', "TEXT NOT NULL DEFAULT ''");
  await run(`CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_documents_createdAt ON documents(createdAt)`);

  await run(`CREATE TABLE IF NOT EXISTS document_chunks (
    id TEXT PRIMARY KEY,
    documentId TEXT NOT NULL,
    content TEXT NOT NULL,
    chunkIndex INTEGER NOT NULL,
    metadata TEXT,
    embedding BLOB,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(documentId) REFERENCES documents(id) ON DELETE CASCADE
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_document_chunks_documentId ON document_chunks(documentId)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_document_chunks_chunkIndex ON document_chunks(documentId, chunkIndex)`);

  // The section outline of a document (roadmap 4.3): one row per detected
  // heading, with the chunk the section starts at. Built structurally at
  // ingest (no model call) and read by the outline tool of the agentic loop.
  await run(`CREATE TABLE IF NOT EXISTS document_outline (
    id TEXT PRIMARY KEY,
    documentId TEXT NOT NULL,
    title TEXT NOT NULL,
    level INTEGER NOT NULL DEFAULT 1,
    chunkIndex INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    FOREIGN KEY(documentId) REFERENCES documents(id) ON DELETE CASCADE
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_document_outline_documentId ON document_outline(documentId)`);

  // Migration: add embedding column if missing (older schema)
  try {
    const cols = await all(`PRAGMA table_info(document_chunks)`);
    const hasEmbedding = cols?.some((c) => c.name === 'embedding');
    if (!hasEmbedding) {
      await run(`ALTER TABLE document_chunks ADD COLUMN embedding BLOB`);
    }
  } catch (e) {
    // Ignore migration errors
  }

  await run(`CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    lastMessage TEXT DEFAULT '',
    lastMessageAt TEXT,
    messageCount INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  await ensureColumn('chat_sessions', 'user_id', "TEXT NOT NULL DEFAULT ''");
  await run(`CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_id ON chat_sessions(user_id)`);

  await run(`CREATE TABLE IF NOT EXISTS chat_session_documents (
    sessionId TEXT NOT NULL,
    documentId TEXT NOT NULL,
    PRIMARY KEY (sessionId, documentId),
    FOREIGN KEY(sessionId) REFERENCES chat_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(documentId) REFERENCES documents(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    sessionId TEXT NOT NULL,
    user_id TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL,
    content TEXT NOT NULL,
    sources TEXT,
    responseTime INTEGER,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(sessionId) REFERENCES chat_sessions(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_chat_messages_sessionId ON chat_messages(sessionId)`);
  await ensureColumn('chat_messages', 'user_id', "TEXT NOT NULL DEFAULT ''");
  await ensureColumn('chat_messages', 'reasoning', 'TEXT');
  await ensureColumn('chat_messages', 'model', 'TEXT');
  await ensureColumn('chat_messages', 'tokensPerSecond', 'REAL');
  await ensureColumn('chat_messages', 'tokenCount', 'INTEGER');
  await ensureColumn('chat_messages', 'verification', 'TEXT');
  await run(`CREATE INDEX IF NOT EXISTS idx_chat_messages_user_id ON chat_messages(user_id)`);

  await run(`CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    user_id TEXT,
    settings_json TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  await ensureColumn('settings', 'user_id', "TEXT");

  // Model library: only models the user added (see services/modelCatalog.js)
  await run(`CREATE TABLE IF NOT EXISTS models (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    pathKey TEXT NOT NULL UNIQUE,
    displayName TEXT NOT NULL,
    fileName TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    architecture TEXT,
    quantization TEXT,
    contextLength INTEGER,
    parameterLabel TEXT,
    kind TEXT NOT NULL DEFAULT 'chat',
    source TEXT NOT NULL DEFAULT 'manual',
    supportsThinking INTEGER,
    addedAt TEXT NOT NULL,
    lastSeenAt TEXT
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_models_kind ON models(kind)`);
  await ensureColumn('models', 'supportsThinking', 'INTEGER');
}

function generateId(prefix = '') {
  return prefix + crypto.randomUUID().replace(/-/g, '');
}

module.exports = {
  db,
  run,
  get,
  all,
  bulkRun,
  transaction,
  initDb,
  generateId,
  dbPath,
  enableForeignKeys,
};
