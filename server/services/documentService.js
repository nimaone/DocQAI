const fs = require('fs').promises;
const path = require('path');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const { DocumentRepo } = require('../sqlite_repos/documents');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const EmbeddingService = require('./embeddingService');

class DocumentService {
  constructor() {
    this.chunkSize = 1000; // Default chunk size
    this.chunkOverlap = 200; // Default overlap
  }

  async extractTextFromFile(filePath, fileType) {
    console.log(`Extracting text from ${fileType} file: ${filePath}`);
    
    try {
      switch (fileType.toLowerCase()) {
        case 'pdf':
          return await this.extractFromPDF(filePath);
        case 'txt':
          return await this.extractFromTXT(filePath);
        case 'docx':
        case 'doc':
          return await this.extractFromDOCX(filePath);
        default:
          throw new Error(`Unsupported file type: ${fileType}`);
      }
    } catch (error) {
      console.error(`Error extracting text from ${fileType} file:`, error);
      throw error;
    }
  }

  async extractFromPDF(filePath) {
    const dataBuffer = await fs.readFile(filePath);
    const data = await pdfParse(dataBuffer);
    return data.text;
  }

  async extractFromTXT(filePath) {
    return await fs.readFile(filePath, 'utf8');
  }

  async extractFromDOCX(filePath) {
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value;
  }

  splitIntoChunks(text) {
    console.log(`Splitting text into chunks (size: ${this.chunkSize}, overlap: ${this.chunkOverlap})`);
    
    const chunks = [];
    const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0);
    
    let currentChunk = '';
    let chunkIndex = 0;

    for (const sentence of sentences) {
      const trimmedSentence = sentence.trim();
      if (!trimmedSentence) continue;

      const potentialChunk = currentChunk + (currentChunk ? '. ' : '') + trimmedSentence;

      if (potentialChunk.length <= this.chunkSize) {
        currentChunk = potentialChunk;
      } else {
        if (currentChunk) {
          chunks.push({
            content: currentChunk + '.',
            chunkIndex: chunkIndex++,
            metadata: {}
          });
        }
        currentChunk = trimmedSentence;
      }
    }

    // Add the last chunk if it exists
    if (currentChunk) {
      chunks.push({
        content: currentChunk + '.',
        chunkIndex: chunkIndex++,
        metadata: {}
      });
    }

    console.log(`Created ${chunks.length} chunks from document`);
    return chunks;
  }

  async processDocument(documentId) {
    console.log(`Starting document processing for ID: ${documentId}`);
    
    try {
      const document = await DocumentRepo.getById(documentId);
      if (!document) {
        throw new Error('Document not found');
      }

      // Update status to processing
      await DocumentRepo.updateProcessing(documentId, { status: 'processing', processingProgress: 10 });

      // Extract text from file
      const text = await this.extractTextFromFile(document.filePath, document.type);
      await DocumentRepo.updateProcessing(documentId, { content: text, processingProgress: 50 });

      // Split into chunks
      const chunks = this.splitIntoChunks(text);
      await DocumentRepo.updateProcessing(documentId, { processingProgress: 80 });

      // Save chunks to database
      const chunkDocuments = chunks.map(chunk => ({
        documentId: document.id,
        content: chunk.content,
        chunkIndex: chunk.chunkIndex,
        metadata: chunk.metadata
      }));

      await DocumentChunkRepo.insertMany(chunkDocuments);

      // Compute and store embeddings for chunks
      try {
        const savedChunks = await DocumentChunkRepo.listByDocumentId(document.id);
        const contents = savedChunks.map(c => c.content);
        const vectors = await EmbeddingService.embedTexts(contents);
        for (let i = 0; i < savedChunks.length; i++) {
          if (vectors[i]) {
            await DocumentChunkRepo.updateEmbeddingById(savedChunks[i].id, vectors[i]);
          }
        }
      } catch (embedErr) {
        console.error('Failed to embed document chunks:', embedErr.message || embedErr);
        // Continue without embeddings; retrieval can fallback
      }

      // Update document status
      await DocumentRepo.updateProcessing(documentId, {
        status: 'processed',
        processingProgress: 100,
        chunks: chunks.length
      });

      console.log(`Document processing completed for ID: ${documentId}`);
      return document;

    } catch (error) {
      console.error(`Error processing document ${documentId}:`, error);
      
      // Update document with error status
      await DocumentRepo.updateProcessing(documentId, { status: 'error', errorMessage: error.message });
      
      throw error;
    }
  }

  async deleteDocumentFiles(document) {
    try {
      if (document.filePath && await fs.access(document.filePath).then(() => true).catch(() => false)) {
        await fs.unlink(document.filePath);
        console.log(`Deleted file: ${document.filePath}`);
      }
    } catch (error) {
      console.error(`Error deleting file ${document.filePath}:`, error);
    }
  }
}

module.exports = new DocumentService();