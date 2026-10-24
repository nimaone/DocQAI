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
    // \u200C (نیم‌فاصله) is part of Persian words — stripping it would also
    // break the letter-ratio check for Persian PDFs.
    .filter((p) => {
      if (p.length < 8) return false;
      const letters = (p.match(/[\p{L}\u200C\u200D]/gu) || []).length;
      const noise = (p.match(/[^ \p{L}\p{N}\p{P}\p{Zs}\n\r\t\u200C\u200D]/gu) || []).length;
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
  // Strip surrounding punctuation (., ؟ ، ؛ : «»() etc.) so "داد." and
  // "می‌شود،" still count as words. \u200C (نیم‌فاصله) و \u200D joiner are
  // part of Persian words (می‌شود، نیم‌فاصله) and must be accepted —
  // otherwise every Persian text fails this check.
  const clean = words.filter((w) => {
    const core = w.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '');
    return /^[\p{L}\p{M}\u200C\u200D]{2,30}$/u.test(core);
  });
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

/**
 * Some PDF producers store RTL (Persian/Arabic) runs in *visual* order:
 * the whole run — letters AND word order — is flipped left-to-right, so
 * pdf-parse hands us text that reads backwards
 * ("بوچراچ ساسا رب" instead of "بر اساس چارچوب"). The browser then applies
 * the Unicode bidi algorithm on already-reversed text and the chunk looks
 * garbled both in the viewer AND in the embeddings sent to the LLM.
 *
 * Fix strategy — anchor-based sub-run reversal:
 * 1. Find maximal RTL-only spans (no Latin letters inside).
 * 2. Inside a span, locate "anchor" tokens: known-correct Persian words
 *    (>= 4 chars). A fully garbled span has no anchors; a healthy span is
 *    all anchors; a mixed span has anchors only on the healthy side.
 * 3. Reverse only the minimal unknown segments between/around anchors.
 * A fully-unknown span is flipped wholesale only when the flip scores
 * clearly better. Healthy spans (no unknown tokens) are never touched.
 *
 * Two post-passes finish the job:
 * - a stranded tanvin/diacritic-only token ("کامال ً") is re-attached to
 *   the previous word ("کاملاً");
 * - a diacritic-only LINE (pdf-parse sometimes puts "ً" on its own line,
 *   see DB line 4) is merged into the previous line before span detection.
 */
const COMMON_FA_WORDS = new Set(
  [
    ...require('./faLexicon'),
    ...'در و به از که این است را با برای بر یک ها می شود شد شده کند کنند دارد دارند شود بود بودند هست هستند ولی اما اگر چون تا نیز هم نه چه خود ما شما ایشان آن آنها اینکه ولیه زبان فارسی انگلیسی هویت ترکیبی مقاومت تطبیق ترکیب پرسش پاسخ سوال متن تحقیق بررسی سیستم دانشجو دانشگاه آموزش پژوهش گزارش تحلیل درباره طور کلی ابزار بسیار منسجم علمی تحقیق کیفی حوزه ساختار کامل چارچوب اساس بپرسد مثال جای پرسیدن مستقیم بیان ساده ترجمه دقیق رسمی مصاحبه باید باشد باشند گیرد گیرند دهد دهند است بود بودند شده کرده داده گفته آمده رفته دیده شود شوند کند دارد تواند خواهد شاید فقط بلکه حتی هنوز دیگر بین میان روی زیر بالا پایین قبل بعد هنگام زمان سال ماه روز شب صبح ظهر عصر شخص مردم جامعه فرهنگ کشور جهان کار زندگی دیگر همه هیچ هر کدام کجا چرا چگونه چطور وقتی آنچه همین همان چنین همانطور خیلی کم زیاد خوب بد بزرگ کوچک جدید قدیم درست غلط مهم ادامه نقد دقیق ارائه نقاط قوت پوشش نظری سوالات هدف بخش داده همان سازه جلوگیری دوزبانه وجود کنار انگلیسی آموزان ایرانی حیاتی باعث شرکت کننده احساسات پیچیده مشکل سلیس منظور چرایی چگونگی فقط اکتفا مدام بخواهد بزند دلیل بیاورد عالی حرکت شروع سپس تدریج وارد مباحث عمیق انتزاعی مثل دوگانگی خوبی میدهم مفهوم کلیدی طراحی نظری مذاکره پژوهش شناسی کاملا همانندسازی دوگانگی غربی فرهنگی رفتار متفاوت خانه داده غنی خواهد داد تمرین قرار مصاحبه گر شوید نادرست تکراری تولید تمرین دوم سوم اول غرب شرقی غربزده افتخار گاهی فعال احساس واقعی بحران تجربه تقلید خطر پاسخ کلیشه مایل اثر اعتماد نفس آیلتس مسلط سخت دانشجوی اخر مهندسی نرم افزار تمرکز کاراکتر بدونم فعلا مثلا باشه بتونه آخر سال ک بده بدم اونو اول هم هوش مصنوعی باشد شخصیت محاوره ایتر دقیقتر گنگ سنگین معمولی جنبه تخصصی تصاحب مقاصد آمادگی متوجه نشد صمیمی ایجاد رسمی عمدتا رسمیتر رسمی‌تر روند روش یافته یافته‌ها توصیف توصیف‌ها'.split(/\s+/)
  ]
);

// eslint-disable-next-line no-misleading-character-class
const stripJoiners = (w) => String(w || '').replace(/[‌‍]/g, '');
const stripEdgePunct = (w) => String(w || '').replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '');
const reverseStr = (s) => [...String(s || '')].reverse().join('');
// Arabic diacritics (harakat/tanvin) are not punctuation: "کامالً" is the
// word "کاملا" plus a tanvin, so they must be stripped before lookup.
const stripDiacritics = (w) => String(w || '').replace(/[ً-ْٰۖ-ۭ]/g, '');

