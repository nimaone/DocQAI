const fs = require('fs').promises;
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const { DocumentRepo } = require('../sqlite_repos/documents');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const EmbeddingService = require('./embeddingService');
const { log } = require('../middleware/security');

const QUEUE_CONCURRENCY = parseInt(process.env.DOC_PROCESS_CONCURRENCY || '2', 10);
const processQueue = [];
let activeWorkers = 0;

function enqueueProcess(documentId, runner) {
  return new Promise((resolve, reject) => {
    processQueue.push({ documentId, runner, resolve, reject });
    pumpQueue();
  });
}

async function pumpQueue() {
  if (activeWorkers >= QUEUE_CONCURRENCY) return;
  const job = processQueue.shift();
  if (!job) return;
  activeWorkers += 1;
  try {
    const result = await job.runner(job.documentId);
    job.resolve(result);
  } catch (err) {
    job.reject(err);
  } finally {
    activeWorkers -= 1;
    pumpQueue();
  }
}

class DocumentService {
  constructor() {
    this.chunkSize = 1000;
    this.chunkOverlap = 200;
  }

  async extractTextFromFile(filePath, fileType) {
    log.info('Extracting text from file');
    switch (fileType.toLowerCase()) {
      case 'pdf': {
        const buf = await fs.readFile(filePath);
        const data = await pdfParse(buf);
        return data.text;
      }
      case 'txt':
        return await fs.readFile(filePath, 'utf8');
      case 'docx':
      case 'doc': {
        const result = await mammoth.extractRawText({ path: filePath });
        return result.value;
      }
      default:
        throw new Error('Unsupported file type: ' + fileType);
    }
  }

  splitIntoChunks(text, options) {
    const opts = options || {};
    const chunkSize = opts.chunkSize || this.chunkSize;
    const overlapRaw = opts.chunkOverlap !== undefined ? opts.chunkOverlap : this.chunkOverlap;
    const chunkOverlap = Math.max(0, Math.min(overlapRaw, chunkSize - 1));
    const rawParts = text.split(/([.!?؟؛\n]+)/);
    const sentences = [];
    for (let i = 0; i < rawParts.length; i += 2) {
      const s = (rawParts[i] || '').trim();
      if (s.length > 0) sentences.push(s);
    }
    const chunks = [];
    let chunkIndex = 0;
    let current = '';
    for (const sentence of sentences) {
      const candidate = current ? current + ' ' + sentence : sentence;
      if (candidate.length <= chunkSize) {
        current = candidate;
      } else {
        if (current) {
          chunks.push({ content: current, chunkIndex: chunkIndex++, metadata: {} });
        }
        if (chunkOverlap > 0 && current.length > chunkOverlap) {
          current = current.slice(-chunkOverlap) + ' ' + sentence;
          if (current.length > chunkSize) current = sentence;
        } else {
          current = sentence;
        }
      }
    }
    if (current) {
      chunks.push({ content: current, chunkIndex: chunkIndex++, metadata: {} });
    }
    log.info('Created ' + chunks.length + ' chunks');
    return chunks;
  }

  async processDocument(documentId) {
    return enqueueProcess(documentId, runPipeline);
  }

  async deleteDocumentFiles(document) {
    try {
      const exists = await fs.access(document.filePath).then(() => true).catch(() => false);
      if (document.filePath && exists) {
        await fs.unlink(document.filePath);
        log.info('Deleted document file');
      }
    } catch (error) {
      log.error({ err: error.message }, 'Error deleting file');
    }
  }
}

async function runPipeline(documentId) {
  log.info('Starting document processing for ID: ' + documentId);
  const document = await DocumentRepo.getById(documentId);
  if (!document) throw new Error('Document not found');
  let chunkSize = 1000;
  let chunkOverlap = 200;
  try {
    const settingsMod = require('../routes/settingsRoutes');
    const s = settingsMod.getSettings ? settingsMod.getSettings() : null;
    if (s && Number.isInteger(s.chunkSize)) chunkSize = s.chunkSize;
    if (s && Number.isInteger(s.chunkOverlap)) chunkOverlap = s.chunkOverlap;
  } catch (e) { /* defaults */ }
  const svc = new DocumentService();
  try {
    await DocumentRepo.updateProcessing(documentId, { status: 'processing', processingProgress: 10 });
    const text = await svc.extractTextFromFile(document.filePath, document.type);
    if (!text || text.trim().length === 0) throw new Error('Extracted document text is empty');
    await DocumentRepo.updateProcessing(documentId, { content: text, processingProgress: 50 });
    const chunks = svc.splitIntoChunks(text, { chunkSize, chunkOverlap });
    await DocumentRepo.updateProcessing(documentId, { processingProgress: 80 });
    // Remove any stale chunks first so re-processing is idempotent (no duplicates)
    await DocumentChunkRepo.deleteByDocumentId(document.id);
    const chunkDocuments = chunks.map((c) => ({
      documentId: document.id, content: c.content, chunkIndex: c.chunkIndex, metadata: c.metadata
    }));
    await DocumentChunkRepo.insertMany(chunkDocuments);
    const savedChunks = await DocumentChunkRepo.listByDocumentId(document.id);
    const vectors = await EmbeddingService.embedTexts(savedChunks.map((c) => c.content));
    for (let i = 0; i < savedChunks.length; i++) {
      if (vectors[i]) await DocumentChunkRepo.updateEmbeddingById(savedChunks[i].id, vectors[i]);
    }
    await DocumentRepo.updateProcessing(documentId, {
      status: 'processed', processingProgress: 100, chunks: chunks.length
    });
    log.info('Document processing completed for ID: ' + documentId);
    return document;
  } catch (error) {
    log.error({ err: error.message }, 'Error processing document ' + documentId);
    await DocumentRepo.updateProcessing(documentId, { status: 'error', errorMessage: error.message });
    throw error;
  }
}

module.exports = new DocumentService();
module.exports.enqueueProcess = enqueueProcess;
