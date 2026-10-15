const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
// Switch to SQLite repositories
const { DocumentRepo } = require('../sqlite_repos/documents');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const DocumentService = require('../services/documentService');
const EmbeddingService = require('../services/embeddingService');

const router = express.Router();

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    cb(null, 'document-' + Date.now() + '-' + Math.round(Math.random() * 1E9) + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB limit
  }
});

// Add logging middleware for all document routes
router.use((req, res, next) => {
  console.log(`Document route accessed: ${req.method} ${req.originalUrl}`);
  console.log('Request headers:', req.headers);
  console.log('Request body:', req.body);
  next();
});

// Test route to verify routing is working
router.get('/test', (req, res) => {
  res.json({ success: true, message: 'Document routes are working' });
});

// GET /api/documents - Get all documents
router.get('/', async (req, res) => {
  try {
    console.log('Fetching all documents from database');

    const documents = await DocumentRepo.listAll();
    const mapped = documents.map(d => ({
      _id: d.id,
      name: d.name,
      type: d.type,
      size: d.size,
      uploadedAt: d.createdAt,
      status: d.status,
      processingProgress: d.processingProgress,
      chunks: d.chunks,
      errorMessage: d.errorMessage
    }));
    
    console.log(`Found ${mapped.length} documents`);

    res.json({
      success: true,
      documents: mapped
    });
  } catch (error) {
    console.error('Error fetching documents:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch documents',
      error: error.message
    });
  }
});

// POST /api/documents/upload - Upload a new document
router.post('/upload', upload.single('document'), async (req, res) => {
  try {
    if (!req.file) {
      console.log('No file uploaded');
      return res.status(400).json({
        success: false,
        message: 'No file uploaded'
      });
    }

    console.log(`Uploading document: ${req.file.originalname}`);

    const ext = path.extname(req.file.originalname).toLowerCase().replace('.', '');
    const document = await DocumentRepo.create({
      name: req.file.originalname,
      originalName: req.file.originalname,
      type: ext,
      size: req.file.size,
      filePath: req.file.path,
    });
    console.log(`Document saved with ID: ${document.id}`);

    // Process document in background
    DocumentService.processDocument(document.id)
      .then(() => {
        console.log(`Document processing completed for ID: ${document.id}`);
      })
      .catch(error => {
        console.error(`Document processing failed for ID: ${document.id}:`, error);
      });

    res.json({
      success: true,
      message: 'Document uploaded successfully',
      document: {
        _id: document.id,
        name: document.name,
        type: document.type,
        size: document.size,
        uploadedAt: document.createdAt,
        status: document.status,
        processingProgress: document.processingProgress,
        chunks: document.chunks,
        errorMessage: document.errorMessage
      }
    });

  } catch (error) {
    console.error('Error uploading document:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to upload document',
      error: error.message
    });
  }
});

// DELETE /api/documents/:id - Delete a document
router.delete('/:id', async (req, res) => {
  try {
    const documentId = req.params.id;
    console.log(`Deleting document: ${documentId}`);

    const document = await DocumentRepo.getById(documentId);
    if (!document) {
      console.log(`Document not found: ${documentId}`);
      return res.status(404).json({
        success: false,
        message: 'Document not found'
      });
    }

    // Delete document chunks
    await DocumentChunkRepo.deleteByDocumentId(documentId);
    console.log(`Deleted chunks for document: ${documentId}`);

    // Delete document file
    if (document && fs.existsSync(document.filePath)) {
      fs.unlinkSync(document.filePath);
      console.log(`Deleted file: ${document.filePath}`);
    }

    // Delete document record
    await DocumentRepo.delete(documentId);
    console.log(`Document deleted: ${documentId}`);

    res.json({
      success: true,
      message: 'Document deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting document:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete document',
      error: error.message
    });
  }
});

// GET /api/documents/:id/download - Download the original file
router.get('/:id/download', async (req, res) => {
  try {
    const documentId = req.params.id;
    const document = await DocumentRepo.getById(documentId);
    if (!document) {
      return res.status(404).json({ success: false, message: 'Document not found' });
    }

    // Resolve inside the uploads dir to block path traversal
    const uploadsDir = path.join(__dirname, '..', 'uploads');
    const resolved = path.resolve(document.filePath);
    if (!resolved.startsWith(path.resolve(uploadsDir) + path.sep) || !fs.existsSync(resolved)) {
      return res.status(404).json({ success: false, message: 'Document file not found' });
    }

    return res.download(resolved, document.originalName || document.name);
  } catch (error) {
    console.error('Error downloading document:', error);
    return res.status(500).json({ success: false, message: 'Failed to download document' });
  }
});

