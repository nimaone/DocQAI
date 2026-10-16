const express = require('express');
const { ChatSessionRepo } = require('../sqlite_repos/chatSessions');
const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
const { DocumentRepo } = require('../sqlite_repos/documents');
const chatService = require('../services/chatService');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');
const router = express.Router();

router.use(authenticate);

// POST /api/chat-sessions/query (legacy, user-scoped)
router.post('/query', async (req, res) => {
  try {
    const { question, documentIds, useRag = true, history = [] } = req.body;
    if (!question || typeof question !== 'string' || question.trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Question is required' });
    }
    let docs;
    if (documentIds && Array.isArray(documentIds) && documentIds.length > 0) {
      docs = [];
      for (const id of documentIds) {
        const doc = await DocumentRepo.getById(id, req.user.id);
        if (doc) docs.push(doc);
      }
    } else {
      docs = await DocumentRepo.listAll(req.user.id);
    }
    const aiResponse = await chatService.generateResponse(
      question.trim(), docs.map(d => d.id), useRag, Array.isArray(history) ? history : []
    );
    if (!aiResponse || typeof aiResponse.answer !== 'string') {
      return res.status(500).json({ success: false, message: 'Invalid AI response format' });
    }
    res.status(200).json({
      answer: aiResponse.answer,
      sources: aiResponse.sources,
      responseTime: aiResponse.responseTime,
      fallback: !!aiResponse.fallback
    });
  } catch (error) {
    log.error({ err: error.message }, 'Error in legacy /query endpoint');
    if (!res.headersSent) {
      return res.status(500).json({ success: false, message: 'Failed to process query' });
    }
  }
});

// GET /api/chat-sessions
router.get('/', async (req, res) => {
  try {
    const sessions = await ChatSessionRepo.listAll(req.user.id);
    res.json({ success: true, sessions });
  } catch (error) {
    log.error({ err: error.message }, 'Error fetching chat sessions');
    res.status(500).json({ success: false, message: 'Failed to fetch chat sessions' });
  }
});

// POST /api/chat-sessions
router.post('/', async (req, res) => {
  try {
    const { name, documentIds } = req.body;
    if (!name || !documentIds || !Array.isArray(documentIds) || documentIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Session name and document IDs required' });
    }
    const documents = await DocumentRepo.listAll(req.user.id);
    const existingIds = new Set(documents.map(d => d.id));
    if (!documentIds.every(id => existingIds.has(id))) {
      return res.status(400).json({ success: false, message: 'One or more documents not found' });
    }
    const session = await ChatSessionRepo.create({ userId: req.user.id, name, documentIds });
    res.json({ success: true, message: 'Chat session created', session });
  } catch (error) {
    log.error({ err: error.message }, 'Error creating chat session');
    res.status(500).json({ success: false, message: 'Failed to create chat session' });
  }
});

// DELETE /api/chat-sessions/:id
router.delete('/:id', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const session = await ChatSessionRepo.getById(sessionId, req.user.id);
    if (!session) return res.status(404).json({ success: false, message: 'Chat session not found' });
    await ChatMessageRepo.deleteBySessionId(sessionId);
    await ChatSessionRepo.delete(sessionId, req.user.id);
    res.json({ success: true, message: 'Chat session deleted successfully' });
  } catch (error) {
    log.error({ err: error.message }, 'Error deleting chat session');
    res.status(500).json({ success: false, message: 'Failed to delete chat session' });
  }
});

// GET /api/chat-sessions/:id/messages
router.get('/:id/messages', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const session = await ChatSessionRepo.getById(sessionId, req.user.id);
    if (!session) return res.status(404).json({ success: false, message: 'Chat session not found' });
    const messages = await ChatMessageRepo.listBySessionId(sessionId, req.user.id);
    res.json({ success: true, messages });
  } catch (error) {
    log.error({ err: error.message }, 'Error fetching session messages');
    res.status(500).json({ success: false, message: 'Failed to fetch session messages' });
  }
});

// POST /api/chat-sessions/:id/messages
router.post('/:id/messages', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { question, useRag = true } = req.body;
    if (!question || typeof question !== 'string' || question.trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Question is required' });
    }
    const session = await ChatSessionRepo.getById(sessionId, req.user.id);
    if (!session) return res.status(404).json({ success: false, message: 'Chat session not found' });
    const userMessage = await ChatMessageRepo.create({
      sessionId, userId: req.user.id, type: 'user', content: question.trim()
    });
    let history = [];
    try {
      const recent = await ChatMessageRepo.listBySessionId(sessionId, req.user.id);
      history = recent.slice(-7, -1).map(m => ({ type: m.type, content: m.content }));
    } catch (e) { log.warn('Could not load chat history'); }
    const documentIds = session.documents.map(doc => doc.id);
    const aiResponse = await chatService.generateResponse(question.trim(), documentIds, useRag, history);
    const assistantMessage = await ChatMessageRepo.create({
      sessionId, userId: req.user.id, type: 'assistant', content: aiResponse.answer,
      sources: aiResponse.sources, responseTime: aiResponse.responseTime
    });
    await ChatSessionRepo.update(sessionId, {
      lastMessage: question.trim(),
      lastMessageAt: new Date().toISOString(),
      messageCount: (session.messageCount || 0) + 2
    }, req.user.id);
    res.json({ success: true, fallback: !!aiResponse.fallback, userMessage, assistantMessage });
  } catch (error) {
    log.error({ err: error.message }, 'Error sending message');
    res.status(500).json({ success: false, message: 'Failed to send message' });
  }
});

module.exports = router;
