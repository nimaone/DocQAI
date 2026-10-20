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

/** Clean the text before chunking: fewer tokens, no broken lines. */
function normalizeText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Split into sentences; the punctuation stays with its sentence. */
function splitSentences(text) {
  return text
    .split(/(?<=[.!?؟؛;])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Cut a sentence that is longer than the limit into word-aligned pieces. */
function splitLongSentence(sentence, limit) {
  if (sentence.length <= limit) return [sentence];
  const pieces = [];
  let current = '';
  for (const word of sentence.split(/\s+/).filter(Boolean)) {
    if (!current) {
      current = word;
      continue;
    }
    if (current.length + 1 + word.length <= limit) {
      current += ' ' + word;
      continue;
    }
    pieces.push(current);
    current = word;
  }
  if (current) pieces.push(current);
  return pieces;
}

/** The tail of a chunk, cut on a word boundary (the overlap of the next chunk). */
function overlapTail(text, overlap) {
  if (overlap <= 0 || !text) return '';
  if (text.length <= overlap) return text;
  const slice = text.slice(-overlap);
  const space = slice.indexOf(' ');
  return space === -1 ? slice : slice.slice(space + 1);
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

  /**
   * Split the text into overlapping chunks.
   * A chunk never grows over the limit (a single word is the only exception)
   * and the overlap always starts at a word boundary, so no chunk begins with
   * half a word.
   */
  splitIntoChunks(text, options) {
    const opts = options || {};
    const chunkSize = Math.max(1, opts.chunkSize || this.chunkSize);
    const overlapRaw = opts.chunkOverlap !== undefined ? opts.chunkOverlap : this.chunkOverlap;
    const chunkOverlap = Math.max(0, Math.min(overlapRaw, chunkSize - 1));

    const normalized = normalizeText(text);
    const sentences = splitSentences(normalized);
    const chunks = [];
    let parts = [];
    let length = 0;

    const flush = () => {
      if (!parts.length) return;
      const content = parts.join(' ').trim();
      if (content) chunks.push({ content, chunkIndex: chunks.length, metadata: {} });
      parts = [];
      length = 0;
    };

    for (const sentence of sentences) {
      for (const piece of splitLongSentence(sentence, chunkSize)) {
        if (length > 0 && length + 1 + piece.length > chunkSize) {
          // The tail of the finished chunk becomes the overlap of the next one.
          const tail = overlapTail(parts.join(' '), chunkOverlap);
          flush();
          if (tail && tail.length + 1 + piece.length <= chunkSize) {
            parts = [tail];
            length = tail.length;
          }
        }
        parts.push(piece);
        length += (length > 0 ? 1 : 0) + piece.length;
      }
    }
    flush();

    log.info({ chunks: chunks.length, chars: normalized.length }, 'Created ' + chunks.length + ' chunks');
    return chunks;
  }

  /**
   * Queue a document for processing. The same document is never processed
   * twice at the same time: a second call waits for the running job.
   */
  async processDocument(documentId) {
    const running = this._running || (this._running = new Map());
    if (running.has(documentId)) return running.get(documentId);
    const job = enqueueProcess(documentId, runPipeline).finally(() => {
      running.delete(documentId);
    });
    running.set(documentId, job);
    return job;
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
  // The progress bar follows the real work (batches), not fixed steps.
  const setProgress = (value) =>
    DocumentRepo.updateProcessing(documentId, { processingProgress: value }).catch(() => {});
  try {
    await DocumentRepo.updateProcessing(documentId, {
      status: 'processing', processingProgress: 5, errorMessage: null
    });
    const text = await svc.extractTextFromFile(document.filePath, document.type);
    if (!text || text.trim().length === 0) throw new Error('Extracted document text is empty');
    await DocumentRepo.updateProcessing(documentId, { content: text, processingProgress: 30 });

    const chunks = svc.splitIntoChunks(text, { chunkSize, chunkOverlap });
    if (chunks.length === 0) throw new Error('The document produced no chunks');

    // Embed the chunks in batches (one model call per batch).
    const vectors = await EmbeddingService.embedTexts(chunks.map((c) => c.content), {
      onProgress: (done, total) => {
        const ratio = total > 0 ? done / total : 1;
        void setProgress(35 + Math.round(ratio * 50));
      },
    });

    // One write pass: the chunks and their vectors are stored together.
    await DocumentChunkRepo.deleteByDocumentId(document.id);
    await DocumentChunkRepo.insertMany(chunks.map((c, i) => ({
      documentId: document.id,
      content: c.content,
      chunkIndex: c.chunkIndex,
      metadata: c.metadata,
      embedding: vectors[i],
    })));
    await setProgress(95);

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