// Common Persian suffixes/prefixes that turn a known word into an unknown
// one ("شخصیت" → "شخصیتی", "فرهنگ" → "فرهنگی"). Stripping them lets the
// reversal scorer recognise garbled runs without bloating the dictionary.
const FA_AFFIXES = [
  'هایی', 'های', 'ها', 'ترین', 'تر', 'م', 'ی', 'ای', 'ان', 'اند', 'ات', 'ات',
  'اش', 'ام', 'یم', 'یت', 'ش', 'ت', 'یی', 'ه', 'ۀ', 'ی'
];

const stripAffix = (core) => {
  for (const suf of FA_AFFIXES) {
    if (core.length - suf.length >= 3 && core.endsWith(suf)) {
      const stem = core.slice(0, core.length - suf.length);
      if (COMMON_FA_WORDS.has(stem)) return stem;
    }
  }
  return null;
};

/**
 * A few Persian words only differ by a final alef ("کاملا" / "کامال"). Try the
 * alef-swapped variants so both spellings resolve to the same entry.
 */
const alefVariants = (core) => {
  if (!core.endsWith('ا')) {
    const withAlef = core + 'ا';
    if (COMMON_FA_WORDS.has(withAlef)) return withAlef;
    return null;
  }
  const without = core.slice(0, -1);
  if (COMMON_FA_WORDS.has(without)) return without;
  return null;
};

const coreOf = (tok) => stripJoiners(stripEdgePunct(stripDiacritics(tok)));
/**
 * Words of the document being processed that are recognised as valid Persian.
 * A document often spells the same term in both orders (a heading in logical
 * order, a body line in visual order). When an unknown token is the mirror
 * image of one of these words, the token is a reversed duplicate and can be
 * repaired even though the word itself is not in the static lexicon.
 */
let docVocabulary = new Set();
const isKnown = (tok) => {
  const c = coreOf(tok);
  if (c.length < 2) return false;
  if (COMMON_FA_WORDS.has(c)) return true;
  if (docVocabulary.has(c)) return true;
  if (stripAffix(c) !== null) return true;
  return alefVariants(c) !== null;
};
// Anchors must be long: short words collide with reversed fragments too
// easily and would split a garbled run into pieces.
const isAnchor = (tok) => {
  const c = coreOf(tok);
  return c.length >= 4 && COMMON_FA_WORDS.has(c);
};
const isRtlTok = (tok) => /[\u0600-\u06FF]/.test(tok) && !/[A-Za-z]/.test(tok);

/**
 * Split a fused healthy+garbled token ("زبانبوچراچ" → "زبان" + "بوچراچ").
 * The healthy side stays in place (it becomes an anchor); the garbled side
 * is left in storage order for the segment flip below. Fires only when one
 * side is known as-is, the other is unknown as-is but known when mirrored —
 * so real long words like "پرسشنامه" (short + both sides ambiguous) never split.
 */
