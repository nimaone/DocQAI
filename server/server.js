const express = require('express');
const cors = require('cors');
const basicRoutes = require('./routes/index');
const documentRoutes = require('./routes/documentRoutes');
const chatRoutes = require('./routes/chatRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const { initDb } = require('./db/sqlite');

const app = express();
const port = process.env.PORT || 3000;

app.enable('json spaces');
app.enable('strict routing');

app.use(cors({}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Basic Routes
app.use(basicRoutes);

// API Routes
app.use('/api/documents', documentRoutes);
app.use('/api/chat-sessions', chatRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/dashboard', dashboardRoutes);

// If no routes handled the request, it's a 404
app.use((req, res) => {
  res.status(404).send('Page not found.');
});

// Error handling
app.use((err, req, res, next) => {
  console.error(`Unhandled application error: ${err.message}`);
  console.error(err.stack);
  res.status(500).send('There was an error serving your request.');
});

// Database connection (skip during tests)
// Initialize SQLite schema and then start server
initDb()
  .then(() => settingsRoutes.initSettings())
  .then(() => {
    if (process.env.NODE_ENV !== 'test') {
      app.listen(port, () => {
        console.log(`Server running at http://localhost:${port}`);
      });
    }
  })
  .catch((e) => {
    console.error('Failed to initialize SQLite DB', e);
    process.exit(1);
  });

app.on('error', (error) => {
  console.error(`Server error: ${error.message}`);
  console.error(error.stack);
});

module.exports = app;