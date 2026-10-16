const { log } = require('../middleware/security');
const express = require('express');
const bcrypt = require('bcrypt');
const { run, get } = require('../db/sqlite');
const { generateToken, authenticate } = require('../middleware/auth');

const router = express.Router();

// Ensure users table exists
async function ensureUsersTable() {
  await run(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`);
}

ensureUsersTable().catch((e) => log.error({ err: e.message }, 'Failed to ensure users table'));

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || typeof username !== 'string' || username.length < 3) {
      return res.status(400).json({ success: false, message: 'Username must be at least 3 characters' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ success: false, message: 'Password must be at least 6 characters' });
    }

    const existing = await get(`SELECT id FROM users WHERE username = ?`, [username]);
    if (existing) {
      return res.status(409).json({ success: false, message: 'Username already taken' });
    }

    const id = require('crypto').randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);
    const now = new Date().toISOString();

    await run(
      `INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)`,
      [id, username, passwordHash, 'user', now]
    );

    const token = generateToken({ id, username, role: 'user' });
    return res.json({ success: true, token, user: { id, username, role: 'user' } });
  } catch (err) {
    log.error({ err: err.message }, 'Register error');
    return res.status(500).json({ success: false, message: 'Registration failed' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password required' });
    }

    const user = await get(`SELECT * FROM users WHERE username = ?`, [username]);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const token = generateToken({ id: user.id, username: user.username, role: user.role });
    return res.json({
      success: true,
      token,
      user: { id: user.id, username: user.username, role: user.role },
    });
  } catch (err) {
    log.error({ err: err.message }, 'Login error');
    return res.status(500).json({ success: false, message: 'Login failed' });
  }
});

// GET /api/auth/me - require auth
router.get('/me', authenticate, async (req, res) => {
  res.json({ success: true, user: req.user });
});

// Ensure a default admin user exists so a fresh install is usable.
// Credentials come from ADMIN_USERNAME / ADMIN_PASSWORD and default to
// admin/admin for local development. Never throws — startup must not
// depend on the seed succeeding.
async function ensureDefaultAdmin() {
  try {
    await ensureUsersTable();
    const username = process.env.ADMIN_USERNAME || 'admin';
    const existing = await get(`SELECT id FROM users WHERE username = ?`, [username]);
    if (existing) return;
    const password = process.env.ADMIN_PASSWORD || 'admin';
    const id = require('crypto').randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);
    const now = new Date().toISOString();
    await run(
      `INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)`,
      [id, username, passwordHash, 'admin', now]
    );
    log.info({ username }, 'Seeded default admin user');
    if (!process.env.ADMIN_PASSWORD && process.env.NODE_ENV === 'production') {
      log.warn('Using default admin password in production — set ADMIN_PASSWORD');
    }
  } catch (err) {
    log.warn({ err: err.message }, 'Failed to seed default admin user');
  }
}

module.exports = router;
module.exports.ensureDefaultAdmin = ensureDefaultAdmin;