// GET /api/documents/:id/content - Get document content
router.get('/:id/content', async (req, res) => {
  try {
    const documentId = req.params.id;
    console.log(`Getting content for document: ${documentId}`);

    const document = await DocumentRepo.getById(documentId);
    if (!document) {
      console.log(`Document not found: ${documentId}`);
      return res.status(404).json({
        success: false,
        message: 'Document not found'
      });
    }

    if (!document || !fs.existsSync(document.filePath)) {
      console.log(`Document file not found: ${document.filePath}`);
      return res.status(404).json({
        success: false,
        message: 'Document file not found'
      });
    }

    const content = fs.readFileSync(document.filePath, 'utf8');
    console.log(`Retrieved content for document: ${documentId} (${content.length} characters)`);

    res.json({
      success: true,
      content: content,
      document: {
        _id: document.id,
        name: document.name,
        type: document.type
      }
    });

  } catch (error) {
    console.error('Error getting document content:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get document content',
      error: error.message
    });
  }
});

// GET /api/documents/:id/chunks - Get document chunks
router.get('/:id/chunks', async (req, res) => {
  try {
    const documentId = req.params.id;
    console.log(`Getting chunks for document: ${documentId}`);

    const document = await DocumentRepo.getById(documentId);
    if (!document) {
      console.log(`Document not found: ${documentId}`);
      return res.status(404).json({
        success: false,
        message: 'Document not found'
      });
    }

    const chunks = await DocumentChunkRepo.listByDocumentId(documentId);

    console.log(`Found ${chunks.length} chunks for document: ${documentId}`);

    res.json({
      success: true,
      chunks: chunks.map(c => ({
        _id: c.id,
        content: c.content,
        chunkIndex: c.chunkIndex,
        metadata: c.metadata
      }))
    });

  } catch (error) {
    console.error('Error getting document chunks:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get document chunks',
      error: error.message
    });
  }
});

// POST /api/documents/:id/embedding-check - Verify embeddings are working and report status
router.post('/:id/embedding-check', async (req, res) => {
  try {
    const documentId = req.params.id;
    console.log(`Received embedding check request for document ID: ${documentId}`);
    
    const document = await DocumentRepo.getById(documentId);
    if (!document) {
      console.log(`Document not found for ID: ${documentId}`);
      return res.status(404).json({ success: false, message: 'Document not found' });
    }

    console.log(`Found document with ID: ${documentId}, name: ${document.name}`);
    
    const chunks = await DocumentChunkRepo.listByDocumentId(documentId);
    const totalChunks = chunks.length;
    console.log(`Found ${totalChunks} chunks for document ID: ${documentId}`);
    
    const embeddedCountBefore = chunks.filter(c => Array.isArray(c.embedding) && c.embedding.length > 0).length;
    console.log(`Chunks with embeddings before: ${embeddedCountBefore}`);

    // If there are chunks without embeddings, create and save embeddings for them
    const chunksToEmbed = chunks.filter(c => !Array.isArray(c.embedding) || c.embedding.length === 0);
    console.log(`Chunks that need embedding: ${chunksToEmbed.length}`);
    
    if (chunksToEmbed.length > 0) {
      console.log(`Creating embeddings for ${chunksToEmbed.length} chunks of document ${documentId}`);
      
      // Get content for chunks that need embeddings
      const contents = chunksToEmbed.map(c => c.content);
      console.log(`Processing ${contents.length} texts for embedding`);
      
      // Generate embeddings
      const embeddings = await EmbeddingService.embedTexts(contents);
      console.log(`Generated ${embeddings.length} embeddings`);
      
      // Save embeddings to database
      for (let i = 0; i < chunksToEmbed.length; i++) {
        if (embeddings[i]) {
          await DocumentChunkRepo.updateEmbeddingById(chunksToEmbed[i].id, embeddings[i]);
          console.log(`Saved embedding for chunk ID: ${chunksToEmbed[i].id}`);
        }
      }
      
      console.log(`Successfully created and saved embeddings for ${chunksToEmbed.length} chunks`);
    }

    // Get updated counts
    const updatedChunks = await DocumentChunkRepo.listByDocumentId(documentId);
    const embeddedCountAfter = updatedChunks.filter(c => Array.isArray(c.embedding) && c.embedding.length > 0).length;
    console.log(`Chunks with embeddings after: ${embeddedCountAfter}`);

    // Try embedding a sample text to verify model availability
    console.log('Testing Ollama service with sample text');
    const sampleText = totalChunks > 0 ? updatedChunks[0].content.slice(0, 2000) : 'hello world';
    const [vec] = await EmbeddingService.embedTexts([sampleText]);
    const vectorDim = Array.isArray(vec) ? vec.length : 0;
    console.log(`Sample embedding test successful, vector dimension: ${vectorDim}`);

    const newlyEmbedded = embeddedCountAfter - embeddedCountBefore;
    const message = newlyEmbedded > 0 
      ? `Successfully created embeddings for ${newlyEmbedded} chunks` 
      : 'All chunks already have embeddings';

    const result = {
      success: true,
      message: message,
      totalChunks,
      embeddedCount: embeddedCountAfter,
      vectorDim,
      newlyEmbedded
    };
    
    console.log(`Sending embedding check response for document ID: ${documentId}`, result);
    return res.json(result);
  } catch (error) {
    console.error('Embedding check failed for document ID:', req.params.id, error);
    return res.status(500).json({ success: false, message: 'Embedding check failed', error: error.message });
  }
});