function peelFused(tok) {
  if (!isRtlTok(tok) || isKnown(tok)) return [tok];
  const chars = [...tok];
  if (chars.length < 9) return [tok];
  for (let k = 4; k <= chars.length - 4; k++) {
    const left = chars.slice(0, k).join('');
    const right = chars.slice(k).join('');
    if (!isKnown(left) || coreOf(left).length < 3 || isKnown(right)) continue;
    const clean = coreOf(reverseStr(right));
    if (clean.length >= 3 && isKnown(clean)) return [left, right];
  }
  for (let k = chars.length - 4; k >= 4; k--) {
    const left = chars.slice(0, k).join('');
    const right = chars.slice(k).join('');
    if (!isKnown(right) || coreOf(right).length < 3 || isKnown(left)) continue;
    const clean = coreOf(reverseStr(left));
    if (clean.length >= 3 && isKnown(clean)) return [left, right];
  }
  return [tok];
}

/** Repair one maximal RTL-only span using anchors. See fixReversedRtl. */
function fixRtlSpan(span) {
  // Pre-pass: split fused healthy+garbled tokens so the healthy side can
  // act as an anchor ("زبانبوچراچ" → "زبان" + "بوچراچ").
  let parts = span.split(/(\s+)/).flatMap((p) => {
    if (!p || /^\s+$/.test(p)) return [p];
    const peeled = peelFused(p);
    if (peeled.length === 1) return [p];
    return [peeled[0], ' ', peeled[1]];
  });
  const toks = () => parts.filter((p) => p && !/^\s+$/.test(p));
  if (!toks().some(isRtlTok)) return span;
  const rebuild = () => {
    const t = toks();
    const anchorIdx = new Set();
    t.forEach((tok, i) => { if (isRtlTok(tok) && isAnchor(tok)) anchorIdx.add(i); });
    return { t, anchorIdx };
  };
  let { t, anchorIdx } = rebuild();
  const unknown = t.filter((tok) => isRtlTok(tok) && !isKnown(tok));
  if (unknown.length === 0) return parts.join('');
  // Map token index -> position inside `parts` for in-place replacement.
  const posOf = new Map();
  let ti = 0;
  parts.forEach((p, pi) => { if (p && !/^\s+$/.test(p)) { posOf.set(ti, pi); ti += 1; } });
  // Case A: no anchors — flip the whole span if it scores clearly better,
  // else mirror single tokens whose mirror is a known word.
  if (anchorIdx.size === 0) {
    const joined0 = parts.join('');
    const flipped = reverseStr(joined0);
    const before = t.filter(isKnown).length;
    const after = flipped.split(/\s+/).filter(isKnown).length;
    if (after - before >= 2 && (before <= 1 || after >= before * 2)) return flipped;
    return parts.map((p) => {
      if (!p || /^\s+$/.test(p) || !isRtlTok(p) || isKnown(p)) return p;
      const m = p.match(/^([\p{P}\p{S}]*)(.*?)([\p{P}\p{S}]*)$/u);
      if (!m) return p;
      const mir = reverseStr(m[2]);
      return isKnown(mir) ? m[1] + mir + m[3] : p;
    }).join('');
  }  // Case B: anchors + unknown segments — reverse each maximal unknown
  // segment if the flip yields at least 2 known words.
  let cur = [];
  const segs = [];
  const flush = () => { if (cur.length) segs.push(cur); cur = []; };
  t.forEach((tok, i) => {
    if (!isRtlTok(tok) || anchorIdx.has(i)) { flush(); return; }
    cur.push(i);
  });
  flush();
  for (const seg of segs) {
    const segText = seg.map((i) => parts[posOf.get(i)]).join(' ');
    const flippedToks = reverseStr(segText).split(' ');
    if (flippedToks.filter(isKnown).length >= 2) {
      seg.forEach((tokIdx, k) => { parts[posOf.get(tokIdx)] = flippedToks[k]; });
    }
  }
  // Case C: single unknown tokens whose mirror is a known word. The segment
  // flip above only fires on multi-token runs, so a lone reversed word
  // ("یاهکند" → "دنکای") is repaired on its own here.
  parts = parts.map((p) => {
    if (!p || /^[\s]+$/.test(p) || !isRtlTok(p) || isKnown(p)) return p;
    const m = p.match(/^([\p{P}\p{S}]*)(.*?)([\p{P}\p{S}]*)$/u);
    if (!m || !m[2]) return p;
    const mir = reverseStr(m[2]);
    return isKnown(mir) ? m[1] + mir + m[3] : p;
  });
  let joined = parts.join('');
  // A lone tanvin/diacritic stranded by the flip ("کامال ً") belongs to the
  // previous word ("کاملاً"): re-attach diacritic-only tokens.
  joined = joined.replace(/(\S) ([ً-ْـ]+)(?=\s|$)/gu, '$1$2');
  return joined;
}

