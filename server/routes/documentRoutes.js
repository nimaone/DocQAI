const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { DocumentRepo } = require('../sqlite_repos/documents');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const DocumentService = require('../services/documentService');
const EmbeddingService = require('../services/embeddingService');
const { getOutline } = require('../services/outlineService');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');

const router = express.Router();
router.use(authenticate);

const ALLOWED = {
  'application/pdf': ['.pdf'],
  'text/plain': ['.txt'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/msword': ['.doc'],
};

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    cb(null, 'document-' + Date.now() + '-' + Math.round(Math.random() * 1E9) + path.extname(file.originalname));
  }
});

function fileFilter(req, file, cb) {
  const ext = path.extname(file.originalname).toLowerCase();
  const allowedExts = Object.values(ALLOWED).flat();
  if (!allowedExts.includes(ext)) return cb(new Error('Unsupported file type: ' + ext), false);
  if (ALLOWED[file.mimetype] && !ALLOWED[file.mimetype].includes(ext)) {
    return cb(new Error('MIME/extension mismatch'), false);
  }
  cb(null, true);
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 50 * 1024 * 1024 },
  // Keep one broken upload from wedging the whole pipeline: fail the request
  // instead of silently saving a partial file.
});

/**
 * Multer/busboy decodes multipart filenames as latin1, so non-ASCII names
 * (e.g. Persian) arrive mojibake like "Ø¯Ø±Ø³Øª". Re-interpreting the bytes
 * as UTF-8 restores the real name. Already-correct names pass through.
 */
function decodeFilename(name) {
  const s = String(name || '');
  if (!s) return s;
  // Fast path: pure ASCII was never mangled.
  if (/^[\x00-\x7F]*$/.test(s)) return s;
  try {
    const fixed = Buffer.from(s, 'latin1').toString('utf8');
    // Accept only if the round-trip is stable and it looks like real text.
    if (Buffer.from(fixed, 'utf8').toString('latin1') === s && !/�/.test(fixed)) return fixed;
  } catch { /* fall through */ }
  // Repair double-encoded names (UTF-8 bytes decoded twice).
  try {
    const twice = Buffer.from(Buffer.from(s, 'latin1').toString('utf8'), 'latin1').toString('utf8');
    if (!/�/.test(twice)) return twice;
  } catch { /* fall through */ }
  return s;
}

router.get('/test', (req, res) => {
  res.json({ success: true, message: 'Document routes are working' });
});

router.get('/', async (req, res) => {
  try {
    const documents = await DocumentRepo.listAll(req.user.id);
    res.json({ success: true, documents: documents.map(d => ({
      _id: d.id, name: d.name, type: d.type, size: d.size,
      uploadedAt: d.createdAt, status: d.status,
      processingProgress: d.processingProgress, chunks: d.chunks,
      errorMessage: d.errorMessage
    })) });
  } catch (error) {
    log.error({ err: error.message }, 'Error fetching documents');
    res.status(500).json({ success: false, message: 'Failed to fetch documents' });
  }
});

