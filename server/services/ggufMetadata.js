/**
 * Minimal GGUF header reader.
 *
 * The model picker needs to answer one question for the user: "what IS this
 * file?". A filename alone is often wrong (renamed downloads, hashes, ...), so
 * we read the metadata block that every GGUF starts with. Only the small
 * scalar keys we care about are materialised; large arrays (tokenizer vocab)
 * are skipped without decoding, which keeps this fast even for 100k-token
 * vocabs.
 *
 * Reference: https://github.com/ggerganov/ggml/blob/master/docs/gguf.md
 */
const fs = require('fs');
const path = require('path');

const MAGIC = 'GGUF';
const MAX_SCAN_BYTES = 64 * 1024 * 1024; // metadata is at the start; never read past this
const START_BYTES = 256 * 1024;

const VALUE_TYPES = {
  UINT8: 0, INT8: 1, UINT16: 2, INT16: 3, UINT32: 4, INT32: 5,
  FLOAT32: 6, BOOL: 7, STRING: 8, ARRAY: 9, UINT64: 10, INT64: 11, FLOAT64: 12,
};

// llama.cpp ggml_type file types (used only when the filename carries no quant tag)
const FILE_TYPES = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 4: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1',
  10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M',
  16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS', 21: 'Q2_K_S',
  22: 'IQ3_XS', 23: 'IQ3_XXS', 24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M',
  28: 'IQ2_S', 29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M', 32: 'BF16',
};

class BufferReader {
  constructor(fd, size) {
    this.fd = fd;
    this.size = size;
    this.buf = Buffer.alloc(0);
    this.pos = 0;
  }

  _ensure(n) {
    if (this.pos + n <= this.buf.length) return;
    const want = Math.min(this.size, Math.max(this.pos + n, this.buf.length * 2, START_BYTES));
    if (want > MAX_SCAN_BYTES && this.pos + n > MAX_SCAN_BYTES) {
      throw new Error('GGUF metadata is unexpectedly large');
    }
    if (want <= this.buf.length) throw new Error('Unexpected end of GGUF metadata');
    const next = Buffer.alloc(want);
    this.buf.copy(next, 0, 0, this.buf.length);
    const read = fs.readSync(this.fd, next, this.buf.length, want - this.buf.length, this.buf.length);
    this.buf = next.subarray(0, this.buf.length + read);
    if (this.pos + n > this.buf.length) throw new Error('Unexpected end of GGUF metadata');
  }

  bytes(n) {
    this._ensure(n);
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }

  skip(n) {
    this._ensure(n);
    this.pos += n;
  }

