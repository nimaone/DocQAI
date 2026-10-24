/**
 * The section outline of a document (roadmap 4.3).
 *
 * Extraction is STRUCTURAL: heading lines are recognized in the stored full
 * text (numbering like "3.2" / «فصل دوم», keyword and capitalization
 * signals) — zero model calls, so it works offline and at ingest time. Each
 * heading is located in the chunk sequence, which gives every section the
 * chunk it starts at.
 *
 * The outline feeds the `outline` tool of the agentic loop: the model first
 * sees where a document goes, then searches and reads inside the right
 * section (the RIT-RAG pattern: retrieval suggests where to look, the agent
 * decides what to read). Nothing in the static pipeline reads it — building
 * it changes no answer until the agent is turned on.
 */

const { DocumentRepo } = require('../sqlite_repos/documents');
const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const { DocumentOutlineRepo } = require('../sqlite_repos/documentOutlines');
const { log } = require('../middleware/security');

/** A heading line is short; long lines are prose even when they look titled. */
const MAX_TITLE_CHARS = 90;
const MAX_TITLE_WORDS = 14;
/** A line repeating this often is a running page header, not a heading. */
const RUNNING_HEADER_MIN_REPEATS = 3;
/** How much of a title must appear in a chunk to locate it. */
const LOCATE_MIN_CHARS = 24;

const DIGITS_FA = '۰۱۲۳۴۵۶۷۸۹';
const DIGITS_AR = '٠١٢٣٤٥٦٧٨٩';

/** Persian and Arabic digits to Latin, so numbering patterns match both. */
function toLatinDigits(text) {
  return String(text || '').replace(/[۰-۹٠-٩]/g, (ch) => {
    const fa = DIGITS_FA.indexOf(ch);
    if (fa !== -1) return String(fa);
    return String(DIGITS_AR.indexOf(ch));
  });
}