router.post('/upload', (req, res, next) => {
  upload.single('document')(req, res, (err) => {
    if (err) {
      // Multer errors (LIMIT_FILE_SIZE, truncated multipart, …): remove the
      // partial file so it can never reach the PDF parser.
      if (req.file && req.file.path) {
        fs.unlink(req.file.path, () => {});
      }
      log.error({ err: err.message, code: err.code }, 'Upload middleware failed');
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'File is larger than 50 MB'
        : 'Upload was interrupted (' + (err.message || 'connection reset') + '). Please try again.';
      return res.status(400).json({ success: false, message });
    }
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });
    const originalName = decodeFilename(req.file.originalname);
    const ext = path.extname(originalName).toLowerCase().replace('.', '');
    const document = await DocumentRepo.create({
      userId: req.user.id, name: originalName,
      originalName, type: ext,
      size: req.file.size, filePath: req.file.path,
    });
    // Sanity: a PDF that arrived without its end-of-file marker was cut off in
    // transit — fail fast with a clear message instead of "Invalid PDF structure".
    if (ext === 'pdf') {
      try {
        const head = Buffer.alloc(5);
        const fd = fs.openSync(req.file.path, 'r');
        fs.readSync(fd, head, 0, 5, 0);
        const stat = fs.fstatSync(fd);
        const tailLen = Math.min(2048, stat.size);
        const tail = Buffer.alloc(tailLen);
        fs.readSync(fd, tail, 0, tailLen, Math.max(0, stat.size - tailLen));
        fs.closeSync(fd);
        const okHeader = head.toString('ascii') === '%PDF-';
        const okTail = tail.toString('ascii').includes('%%EOF');
        if (!okHeader || !okTail) {
          fs.unlink(req.file.path, () => {});
          await DocumentRepo.delete(document.id).catch(() => {});
          return res.status(400).json({
            success: false,
            message: !okHeader
              ? 'File is not a valid PDF (missing %PDF header).'
              : 'PDF upload is incomplete (missing end-of-file marker) — please upload the file again.',
          });
        }
      } catch (e) {
        // If the check itself fails, let the processing pipeline report it.
        log.warn({ err: e.message }, 'PDF pre-check skipped');
      }
    }
    DocumentService.processDocument(document.id)
      .then(() => log.info('Done processing ' + document.id))
      .catch(e => log.error({ err: e.message }, 'Processing failed ' + document.id));
    res.status(202).json({ success: true, message: 'Document uploaded, processing queued', document: {
      _id: document.id, name: document.name, type: document.type, size: document.size,
      uploadedAt: document.createdAt, status: document.status,
      processingProgress: document.processingProgress, chunks: document.chunks,
      errorMessage: document.errorMessage
    } });
  } catch (error) {
    log.error({ err: error.message }, 'Error uploading document');
    res.status(500).json({ success: false, message: 'Failed to upload document' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const document = await DocumentRepo.deleteAtomic(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    await DocumentService.deleteDocumentFiles(document);
    res.json({ success: true, message: 'Document deleted successfully' });
  } catch (error) {
    log.error({ err: error.message }, 'Error deleting document');
    res.status(500).json({ success: false, message: 'Failed to delete document' });
  }
});

router.get('/:id/download', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    const uploadsDir = path.join(__dirname, '..', 'uploads');
    const resolved = path.resolve(document.filePath);
    if (!resolved.startsWith(path.resolve(uploadsDir) + path.sep) || !fs.existsSync(resolved)) {
      return res.status(404).json({ success: false, message: 'Document file not found' });
    }
    return res.download(resolved, document.originalName || document.name);
  } catch (error) {
    log.error({ err: error.message }, 'Error downloading document');
    return res.status(500).json({ success: false, message: 'Failed to download document' });
  }
});

router.get('/:id/content', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    if (document.content && document.content.length > 0) {
      return res.json({ success: true, content: document.content,
        document: { _id: document.id, name: document.name, type: document.type } });
    }
    if (document.type === 'txt' && document.filePath && fs.existsSync(document.filePath)) {
      const content = fs.readFileSync(document.filePath, 'utf8');
      return res.json({ success: true, content,
        document: { _id: document.id, name: document.name, type: document.type } });
    }
    return res.status(404).json({ success: false, message: 'Document content not available yet' });
  } catch (error) {
    log.error({ err: error.message }, 'Error getting document content');
    res.status(500).json({ success: false, message: 'Failed to get document content' });
  }
});

router.get('/:id/chunks', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    const chunks = await DocumentChunkRepo.listByDocumentId(req.params.id);
    res.json({ success: true, chunks: chunks.map(c => ({
      _id: c.id, content: c.content, chunkIndex: c.chunkIndex, metadata: c.metadata
    })) });
  } catch (error) {
    log.error({ err: error.message }, 'Error getting document chunks');
    res.status(500).json({ success: false, message: 'Failed to get document chunks' });
  }
});

