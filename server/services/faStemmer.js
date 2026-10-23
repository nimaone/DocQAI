/**
 * Light Persian stemming for the BM25 keyword search (roadmap 1.5 / 5.3).
 *
 * A Persian query and a Persian document rarely use the same word form:
 * «کتاب» in the question, «کتاب‌ها / کتابها / کتابهایی» in the text. The
 * dense retrieval bridges that with embeddings; BM25 saw different tokens and
 * missed. This stemmer conflates the productive noun/adjective suffixes the
 * roadmap names — «ها / های / تر / ترین» and their possessive family — in
 * both places (the query and every chunk, symmetrically).
 *
 * It is deliberately light, not a full Hazm-style analyzer:
 * - only tokens made of Persian/Arabic letters are touched (Latin stays);
 * - a suffix is stripped only while at least 3 characters remain
 *   («پاها» keeps its form — «پا» is too short to trust);
 * - «ی» (the indefinite/ezafe) is NOT stripped: it destroys real words
 *   («چای» → «چا»);
 * - standalone suffix segments left over by a ZWNJ split («کتاب‌ها» →
 *   «کتاب» + «ها») are dropped as particles — they carry no meaning alone.
 *
 * Pure functions, no lexicon, no settings: the caller decides whether the
 * retrieval runs with stemming (settings.bm25Stemming, eval --stemming).
 */

// Longest first so «هایشان» is never eaten by «های» or «ها».
const STRIP_SUFFIXES = [
  'هایشان', 'هایتان', 'هایمان',
  'هایی', 'هایم', 'هایت', 'هایش',
  'های', 'ترین', 'ها', 'تر',
];

// Segments that only ever follow a stem: dropped when the tokenizer's ZWNJ
// split leaves them alone («بزرگ‌ترین» → «بزرگ» + «ترین» → «ترین» goes away).
const PARTICLES = new Set([
  ...STRIP_SUFFIXES,
  'شان', 'مان', 'تان', 'اش', // possessives: «خانه‌مان» → «خانه»
  'یم', 'ید', 'اند',          // verb persons: «رفتیم» never splits, but «رفت‌یم»-style segments do
]);

const MIN_STEM = 3;
const PERSIAN_WORD = /^[\u0621-\u064A\u0660-\u0669\u067E\u0686\u0698\u06A9\u06AF\u06CC\u06F0-\u06F9]+$/;

/** Does this token carry a strippable Persian suffix? */
function hasPersianShape(token) {
  return PERSIAN_WORD.test(token);
}

/**
 * Strip the productive suffixes, repeatedly (longest match first, at most
 * three rounds — «بزرگترینها» → «بزرگترین» → «بزرگ»), never below the
 * minimum stem length.
 * @param {string} token already folded/lowercased by the tokenizer
 * @returns {string} the stem, or the token unchanged
 */
function stemToken(token) {
  if (!token || token.length <= MIN_STEM || !hasPersianShape(token)) return token;
  let word = token;
  for (let round = 0; round < 3; round++) {
    let stripped = false;
    for (const suffix of STRIP_SUFFIXES) {
      if (word.length - suffix.length >= MIN_STEM && word.endsWith(suffix)) {
        word = word.slice(0, -suffix.length);
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }
  return word;
}

/** A token that is nothing but a suffix («ها», «ترین» after a ZWNJ split). */
function isSuffixParticle(token) {
  return PARTICLES.has(token);
}

module.exports = { stemToken, isSuffixParticle, STRIP_SUFFIXES, PARTICLES };
