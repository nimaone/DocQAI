const fs = require('fs');
const path = require('path');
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

async function initDb() {
  await run(`CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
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
    updatedAt TEXT NOT NULL
  )`);

  await run(`CREATE TABLE IF NOT EXISTS document_chunks (
    id TEXT PRIMARY KEY,
    documentId TEXT NOT NULL,
    content TEXT NOT NULL,
    chunkIndex INTEGER NOT NULL,
    metadata TEXT,
    embedding TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(documentId) REFERENCES documents(id) ON DELETE CASCADE
  )`);

  // Try to add missing column if the table already existed without it
  try {
    const cols = await all(`PRAGMA table_info(document_chunks)`);
    const hasEmbedding = cols?.some(c => c.name === 'embedding');
    if (!hasEmbedding) {
      await run(`ALTER TABLE document_chunks ADD COLUMN embedding TEXT`);
    }
  } catch (e) {
    // Ignore migration errors
  }

  await run(`CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    lastMessage TEXT DEFAULT '',
    lastMessageAt TEXT,
    messageCount INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  )`);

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
    type TEXT NOT NULL,
    content TEXT NOT NULL,
    sources TEXT,
    responseTime INTEGER,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY(sessionId) REFERENCES chat_sessions(id) ON DELETE CASCADE
  )`);

  await run(`CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings_json TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  )`);
}

function generateId(prefix = '') {
  return prefix + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

module.exports = {
  db,
  run,
  get,
  all,
  initDb,
  generateId,
  dbPath
};


