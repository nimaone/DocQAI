const express = require('express');
const { ChatSessionRepo } = require('../sqlite_repos/chatSessions');
const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
const { DocumentRepo } = require('../sqlite_repos/documents');
const chatService = require('../services/chatService');
const semanticCache = require('../services/semanticCache');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');
const router = express.Router();

router.use(authenticate);

// POST /api/chat-sessions/query (legacy, user-scoped)
router.post('/query', async (req, res) => {
  try {
    const { question, documentIds, useRag = true, history = [], webSearch = false } = req.body;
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
      question.trim(), docs.map(d => d.id), useRag, Array.isArray(history) ? history : [],
      { webSearch: webSearch === true }
    );
    if (!aiResponse || typeof aiResponse.answer !== 'string') {
      return res.status(500).json({ success: false, message: 'Invalid AI response format' });
    }
    res.status(200).json({
      answer: aiResponse.answer,
      sources: aiResponse.sources,
      responseTime: aiResponse.responseTime,
      fallback: !!aiResponse.fallback,
      webSearch: aiResponse.webSearch || null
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
// documentIds is optional: RAG-less chat sessions may have no documents
router.post('/', async (req, res) => {
  try {
    const { name, documentIds } = req.body;
    if (!name || !Array.isArray(documentIds)) {
      return res.status(400).json({ success: false, message: 'Session name and document IDs array required' });
    }
    let docIds = [];
    if (documentIds.length > 0) {
      const documents = await DocumentRepo.listAll(req.user.id);
      const existingIds = new Set(documents.map(d => d.id));
      if (!documentIds.every(id => existingIds.has(id))) {
        return res.status(400).json({ success: false, message: 'One or more documents not found' });
      }
      docIds = documentIds;
    }
    const session = await ChatSessionRepo.create({ userId: req.user.id, name, documentIds: docIds });
    res.json({ success: true, message: 'Chat session created', session });
  } catch (error) {
    log.error({ err: error.message }, 'Error creating chat session');
    res.status(500).json({ success: false, message: 'Failed to create chat session' });
  }
});

// PATCH /api/chat-sessions/:id/documents
// Replaces the document scope of the session: the chat page syncs the
// document picker into the active session, so a question never retrieves
// over a stale (or empty) set while the picker shows another one.
router.patch('/:id/documents', async (req, res) => {
  try {
    const { documentIds } = req.body;
    if (!Array.isArray(documentIds)) {
      return res.status(400).json({ success: false, message: 'documentIds array required' });
    }
    if (documentIds.length > 0) {
      const documents = await DocumentRepo.listAll(req.user.id);
      const existingIds = new Set(documents.map(d => d.id));
      if (!documentIds.every(id => existingIds.has(id))) {
        return res.status(400).json({ success: false, message: 'One or more documents not found' });
      }
    }
    const session = await ChatSessionRepo.setDocuments(req.params.id, documentIds, req.user.id);
    if (!session) return res.status(404).json({ success: false, message: 'Chat session not found' });
    res.json({ success: true, message: 'Session documents updated', session });
  } catch (error) {
    log.error({ err: error.message }, 'Error updating session documents');
    res.status(500).json({ success: false, message: 'Failed to update session documents' });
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
    // The answers cached for this session are gone with it.
    semanticCache.clearByPrefix(`${req.user.id}::${sessionId}::`);
    res.json({ success: true, message: 'Chat session deleted successfully' });
  } catch (error) {
    log.error({ err: error.message }, 'Error deleting chat session');
    res.status(500).json({ success: false, message: 'Failed to delete chat session' });
  }
});

// DELETE /api/chat-sessions/:id/messages/:messageId
// Removes a message and everything that came after it (editing a question).
router.delete('/:id/messages/:messageId', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const messageId = req.params.messageId;
    const session = await ChatSessionRepo.getById(sessionId, req.user.id);
    if (!session) return res.status(404).json({ success: false, message: 'Chat session not found' });
    const removed = await ChatMessageRepo.deleteFrom(sessionId, req.user.id, messageId);
    res.json({ success: true, removed });
  } catch (error) {
    log.error({ err: error.message }, 'Error deleting chat messages');
    res.status(500).json({ success: false, message: 'Failed to delete the message' });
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
// body: { question, useRag?=true, stream?=false, think?, webSearch?=false }
// stream=true -> NDJSON event lines: user/sources/delta/done
router.post('/:id/messages', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { question, useRag = true, stream = false, think, webSearch = false } = req.body;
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
    // The semantic cache lives in this scope: the user, the session, the
    // document set and the web-search flag. A different document set — or an
    // answer that came from the web — is a different cache.
    const useWeb = webSearch === true;
    const cacheScope = `${req.user.id}::${sessionId}::${documentIds.slice().sort().join(',')}::${useWeb ? 'web' : 'docs'}`;

    if (stream) {
      const startedAt = Date.now();
      // Header only: client may keep the connection open while the model thinks
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no'
      });
      const send = (obj) => { try { res.write(JSON.stringify(obj) + '\n'); } catch { /* client gone */ } };
      send({ type: 'user', userMessage });

      // Two-phase generation: retrieval first (emitted as sources), then streamed tokens
      let sourcesEmitted = false;
      if (useRag || useWeb) {
        send({ type: 'retrieving' });
      }
      const onChunk = (text) => {
        if (!useRag || sourcesEmitted !== true) {
          sourcesEmitted = true;
          // (sources arrive via done; deltas start as soon as the engine speaks)
        }
        send({ type: 'delta', text });
      };
      let reasoning = '';
      const onReasoning = (text) => {
        reasoning += text;
        send({ type: 'reasoning', text });
      };
      try {
        const aiResponse = await chatService.generateResponse(question.trim(), documentIds, useRag, history, {
          onChunk,
          onReasoning,
          think: typeof think === 'boolean' ? think : undefined,
          webSearch: useWeb,
          cacheScope,
          // Live progress of the agentic loop (opt-in): every tool call of the
          // model arrives as its own event, before the first answer token.
          onAgentStep: (step) => send({ type: 'agentStep', step })
        });
        if (aiResponse.fallback || aiResponse.cached) {
          // Neither the degraded text nor a cached answer was streamed
          // chunk-by-chunk as deltas; send it once.
          send({ type: 'delta', text: aiResponse.answer });
        }
        const assistantMessage = await ChatMessageRepo.create({
          sessionId, userId: req.user.id, type: 'assistant', content: aiResponse.answer,
          sources: aiResponse.sources, responseTime: Date.now() - startedAt,
          // The streamed reasoning is the live one; the final result is the fallback
          // for providers that only return the thinking block at the end.
          reasoning: (reasoning || aiResponse.reasoning || '').trim() || undefined,
          model: aiResponse.model || undefined,
          tokensPerSecond: aiResponse.tokensPerSecond,
          tokenCount: aiResponse.tokenCount,
          verification: aiResponse.verification || undefined
        });
        await ChatSessionRepo.update(sessionId, {
          lastMessage: question.trim(),
          lastMessageAt: new Date().toISOString(),
          messageCount: (session.messageCount || 0) + 2
        }, req.user.id);
        send({ type: 'done', userMessage, assistantMessage, fallback: !!aiResponse.fallback, cached: !!aiResponse.cached, webSearch: aiResponse.webSearch || null });
      } catch (err) {
        log.error({ err: err.message }, 'Streaming message failed');
        send({ type: 'error', message: 'Failed to send message' });
      }
      return res.end();
    }

    const aiResponse = await chatService.generateResponse(question.trim(), documentIds, useRag, history, {
      think: typeof think === 'boolean' ? think : undefined,
      webSearch: useWeb,
      cacheScope
    });
      const assistantMessage = await ChatMessageRepo.create({
        sessionId, userId: req.user.id, type: 'assistant', content: aiResponse.answer,
        sources: aiResponse.sources, responseTime: aiResponse.responseTime,
        reasoning: (aiResponse.reasoning || '').trim() || undefined,
        model: aiResponse.model || undefined,
        tokensPerSecond: aiResponse.tokensPerSecond,
        tokenCount: aiResponse.tokenCount,
        verification: aiResponse.verification || undefined
      });
    await ChatSessionRepo.update(sessionId, {
      lastMessage: question.trim(),
      lastMessageAt: new Date().toISOString(),
      messageCount: (session.messageCount || 0) + 2
    }, req.user.id);
    res.json({ success: true, fallback: !!aiResponse.fallback, cached: !!aiResponse.cached, webSearch: aiResponse.webSearch || null, userMessage, assistantMessage });
  } catch (error) {
    log.error({ err: error.message }, 'Error sending message');
    if (res.headersSent) {
      try { res.write(JSON.stringify({ type: 'error', message: 'Failed to send message' }) + '\n'); res.end(); } catch { /* ignore */ }
      return;
    }
    res.status(500).json({ success: false, message: 'Failed to send message' });
  }
});

module.exports = router;
