const express = require('express');
const { DocumentRepo } = require('../sqlite_repos/documents');
const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');
const { all } = require('../db/sqlite');
const axios = require('axios');
const router = express.Router();

router.use(authenticate);

router.get('/stats', async (req, res) => {
  try {
    const docs = await DocumentRepo.listAll(req.user.id);
    const totalQueries = await ChatMessageRepo.countByUser(req.user.id, 'assistant');
    // Real model liveness check instead of hardcoded 'Ready'
    let modelStatus = 'Unknown';
    try {
      const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
      const r = await axios.get(ollamaUrl + '/api/tags', { timeout: 3000 });
      modelStatus = (r.data && Array.isArray(r.data.models) && r.data.models.length > 0) ? 'Ready' : 'No models';
    } catch (e) {
      modelStatus = 'Unavailable';
    }
    let storageUsed = 0;
    try {
      for (const d of docs) storageUsed += d.size || 0;
    } catch (e) { /* ignore */ }
    res.json({
      stats: {
        totalDocuments: docs.length,
        totalQueries,
        modelStatus,
        storageUsed,
        storageTotal: 0
      }
    });
  } catch (e) {
    log.error({ err: e.message }, 'Error in /api/dashboard/stats');
    res.json({
      stats: { totalDocuments: 0, totalQueries: 0, modelStatus: 'Degraded', storageUsed: 0, storageTotal: 0 }
    });
  }
});

router.get('/recent-documents', async (req, res) => {
  try {
    const documents = await DocumentRepo.listAll(req.user.id);
    const mapped = documents.slice(0, 5).map(d => ({
      _id: d.id, name: d.name, uploadedAt: d.createdAt, status: d.status, size: d.size
    }));
    res.json({ documents: mapped });
  } catch (e) {
    log.error({ err: e.message }, 'Error in /api/dashboard/recent-documents');
    res.json({ documents: [] });
  }
});

router.get('/recent-queries', async (req, res) => {
  try {
    const rows = await ChatMessageRepo.recentByUser(req.user.id, 'user', 5);
    const mapped = rows.map(q => ({ _id: q.id, question: q.content, timestamp: q.createdAt, responseTime: 0 }));
    res.json({ queries: mapped });
  } catch (e) {
    log.error({ err: e.message }, 'Error in /api/dashboard/recent-queries');
    res.json({ queries: [] });
  }
});

module.exports = router;