  u8() { this._ensure(1); return this.buf[this.pos++]; }
  i8() { this._ensure(1); const v = this.buf.readInt8(this.pos); this.pos += 1; return v; }
  u16() { this._ensure(2); const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v; }
  i16() { this._ensure(2); const v = this.buf.readInt16LE(this.pos); this.pos += 2; return v; }
  u32() { this._ensure(4); const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  i32() { this._ensure(4); const v = this.buf.readInt32LE(this.pos); this.pos += 4; return v; }
  f32() { this._ensure(4); const v = this.buf.readFloatLE(this.pos); this.pos += 4; return v; }
  f64() { this._ensure(8); const v = this.buf.readDoubleLE(this.pos); this.pos += 8; return v; }

  u64() {
    this._ensure(8);
    const v = this.buf.readBigUInt64LE(this.pos);
    this.pos += 8;
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : Number.MAX_SAFE_INTEGER;
  }

  i64() {
    this._ensure(8);
    const v = this.buf.readBigInt64LE(this.pos);
    this.pos += 8;
    return Number(v);
  }

  str() {
    const len = this.u64();
    if (len > this.size) throw new Error('Invalid GGUF string length');
    return this.bytes(len).toString('utf8');
  }

  /** Advance past a value without allocating it (used for huge tokenizer arrays). */
  skipValue(type) {
    switch (type) {
      case VALUE_TYPES.UINT8:
      case VALUE_TYPES.INT8:
      case VALUE_TYPES.BOOL:
        return this.skip(1);
      case VALUE_TYPES.UINT16:
      case VALUE_TYPES.INT16:
        return this.skip(2);
      case VALUE_TYPES.UINT32:
      case VALUE_TYPES.INT32:
      case VALUE_TYPES.FLOAT32:
        return this.skip(4);
      case VALUE_TYPES.UINT64:
      case VALUE_TYPES.INT64:
      case VALUE_TYPES.FLOAT64:
        return this.skip(8);
      case VALUE_TYPES.STRING:
        this.skip(this.u64());
        return undefined;
      case VALUE_TYPES.ARRAY: {
        const elemType = this.u32();
        const count = this.u64();
        for (let i = 0; i < count; i++) this.skipValue(elemType);
        return undefined;
      }
      default:
        throw new Error(`Unknown GGUF value type ${type}`);
    }
  }
}

function readValue(r, type) {
  switch (type) {
    case VALUE_TYPES.UINT8: return r.u8();
    case VALUE_TYPES.INT8: return r.i8();
    case VALUE_TYPES.UINT16: return r.u16();
    case VALUE_TYPES.INT16: return r.i16();
    case VALUE_TYPES.UINT32: return r.u32();
    case VALUE_TYPES.INT32: return r.i32();
    case VALUE_TYPES.FLOAT32: return r.f32();
    case VALUE_TYPES.BOOL: return r.u8() !== 0;
    case VALUE_TYPES.STRING: return r.str();
    case VALUE_TYPES.UINT64: return r.u64();
    case VALUE_TYPES.INT64: return r.i64();
    case VALUE_TYPES.FLOAT64: return r.f64();
    case VALUE_TYPES.ARRAY: {
      const elemType = r.u32();
      const count = r.u64();
      // Vocabularies can hold 100k+ strings — never materialise them.
      if (count > 64) {
        for (let i = 0; i < count; i++) r.skipValue(elemType);
        return null;
      }
      const out = [];
      for (let i = 0; i < count; i++) out.push(readValue(r, elemType));
      return out;
    }
    default:
      throw new Error(`Unknown GGUF value type ${type}`);
  }
}

/** Read the metadata key/value block. Returns { version, keys, values }. */
function readMetadata(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const r = new BufferReader(fd, stat.size);
    const magic = r.bytes(4).toString('ascii');
    if (magic !== MAGIC) throw new Error('Not a GGUF file');
    const version = r.u32();
    if (version < 1 || version > 3) throw new Error(`Unsupported GGUF version ${version}`);
    const legacy = version === 1;
    r[legacy ? 'u32' : 'u64'](); // tensor count (unused)
    const kvCount = r[legacy ? 'u32' : 'u64']();
    const values = {};
    const wanted = (k) => (
      k === 'general.name' ||
      k === 'general.architecture' ||
      k === 'general.file_type' ||
      k === 'general.size_label' ||
      k.endsWith('.context_length')
    );
    for (let i = 0; i < kvCount; i++) {
      const key = r.str();
      const type = r.u32();
      const isWanted = wanted(key);
      if (!isWanted) {
        r.skipValue(type);
      } else {
        values[key] = readValue(r, type);
      }
      // general.* keys are written first by every known converter, so once we
      // have the essentials there is no reason to walk the rest.
      if (values['general.name'] && values['general.architecture'] && values['general.file_type'] !== undefined) {
        if (values['general.size_label'] !== undefined || Object.keys(values).some((k) => k.endsWith('.context_length'))) break;
      }
    }
    return { version, keys: kvCount, values };
  } finally {
    try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

const QUANT_RE = /(?:^|[-_. ])((?:I?Q\d+(?:_[A-Z0-9]{1,4})*)|BF16|F16|F32|F64|MXFP4)(?=$|[-_. ])/i;
const EMBED_RE = /(?:^|[-_. ])(?:bge|e5|gte|nomic|jina|minilm|mpnet|sentence|embed|arctic-embed)(?=$|[-_. ])/i;

/**
 * Heuristic: does this model support thinking/reasoning?
 * The exact answer is only known after loading (see localModelService
 * detectThinkingSupport), which is too expensive for a whole library list —
 * so the list shows a name-based hint: reasoning families (DeepSeek-R1,
 * Qwen3, QwQ, Magistral, gpt-oss, phi-4-reasoning, …) report true,
 * everything else reports false. Embedding models return null (not shown).
 */
const THINKING_RE = /(?:^|[-_. ])(?:deepseek[-_. ]?r1|\br1\b|qwq|qwen3|magistral|gpt[-_. ]?oss|phi[-_. ]?4[-_. ]?reasoning|exaone[-_. ]?deep|nemotron[-_. ]?(?:nano|super|ultra)|reasoning|think(?:ing)?|cot|magistral)(?=$|[-_. ])/i;

function inferThinkingSupport({ name, fileName, displayName, kind } = {}) {
  if (String(kind || '').toLowerCase() === 'embed') return null;
  const hay = [name, fileName, displayName].filter(Boolean).join(' ');
  if (!hay.trim()) return null;
  if (EMBED_RE.test(hay)) return null;
  return THINKING_RE.test(hay);
}

function quantFromName(fileName) {
  const stem = path.basename(fileName, path.extname(fileName));
  const match = stem.match(QUANT_RE);
  return match ? match[1].toUpperCase() : null;
}

function sizeLabelFromName(name) {
  const m = String(name || '').match(/(\d+(?:\.\d+)?)\s*[bB](?=$|[-_. ])/);
  return m ? `${m[1]}B` : null;
}

/** Strip a trailing quant tag so the display name stays readable. */
function cleanName(name, quant) {
  let out = String(name || '').trim();
  if (!out) return out;
  out = out.replace(/\.gguf$/i, '');
  if (quant) {
    const escaped = quant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`[-_. ]?${escaped}$`, 'i');
    if (re.test(out) && out.replace(re, '').trim()) out = out.replace(re, '').trim();
  }
  return out.replace(/[_-]+$/g, '').trim() || String(name || '').trim();
}

/** Some converters put a commit hash (or nothing useful) in general.name. */
function meaningfulName(name) {
  const s = String(name || '').trim();
  if (s.length < 3 || s.length > 96) return false;
  if (/^[0-9a-f]{16,}$/i.test(s)) return false;
  if (/^(model|ggml-model|unknown|gguf)$/i.test(s)) return false;
  return /[a-z]/i.test(s);
}

/**
 * Inspect a .gguf file and derive everything the model picker shows.
 * Never throws for unreadable/corrupt files: the caller gets what could be
 * detected plus an `error` string, so a broken file is still visible.
 */
function inspectGguf(filePath) {
  const out = {
    path: filePath,
    fileName: path.basename(filePath),
    sizeBytes: 0,
    name: null,
    displayName: null,
    architecture: null,
    quantization: null,
    contextLength: null,
    parameterLabel: null,
    kind: 'chat',
    version: null,
    error: null,
  };
  try {
    out.sizeBytes = fs.statSync(filePath).size;
  } catch (e) {
    out.error = `File not readable: ${e.message}`;
    return out;
  }
  try {
    const { version, values } = readMetadata(filePath);
    out.version = version;
    const arch = typeof values['general.architecture'] === 'string' ? values['general.architecture'] : null;
    const metaName = typeof values['general.name'] === 'string' ? values['general.name'].trim() : '';
    const fileType = typeof values['general.file_type'] === 'number' ? values['general.file_type'] : null;
    const sizeLabel = typeof values['general.size_label'] === 'string' ? values['general.size_label'].trim() : '';
    const ctx = arch ? values[`${arch}.context_length`] : null;
    out.architecture = arch;
    out.quantization = quantFromName(out.fileName) || (fileType !== null ? FILE_TYPES[fileType] || null : null);
    out.contextLength = Number.isFinite(Number(ctx)) && Number(ctx) > 0 ? Number(ctx) : null;
    out.parameterLabel = sizeLabel || sizeLabelFromName(metaName) || sizeLabelFromName(out.fileName);
    // The file/folder name is what the user actually recognises; general.name
    // is only a fallback because some converters store hashes there.
    const stem = path.basename(out.fileName, path.extname(out.fileName));
    const folder = path.basename(path.dirname(filePath)).replace(/[-_ ]?gguf$/i, '');
    const candidate = [
      cleanName(stem, out.quantization),
      cleanName(metaName, out.quantization),
      folder,
      stem,
    ].find(meaningfulName);
    out.name = candidate || cleanName(stem, out.quantization);
    out.displayName = out.name;
    out.kind = /bert/i.test(arch || '') || EMBED_RE.test(out.fileName) ? 'embed' : 'chat';
    out.supportsThinking = inferThinkingSupport({ name: out.name, fileName: out.fileName, displayName: out.displayName, kind: out.kind });
  } catch (e) {
    out.error = e.message;
    const base = path.basename(out.fileName, path.extname(out.fileName));
    out.quantization = quantFromName(out.fileName);
    out.name = cleanName(base, out.quantization);
    out.displayName = out.name;
    out.parameterLabel = sizeLabelFromName(out.fileName);
    out.kind = EMBED_RE.test(out.fileName) ? 'embed' : 'chat';
    out.supportsThinking = inferThinkingSupport({ name: out.name, fileName: out.fileName, displayName: out.displayName, kind: out.kind });
  }
  return out;
}

module.exports = {
  inspectGguf,
  readMetadata,
  quantFromName,
  inferThinkingSupport,
  FILE_TYPES,
};