/**
 * The structural outline of one document (title/level/start chunk per
 * section). Documents ingested before the outline feature have none stored:
 * getOutline builds it on demand once, which doubles as the backfill. The
 * document viewer's table of contents and the jump-to-source navigation eat
 * this.
 */
router.get('/:id/outline', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    const sections = await getOutline(req.params.id);
    res.json({ success: true, sections });
  } catch (error) {
    log.error({ err: error.message }, 'Error getting document outline');
    res.status(500).json({ success: false, message: 'Failed to get document outline' });
  }
});

/** Status of one document (used by the upload dialog for the live progress). */
router.get('/:id', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    return res.json({ success: true, document: {
      _id: document.id, name: document.name, type: document.type, size: document.size,
      uploadedAt: document.createdAt, status: document.status,
      processingProgress: document.processingProgress, chunks: document.chunks,
      errorMessage: document.errorMessage
    } });
  } catch (error) {
    log.error({ err: error.message }, 'Error fetching the document');
    return res.status(500).json({ success: false, message: 'Failed to fetch the document' });
  }
});

async function backfillEmbeddings(documentId) {
  const chunks = await DocumentChunkRepo.listByDocumentId(documentId);
  const missing = chunks.filter(c => !Array.isArray(c.embedding) || c.embedding.length === 0);
  if (missing.length > 0) {
    const vectors = await EmbeddingService.embedTexts(missing.map(c => c.content));
    // One write pass for all the missing vectors.
    const entries = [];
    for (let i = 0; i < missing.length; i++) {
      if (Array.isArray(vectors[i])) entries.push({ id: missing[i].id, embedding: vectors[i] });
    }
    if (entries.length > 0) await DocumentChunkRepo.updateEmbeddings(entries);
  }
  const after = await DocumentChunkRepo.listByDocumentId(documentId);
  const embedded = after.filter(c => Array.isArray(c.embedding) && c.embedding.length > 0);
  const vectorDim = embedded.length > 0 ? embedded[0].embedding.length : 0;
  return { totalChunks: after.length, embeddedCount: embedded.length, vectorDim };
}

router.post('/:id/embedding-check', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    const r = await backfillEmbeddings(req.params.id);
    return res.json({ success: true, message: 'Embedding check done', totalChunks: r.totalChunks, embeddedCount: r.embeddedCount, vectorDim: r.vectorDim });
  } catch (error) {
    log.error({ err: error.message }, 'Embedding check failed');
    return res.status(500).json({ success: false, message: 'Embedding check failed' });
  }
});

// Description: Queue document for re-processing (extract, chunk, embed) — used to retry errored docs or to re-embed after an embedding-model change
router.post('/:id/reprocess', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    await DocumentRepo.updateProcessing(document.id, {
      status: 'processing', processingProgress: 0, chunks: 0, errorMessage: null
    });
    DocumentService.processDocument(document.id)
      .then(() => log.info('Reprocessed ' + document.id))
      .catch(e => log.error({ err: e.message }, 'Reprocessing failed ' + document.id));
    return res.status(202).json({ success: true, message: 'Document reprocessing queued', document: {
      _id: document.id, name: document.name, status: 'processing', processingProgress: 0
    } });
  } catch (error) {
    log.error({ err: error.message }, 'Error queueing reprocessing');
    return res.status(500).json({ success: false, message: 'Failed to queue reprocessing' });
  }
});

router.post('/:id/create-embeddings', async (req, res) => {
  try {
    const document = await DocumentRepo.getById(req.params.id, req.user.id);
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' });
    const r = await backfillEmbeddings(req.params.id);
    return res.json({ success: true, message: 'Embeddings created', totalChunks: r.totalChunks, embeddedCount: r.embeddedCount, vectorDim: r.vectorDim });
  } catch (error) {
    log.error({ err: error.message }, 'Create embeddings failed');
    return res.status(500).json({ success: false, message: 'Create embeddings failed' });
  }
});

module.exports = router;
