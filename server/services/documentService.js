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

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${parseFloat((n / Math.pow(1024, i)).toFixed(1))} ${units[i]}`;
}

/** A complete PDF ends with %%EOF near the tail; absence means a cut-off upload. */
function isTruncatedPdf(buf) {
  if (!buf || buf.length < 8) return true;
  if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') return false; // not a PDF at all
  const tail = buf.subarray(Math.max(0, buf.length - 2048)).toString('ascii');
  return !tail.includes('%%EOF');
}

/** Reject obviously broken uploads before pdf-parse throws its cryptic error. */
function assertPdfComplete(buf, filePath) {
  if (!buf || buf.length === 0) throw new Error('Uploaded PDF is empty (0 bytes)');
  if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('File is not a valid PDF (missing %PDF header)');
  }
}

/**
 * Best-effort text salvage from a broken PDF: decode literal (...) and hex
 * <...> text objects without needing a valid xref table. Handles WinAnsi and
 * UTF-16BE (with BOM) strings; drops binary noise.
 */
function extractRawPdfText(buf) {
  let raw;
  try {
    raw = buf.toString('latin1');
  } catch {
    return '';
  }
  const parts = [];
  // Only strings inside text-showing operations (BT ... ET blocks with Tj/TJ)
  // are real visible text. Other literal strings are metadata/images/noise.
  const btRe = /BT([\s\S]*?)ET/g;
  let bt;
  guard = 0;
  const litIn = /\((?:\\.|[^\\()])*\)/g;
  const hexIn = /<([0-9a-fA-F\s]{4,1024})>/g;
  while ((bt = btRe.exec(raw)) !== null && guard++ < 50000) {
    const block = bt[1];
    if (!/T[jJ]/.test(block)) continue;
    let sm;
    litIn.lastIndex = 0;
    let g2 = 0;
    while ((sm = litIn.exec(block)) !== null && g2++ < 5000) {
      const inner = sm[0].slice(1, -1).replace(/\\([\\()nrtbf])/g, (_, c) => {
        switch (c) {
          case 'n': return '\n';
          case 'r': return '\r';
          case 't': return '\t';
          case 'b': return '\b';
          case 'f': return '\f';
          default: return c;
        }
      }).replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
      if (inner) parts.push(decodePdfChunk(inner));
    }
    hexIn.lastIndex = 0;
    g2 = 0;
    while ((sm = hexIn.exec(block)) !== null && g2++ < 5000) {
      const hex = sm[1].replace(/\s+/g, '');
      if (hex.length < 4 || hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) continue;
      try {
        parts.push(decodePdfChunk(Buffer.from(hex, 'hex').toString('latin1')));
      } catch { /* skip bad hex */ }
    }
  }
  return parts
    .map((p) => String(p || '').trim())
    // keep only chunks that look like real text (letters dominate, little noise)
    .filter((p) => {
      if (p.length < 8) return false;
      const letters = (p.match(/[\p{L}]/gu) || []).length;
      const noise = (p.match(/[^ \p{L}\p{N}\p{P}\p{Zs}\n\r\t]/gu) || []).length;
      return letters >= 5 && letters / p.length > 0.45 && noise / p.length < 0.1;
    })
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodePdfChunk(s) {
  if (!s) return '';
  // UTF-16BE with BOM (þÿ in latin1)
  if (s.charCodeAt(0) === 0xFE && s.charCodeAt(1) === 0xFF) {
    let out = '';
    for (let i = 2; i + 1 < s.length; i += 2) {
      const code = (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1);
      if (code === 0) continue;
      out += String.fromCharCode(code);
    }
    return out;
  }
  return s;
}

/**
 * Is the salvaged text actually readable (not compressed garbage)?
 * Requires enough natural-language words: letters dominate AND the average
 * word looks like language (letters only, reasonable length). Random base64-ish
 * tokens like "ljs.bRe@7]-Cg3I" fail the second check.
 */
function isReadableText(s, minChars = 200) {
  if (!s || typeof s !== 'string') return false;
  const t = s.trim();
  if (t.length < minChars) return false;
  const letters = (t.match(/[\p{L}]/gu) || []).length;
  if (letters / t.length < 0.5) return false;
  const words = t.split(/\s+/).filter(Boolean);
  const clean = words.filter((w) => /^[\p{L}\p{M}]{2,24}$/u.test(w));
  // enough real words and they must be the clear majority of tokens
  return clean.length >= 20 && clean.length / words.length > 0.6;
}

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
        assertPdfComplete(buf, filePath);
        try {
          const data = await pdfParse(buf);
          if (data && typeof data.text === 'string' && data.text.trim().length > 0) return data.text;
          throw new Error('pdf-parse returned empty text');
        } catch (err) {
          // Broken PDFs (e.g. truncated uploads) kill pdf-parse with
          // "Invalid PDF structure". Salvage what we can; refuse garbage.
          log.warn({ err: err.message }, 'pdf-parse failed, trying raw text fallback');
          const salvaged = extractRawPdfText(buf);
          if (isReadableText(salvaged, 200)) {
            log.warn({ chars: salvaged.length }, 'Salvaged partial text from broken PDF');
            return salvaged;
          }
          if (isTruncatedPdf(buf)) {
            throw new Error(
              'این PDF ناقص آپلود شده (فقط ' + formatBytes(buf.length) +
              ' رسیده و نشان پایان فایل (%%EOF) وجود ندارد). ' +
              'لطفاً فایل کامل را دوباره آپلود کنید. (' + err.message + ')'
            );
          }
          throw new Error('این PDF خوانده نشد (' + err.message + '). آن را دوباره به‌صورت PDF ذخیره و آپلود کنید.');
        }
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