/** Maximal RTL-only spans: no Latin letters inside. */
const RTL_SPAN_RE = /[‌‍\u0600-\u06FF0-9][‌‍\u0600-\u06FF0-9\s\u200C\u200D.,;:!?؟؛،«»()\[\]"'“”‘’\-–—ً-ْ]{4,}[‌‍\u0600-\u06FF0-9]/gu;

/**
 * Words of the current document that are known-correct Persian. Used to
 * detect reversed duplicates of document-specific terms.
 */
/**
 * Collect the words of the document that are already recognised as correct
 * Persian. Reversed duplicates of these words can then be repaired even when
 * the term itself is not part of the static lexicon.
 */
const harvestVocabulary = (text) => {
  const vocab = new Set();
  for (const tok of String(text || '').split(/\s+/)) {
    if (!isRtlTok(tok)) continue;
    const c = coreOf(tok);
    if (c.length >= 3 && COMMON_FA_WORDS.has(c)) vocab.add(c);
  }
  docVocabulary = vocab;
};

/** Fix visual-order RTL spans (anchor-based; healthy text untouched). */
function fixReversedRtl(text) {
  let input = String(text || '');
  if (!/[\u0600-\u06FF]/.test(input)) return input;
  // pdf-parse sometimes strands a tanvin on its own line ("ً", DB line 4);
  // glue it to the previous line so the span keeps its diacritic.
  input = input.replace(/\n[^\S\n]*([ً-ْـ]+)(?=\s|$)/gu, ' $1');
  harvestVocabulary(input);
  let spanCount = 0;
  const out = input.replace(RTL_SPAN_RE, (span) => {
    spanCount += 1;
    return fixRtlSpan(span);
  });
  if (out !== input) {
    log.info({ spanCount }, 'Fixed visual-order RTL spans in extracted PDF text');
    return out;
  }
  return input;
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
          if (data && typeof data.text === 'string' && data.text.trim().length > 0) {
            // Some PDFs store Persian/Arabic glyphs in visual (reversed)
            // order — repair before chunking so both the viewer and the
            // embeddings see the correct text.
            return fixReversedRtl(data.text);
          }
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
  let appSettings = null;
  try {
    const settingsMod = require('../routes/settingsRoutes');
    appSettings = settingsMod.getSettings ? settingsMod.getSettings() : null;
    if (appSettings && Number.isInteger(appSettings.chunkSize)) chunkSize = appSettings.chunkSize;
    if (appSettings && Number.isInteger(appSettings.chunkOverlap)) chunkOverlap = appSettings.chunkOverlap;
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

    // Contextual enrichment (roadmap 1.4): a short LLM-written context is
    // prepended to each chunk before embedding. The stored content, the BM25
    // tokens and the citations keep the bare chunk; the context lives in
    // metadata.context. A failing model embeds the chunks as they are.
    let contexts = new Array(chunks.length).fill('');
    if (appSettings && appSettings.contextualEnrichment) {
      try {
        const { enrichChunks } = require('./contextEnricher');
        const { resolveProvider } = require('./chatService');
        const { provider, model } = resolveProvider(appSettings);
        contexts = await enrichChunks({
          documentName: document.originalName || document.name,
          chunks: chunks.map((c) => c.content),
          provider,
          model,
          onProgress: (done, total) => {
            // 30→35 while the contexts are written; the embeddings take 35→85.
            setProgress(30 + Math.round((done / Math.max(1, total)) * 5));
          },
        });
      } catch (e) {
        log.warn({ err: e.message }, 'Contextual enrichment failed, embedding the bare chunks');
      }
    }

    // Embed the chunks in batches (one model call per batch): the
    // contextualized text (context + chunk) when a context exists.
    const embedInputs = chunks.map((c, i) => (contexts[i] ? `${contexts[i]}\n\n${c.content}` : c.content));
    const vectors = await EmbeddingService.embedTexts(embedInputs, {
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
      metadata: contexts[i] ? { ...(c.metadata || {}), context: contexts[i] } : c.metadata,
      embedding: vectors[i],
    })));

    // The section outline (roadmap 4.3): structural, no model call, and a
    // failure never breaks the ingest — the agentic loop simply gets no
    // outline tool payload for this document.
    try {
      const { buildOutlineForDocument } = require('./outlineService');
      await buildOutlineForDocument(document.id);
    } catch (e) {
      log.warn({ err: e.message }, 'Outline build failed, the document works without it');
    }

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
module.exports.fixReversedRtl = fixReversedRtl;
module.exports.isKnownToken = isKnown;
module.exports.COMMON_FA_WORDS = COMMON_FA_WORDS;