// POST /api/documents/:id/create-embeddings - Create embeddings for all chunks of a document
router.post('/:id/create-embeddings', async (req, res) => {
  try {
    const documentId = req.params.id;
    console.log(`Received request to create embeddings for document ID: ${documentId}`);
    
    const document = await DocumentRepo.getById(documentId);
    if (!document) {
      console.log(`Document not found for ID: ${documentId}`);
      return res.status(404).json({ success: false, message: 'Document not found' });
    }

    console.log(`Found document with ID: ${documentId}, name: ${document.name}`);
    
    const chunks = await DocumentChunkRepo.listByDocumentId(documentId);
    const totalChunks = chunks.length;
    
    console.log(`Found ${totalChunks} chunks for document ID: ${documentId}`);
    
    if (totalChunks === 0) {
      console.log(`No chunks found for document ID: ${documentId}`);
      return res.json({ 
        success: true, 
        message: 'No chunks found for this document', 
        totalChunks: 0, 
        processedChunks: 0 
      });
    }

    console.log(`Creating embeddings for ${totalChunks} chunks of document ${documentId}`);
    
    // Get content for all chunks
    const contents = chunks.map(c => c.content);
    
    // Generate embeddings
    const embeddings = await EmbeddingService.embedTexts(contents);
    
    // Save embeddings to database
    let processedChunks = 0;
    for (let i = 0; i < chunks.length; i++) {
      if (embeddings[i]) {
        await DocumentChunkRepo.updateEmbeddingById(chunks[i].id, embeddings[i]);
        processedChunks++;
      }
    }
    
    console.log(`Successfully created and saved embeddings for ${processedChunks} chunks of document ${documentId}`);

    const result = {
      success: true,
      message: `Successfully created embeddings for ${processedChunks} out of ${totalChunks} chunks`,
      totalChunks,
      processedChunks
    };
    
    console.log(`Sending response for document ID: ${documentId}`, result);
    return res.json(result);
  } catch (error) {
    console.error('Create embeddings failed for document ID:', req.params.id, error);
    return res.status(500).json({ success: false, message: 'Create embeddings failed', error: error.message });
  }
});

// GET /api/documents/ollama-status - Check if Ollama service is accessible
router.get('/ollama-status', async (req, res) => {
  try {
    console.log('Checking Ollama service status');
    const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
    const model = process.env.OLLAMA_EMBED_MODEL || 'dengcao/Qwen3-Embedding-0.6B:Q8_0';
    
    console.log(`Testing connection to Ollama at ${ollamaUrl} with model ${model}`);
    
    // Test if Ollama is running
    const response = await axios.get(`${ollamaUrl}/api/tags`, { timeout: 5000 });
    console.log('Ollama service is accessible');
    
    // Check if the specific model is available
    const models = response.data?.models || [];
    const modelExists = models.some(m => m.name === model);
    console.log(`Model ${model} ${modelExists ? 'found' : 'not found'} in Ollama`);
    
    return res.json({
      success: true,
      ollamaUrl,
      model,
      modelExists,
      models: models.map(m => m.name)
    });
  } catch (error) {
    console.error('Ollama service check failed:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to connect to Ollama service',
      error: error.message
    });
  }
});

module.exports = router;