const express = require('express');
const { ChatSessionRepo } = require('../sqlite_repos/chatSessions');
const { ChatMessageRepo } = require('../sqlite_repos/chatMessages');
const { DocumentRepo } = require('../sqlite_repos/documents');
const chatService = require('../services/chatService');
const router = express.Router();

// Legacy simple chat endpoint for ChatPage mock compatibility
// POST /api/chat/query -> returns { answer, sources, responseTime }
router.post('/query', async (req, res) => {
  try {
    const { question, documentIds, useRag = true, history = [] } = req.body;
    console.log('Received query request:', { question, documentIds, useRag });
    
    if (!question || typeof question !== 'string' || question.trim().length === 0) {
      console.log('Invalid question received');
      return res.status(400).json({ success: false, message: 'Question is required' });
    }
    
    // If documentIds is provided, use only those documents
    // Otherwise, use all documents for backward compatibility
    let docs;
    if (documentIds && Array.isArray(documentIds) && documentIds.length > 0) {
      docs = [];
      for (const id of documentIds) {
        const doc = await DocumentRepo.getById(id);
        if (doc) {
          docs.push(doc);
        }
      }
    } else {
      docs = await DocumentRepo.listAll();
    }
    
    console.log(`Found ${docs.length} documents for query`);
    
    const aiResponse = await chatService.generateResponse(
      question.trim(),
      docs.map(d => d.id),
      useRag,
      Array.isArray(history) ? history : []
    );
    console.log('AI response generated in', aiResponse.responseTime, 'ms, fallback =', aiResponse.fallback);

    // Validate the response before sending
    if (!aiResponse || typeof aiResponse.answer !== 'string') {
      console.error('Invalid AI response format:', aiResponse);
      return res.status(500).json({ success: false, message: 'Invalid AI response format' });
    }

    // Prepare the response object
    const responseObject = {
      answer: aiResponse.answer,
      sources: aiResponse.sources,
      responseTime: aiResponse.responseTime,
      fallback: !!aiResponse.fallback
    };
    
    console.log('Response object prepared');
    
    // Check if response is too large
    const responseString = JSON.stringify(responseObject);
    console.log('Response size:', responseString.length, 'bytes');
    
    if (responseString.length > 10 * 1024 * 1024) { // 10MB limit
      console.warn('Response is very large, might cause issues');
    }
    
    // Send response with explicit status and headers
    console.log('Sending response');
    res.status(200).json(responseObject);
    
    console.log('Response sent successfully');
  } catch (error) {
    console.error('Error in legacy /query endpoint:', error);
    console.error('Error stack:', error.stack);
    
    // Make sure we send a response even in case of errors
    if (!res.headersSent) {
      console.log('Sending error response');
      return res.status(500).json({ success: false, message: 'Failed to process query: ' + error.message });
    } else {
      console.log('Headers already sent, cannot send error response');
    }
  }
});

// GET /api/chat-sessions - Get all chat sessions
router.get('/', async (req, res) => {
  try {
    console.log('Fetching all chat sessions');
    
    const sessions = await ChatSessionRepo.listAll();

    res.json({
      success: true,
      sessions: sessions
    });
  } catch (error) {
    console.error('Error fetching chat sessions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch chat sessions',
      error: error.message
    });
  }
});

// POST /api/chat-sessions - Create a new chat session
router.post('/', async (req, res) => {
  try {
    const { name, documentIds } = req.body;

    if (!name || !documentIds || !Array.isArray(documentIds) || documentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Session name and at least one document ID are required'
      });
    }

    console.log(`Creating new chat session: ${name} with documents: ${documentIds}`);

    // Verify all documents exist
    const documents = await DocumentRepo.listAll();
    const existingIds = new Set(documents.map(d => d.id));
    if (!documentIds.every(id => existingIds.has(id))) {
      return res.status(400).json({
        success: false,
        message: 'One or more documents not found'
      });
    }

    const session = await ChatSessionRepo.create({ name, documentIds });

    console.log(`Chat session created with ID: ${session._id}`);

    res.json({
      success: true,
      message: 'Chat session created successfully',
      session: session
    });

  } catch (error) {
    console.error('Error creating chat session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create chat session',
      error: error.message
    });
  }
});

// DELETE /api/chat-sessions/:id - Delete a chat session
router.delete('/:id', async (req, res) => {
  try {
    const sessionId = req.params.id;
    console.log(`Deleting chat session: ${sessionId}`);

    const session = await ChatSessionRepo.getById(sessionId);
    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Chat session not found'
      });
    }

    // Delete all messages in the session
    await ChatMessageRepo.deleteBySessionId(sessionId);
    console.log(`Deleted messages for session: ${sessionId}`);

    // Delete the session
    await ChatSessionRepo.delete(sessionId);
    console.log(`Chat session deleted: ${sessionId}`);

    res.json({
      success: true,
      message: 'Chat session deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting chat session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete chat session',
      error: error.message
    });
  }
});

// GET /api/chat-sessions/:id/messages - Get messages in a session
router.get('/:id/messages', async (req, res) => {
  try {
    const sessionId = req.params.id;
    console.log(`Fetching messages for session: ${sessionId}`);

    const session = await ChatSessionRepo.getById(sessionId);
    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Chat session not found'
      });
    }

    const messages = await ChatMessageRepo.listBySessionId(sessionId);

    res.json({
      success: true,
      messages: messages
    });

  } catch (error) {
    console.error('Error fetching session messages:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch session messages',
      error: error.message
    });
  }
});

// POST /api/chat-sessions/:id/messages - Send a message in a session
router.post('/:id/messages', async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { question, useRag = true } = req.body;

    if (!question || typeof question !== 'string' || question.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Question is required'
      });
    }

    console.log(`Sending message to session ${sessionId}: ${question}`);

    const session = await ChatSessionRepo.getById(sessionId);
    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Chat session not found'
      });
    }

    // Create user message
    const userMessage = await ChatMessageRepo.create({ sessionId, type: 'user', content: question.trim() });

    // Load recent conversation for follow-up context (last 6 messages before this one)
    let history = [];
    try {
      const recent = await ChatMessageRepo.listBySessionId(sessionId);
      history = recent.slice(-7, -1).map(m => ({ type: m.type, content: m.content }));
    } catch (e) {
      console.warn('Could not load chat history, continuing without it:', e.message);
    }

    // Generate AI response
    const documentIds = session.documents.map(doc => doc.id);
    const aiResponse = await chatService.generateResponse(question.trim(), documentIds, useRag, history);

    // Create assistant message
    const assistantMessage = await ChatMessageRepo.create({
      sessionId,
      type: 'assistant',
      content: aiResponse.answer,
      sources: aiResponse.sources,
      responseTime: aiResponse.responseTime
    });

    // Update session with last message info
    await ChatSessionRepo.update(sessionId, {
      lastMessage: question.trim(),
      lastMessageAt: new Date().toISOString(),
      messageCount: (session.messageCount || 0) + 2
    });

    console.log(`Messages saved for session: ${sessionId}`);

    res.json({
      success: true,
      fallback: !!aiResponse.fallback,
      userMessage: userMessage,
      assistantMessage: assistantMessage
    });

  } catch (error) {
    console.error('Error sending message:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send message',
      error: error.message
    });
  }
});

module.exports = router;