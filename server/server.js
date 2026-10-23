const express = require('express');
const cors = require('cors');
const basicRoutes = require('./routes/index');
const documentRoutes = require('./routes/documentRoutes');
const chatRoutes = require('./routes/chatRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const authRoutes = require('./routes/auth');
const { initDb, enableForeignKeys } = require('./db/sqlite');
const { log, rateLimiter, securityHeaders, bodySanitiser } = require('./middleware/security');
const llamaServerManager = require('./services/llamaServerManager');

const app = express();
const port = process.env.PORT || 3000;

// --- Security middleware ---
app.set('json spaces', 2);
app.enable('strict routing');

// Warn early when running in production with transport security enforced but default JWT secret
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  log.warn('JWT_SECRET is not set — tokens are signed with the development secret. Set JWT_SECRET in production.');
}

app.use(securityHeaders);
app.use(rateLimiter);
// `origin: true` reflects the request Origin instead of echoing `*`, which is the
// only valid value when `credentials: true` is enabled (browsers reject `*` with credentials).
app.use(cors({ origin: process.env.CORS_ORIGIN || true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(bodySanitiser);

// --- Request logging (pino, replaces verbose console.log) ---
app.use((req, res, next) => {
  log.info({ req: { method: req.method, url: req.url, ip: req.ip } }, 'incoming request');
  res.on('finish', () => {
    log.info({ res: { statusCode: res.statusCode }, req: { method: req.method, url: req.url } }, 'request completed');
  });
  next();
});

// Public routes
app.use(basicRoutes);
app.use('/api/auth', authRoutes);

// API Routes (auth protected via middleware inside each route file)
app.use('/api/documents', documentRoutes);
app.use('/api/chat-sessions', chatRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/dashboard', dashboardRoutes);

// If no routes handled the request, it's a 404
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Page not found.' });
});

// Error handling
app.use((err, req, res, next) => {
  log.error({ err: err.message, stack: err.stack }, 'Unhandled application error');
  res.status(500).json({ success: false, message: 'There was an error serving your request.' });
});

// Database connection (skip during tests)
// Initialize SQLite schema and then start server
initDb()
  .then(() => enableForeignKeys())
  .then(() => authRoutes.ensureDefaultAdmin())
  .then(() => settingsRoutes.initSettings())
  .then(() => {
    // The vector index (sqlite-vec) fills itself from the stored embeddings
    // in the background: until it is ready the queries simply run the JS
    // scan, so nothing blocks on this.
    const vecIndex = require('./db/vecIndex');
    return vecIndex.ensureReady().then(() => vecIndex.backfill());
  })
  .then(() => {
    if (process.env.NODE_ENV !== 'test') {
      const startPort = port;
      const tryListen = (p) => new Promise((resolve, reject) => {
        const srv = app.listen(p, () => {
          log.info(`Server running at http://localhost:${p}`);
          resolve(srv);
        });
        srv.once('error', (err) => {
          if (err.code === 'EADDRINUSE' && p < startPort + 10) {
            log.warn({ port: p }, 'Port in use, trying next');
            resolve(tryListen(p + 1));
          } else {
            reject(err);
          }
        });
      });
      tryListen(startPort).then(() => {
        // Write the llama.cpp router preset from the model library first, so the
        // bundled server can serve (and switch between) every model of it.
        llamaServerManager.refreshPreset()
          .then(() => llamaServerManager.maybeStart())
          .then((r) => {
            log.info({ result: r }, 'Bundled llama.cpp server startup result');
          })
          .catch((e) => {
            log.error({ err: e.message }, 'Failed to start the bundled llama.cpp server');
          });
      }).catch((e) => {
        log.error({ err: e.message }, 'Failed to start server');
        process.exit(1);
      });
    }
  })
  .catch((e) => {
    log.error({ err: e.message }, 'Failed to initialize SQLite DB');
    process.exit(1);
  });

app.on('error', (error) => {
  log.error({ err: error.message, stack: error.stack }, 'Server error');
});

module.exports = app;
