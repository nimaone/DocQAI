const express = require('express');
const { DocumentRepo } = require('../sqlite_repos/documents');
const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
const { all } = require('../db/sqlite');
const router = express.Router();

router.get('/stats', async (req, res) => {
  try {
    const docs = await DocumentRepo.listAll();
    const rows = await all(`SELECT COUNT(*) as cnt FROM chat_messages WHERE type = 'assistant'`);
    const totalQueries = rows?.[0]?.cnt || 0;
    res.json({
      stats: {
        totalDocuments: docs.length,
        totalQueries,
        modelStatus: 'Ready',
        storageUsed: 0,
        storageTotal: 0
      }
    });
  } catch (e) {
    console.error('Error in /api/dashboard/stats:', e);
    // Return safe defaults instead of 500 to avoid breaking dashboard
    res.json({
      stats: {
        totalDocuments: 0,
        totalQueries: 0,
        modelStatus: 'Degraded',
        storageUsed: 0,
        storageTotal: 0
      }
    });
  }
});

router.get('/recent-documents', async (req, res) => {
  try {
    const documents = await DocumentRepo.listAll();
    const mapped = documents.slice(0, 5).map(d => ({
      _id: d.id,
      name: d.name,
      uploadedAt: d.createdAt,
      status: d.status,
      size: d.size
    }));
    res.json({ documents: mapped });
  } catch (e) {
    console.error('Error in /api/dashboard/recent-documents:', e);
    res.json({ documents: [] });
  }
});

router.get('/recent-queries', async (req, res) => {
  try {
    const rows = await all(`SELECT id, content, createdAt FROM chat_messages WHERE type = 'user' ORDER BY datetime(createdAt) DESC LIMIT 5`);
    const mapped = rows.map(q => ({ _id: q.id, question: q.content, timestamp: q.createdAt, responseTime: 0 }));
    res.json({ queries: mapped });
  } catch (e) {
    console.error('Error in /api/dashboard/recent-queries:', e);
    res.json({ queries: [] });
  }
});

module.exports = router;