/** Comparison form: digits, case and spacing (incl. ZWNJ) do not matter. */
function squash(text) {
  return toLatinDigits(String(text || ''))
    .toLowerCase()
    .replace(/[\u200c\u200f\u200e\s]+/g, ' ')
    .replace(/["'«»()]/g, '')
    .trim();
}

const NUMBERING = /^\d+(?:[.\-–]\d+)*[.)]?\s+\S/;
const ZWNJ = '\u200c';

const KEYWORD_LEVEL_1 = [
  'فصل', 'بخش', 'مقدمه', 'پیشگفتار', 'چکیده', 'نتیجه', 'جمع\u200cبندی', 'جمعبندی',
  'منابع', 'مراجع', 'پیوست', 'فهرست',
  'chapter', 'section', 'part', 'appendix', 'abstract', 'introduction',
  'conclusion', 'summary', 'references', 'contents',
];

/** The heading level of a line: numbering depth, keyword, or plain 2. */
function headingLevel(line, latin) {
  const numbering = latin.match(/^(\d+(?:[.\-–]\d+)*)/);
  if (numbering) {
    const depth = numbering[1].split(/[.\-–]/).length;
    return Math.min(3, Math.max(1, depth));
  }
  const lower = latin.toLowerCase();
  if (KEYWORD_LEVEL_1.some((k) => lower.startsWith(k))) return 1;
  return 2;
}

function isKeywordHeading(line, latin) {
  const lower = latin.toLowerCase().replace(/^["'«»\s]+/, '');
  return KEYWORD_LEVEL_1.some((k) => lower.startsWith(k + ' ') || lower === k
    || lower.startsWith(k + ':') || lower.startsWith(k + ZWNJ));
}

function isCapsHeading(line) {
  // Latin-only shouting case (e.g. "PERSONALITY DISORDERS"): at least two
  // words (a hex string or a tracking code is not a section) and more
  // letters than digits (codes like "20266EDWHLG9TY96" are not either).
  if (!/^[\x00-\x7F]+$/.test(line) || !/[A-Z]/.test(line) || /[a-z]/.test(line)) return false;
  const letters = line.replace(/[^A-Z]/g, '').length;
  const digits = line.replace(/[^0-9]/g, '').length;
  return line.trim().split(/\s+/).length >= 2 && letters >= 6 && letters > digits;
}

/**
 * The heading lines of a full text, in order: [{ title, level }].
 * Pure function — the same text always gives the same outline.
 */
function extractOutlineFromText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());

  // Running page headers/footers repeat on every page: count first, drop later.
  const seen = new Map();
  for (const line of lines) {
    if (!line) continue;
    const key = squash(line);
    if (key) seen.set(key, (seen.get(key) || 0) + 1);
  }

  const outline = [];
  for (const line of lines) {
    if (!line) continue;
    const latin = toLatinDigits(line);

    // Cheap rejections first: a heading is a short line that does not end
    // like a sentence, is not a bare page number, and is not prose-sized.
    if (line.length < 2 || line.length > MAX_TITLE_CHARS) continue;
    if (lineEndsSentence(line)) continue;
    if (/^[\d\s.\-–\u200c]*(page|صفحه)?[\d\s.\-–\u200c]*$/i.test(latin.trim())) continue;
    if (line.split(/\s+/).length > MAX_TITLE_WORDS) continue;

    const numbered = NUMBERING.test(latin);
    const keyword = isKeywordHeading(line, latin);
    const caps = isCapsHeading(line);
    if (!numbered && !keyword && !caps) continue;

    // A formula that starts with a number ("1 / 0.16 = 6.25") is not a
    // section, and a numbered line whose rest has no real word is one too.
    if (line.includes('=') || latin.replace(/[^\p{L}]/gu, '').length < 2) continue;

    // A table-of-contents line glues the page number to the title
    // ("1 Introduction4"); the real heading reappears later in the body
    // without it. Keep the "Contents" heading itself, drop its entries.
    if (/[a-zA-Z]\d{1,4}$/.test(latin) && /\d/.test(latin.slice(0, latin.length - 4))) continue;

    // The table of contents also lists sections with dotted leaders — the
    // heading "فهرست مطالب" itself stays, its dotted entries do not.
    if (/\.{3,}|…{2,}/.test(line)) continue;

    const key = squash(line);
    if ((seen.get(key) || 0) >= RUNNING_HEADER_MIN_REPEATS) continue;

    const title = line.replace(/[.:]\s*$/, '').trim();
    const last = outline[outline.length - 1];
    if (last && squash(last.title) === key) continue; // repeated heading
    outline.push({ title, level: headingLevel(line, latin) });
  }
  return outline;
}

/** A heading does not end like a sentence (commas either). */
function lineEndsSentence(line) {
  return /[.!?؛؟!…][")»\]]*$/.test(line) || /[،,;]\s*$/.test(line);
}

/**
 * The chunk a heading starts at: the first chunk that contains the heading
 * text (the overlap tail may repeat it in the next chunk too — the first one
 * wins). Comparison ignores case, ZWNJ and digit script.
 */
function locateHeading(title, chunks) {
  const full = squash(title);
  const head = squash(title).slice(0, LOCATE_MIN_CHARS);
  for (const probe of [full, head]) {
    if (probe.length < 4) continue;
    const hit = chunks.find((c) => squash(c.content).includes(probe));
    if (hit) return hit.chunkIndex;
  }
  return null;
}

/**
 * Build (or rebuild) the outline of a document from its stored text and
 * chunks, and store it. Never throws into the caller's pipeline — an outline
 * that cannot be built is an absent outline.
 * @returns {Promise<Array<{title:string,level:number,chunkIndex:number}>>}
 */
async function buildOutlineForDocument(documentId) {
  const sections = await computeOutline(documentId);
  await DocumentOutlineRepo.replaceForDocument(documentId, sections);
  log.info({ documentId, sections: sections.length }, 'Document outline built');
  return sections;
}

/** The outline rows without touching the database. */
async function computeOutline(documentId) {
  const document = await DocumentRepo.getById(documentId);
  if (!document || !document.content) return [];
  const chunks = await DocumentChunkRepo.listByDocumentIds([documentId], { includeEmbeddings: false });
  if (chunks.length === 0) return [];

  const headings = extractOutlineFromText(document.content);
  const sections = [];
  let lastChunkIndex = 0;
  for (const heading of headings) {
    const located = locateHeading(heading.title, chunks);
    // A heading the chunker smeared across a boundary still belongs right
    // after the previous one: inherit instead of dropping the section.
    const chunkIndex = located === null ? lastChunkIndex : located;
    lastChunkIndex = chunkIndex;
    sections.push({ ...heading, chunkIndex });
  }
  return sections;
}

/**
 * The stored outline of a document. Documents from before this feature have
 * none: it is built on demand (once), which also serves as the backfill.
 */
async function getOutline(documentId) {
  const stored = await DocumentOutlineRepo.listByDocumentId(documentId);
  if (stored.length > 0) {
    return stored.map(({ title, level, chunkIndex }) => ({ title, level, chunkIndex }));
  }
  return buildOutlineForDocument(documentId);
}

module.exports = {
  extractOutlineFromText,
  buildOutlineForDocument,
  computeOutline,
  getOutline,
  locateHeading,
  squash,
  toLatinDigits,
};
