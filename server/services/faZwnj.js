/**
 * Reconstruct Persian half-spaces (نیم‌فاصله, ZWNJ) in extracted text.
 *
 * PDFs store a compound like "حرفه‌ای" either as one string (fine) or split
 * across a text run / line break ("حرفه" + "ای"). The split form reaches the
 * RAG pipeline as two words, which breaks the search vocabulary and the
 * embedding.
 *
 * Two complementary sources are used:
 *
 *  1. A pair-keyed dictionary (services/faZwnjPairs.json) built from the
 *     494k-word Persian lexicon. The key is the *pair* the extractor sees
 *     ("حرفه" + "ای"), not the ZWNJ-free form, because "حرفهای" is ambiguous
 *     between "حرفه‌ای" and "حرف‌های". This is the precise source.
 *
 *  2. `@persian-tools/persian-tools`'s `halfSpace()`, which applies the
 *     curated Persian prefix/suffix/compound rules (می‌شود، کتاب‌ها، بزرگ‌تر).
 *     It is the fallback for words the lexicon does not contain.
 *
 * Nothing is joined unless a source says so: a wrong ZWNJ changes the word
 * (می‌رود vs میرود), so the default is to leave the space alone.
 */
const fs = require('fs');
const path = require('path');
const { halfSpace } = require('@persian-tools/persian-tools');

const SEP = '\u0001';
const ZWNJ = '\u200C';

let pairs = null;
let tier = null;
let veto = null;
let spaceFreq = null;
let zwnjFreq = null;

/** Space-separated pair counts, mined from fa-bigrams.txt (3.3M pairs). */
function loadSpaceFreq() {
  if (spaceFreq) return spaceFreq;
  try {
    spaceFreq = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, 'faZwnjSpaceFreq.json'), 'utf8'
      )
    );
  } catch {
    spaceFreq = {};
  }
  return spaceFreq;
}

/** ZWNJ pair counts, from faZwnjFreq.json. */
function loadZwnjFreq() {
  if (zwnjFreq) return zwnjFreq;
  try {
    zwnjFreq = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, 'faZwnjFreq.json'), 'utf8'
      )
    );
  } catch {
    zwnjFreq = {};
  }
  return zwnjFreq;
}

/** The pair dictionary: "left\u0001right" -> the joined word. */
function loadPairs() {
  if (pairs) return pairs;
  try {
    pairs = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'faZwnjPairs.json'), 'utf8')
    );
  } catch {
    pairs = {};
  }
  return pairs;
}

/**
 * Pairs that real Persian text writes with a SPACE. The corpus miner found
 * 3.3M space-separated pairs; the ones that we would otherwise join are the
 * noisy-lexicon artefacts ("در واقع", "قرار گرفت", "از دست"). When the
 * corpus says the words are separate, we do not join them — no matter what
 * any word list claims.
 */
function loadVeto() {
  if (veto) return veto;
  try {
    // One "left\u0001right" key per line.
    const txt = fs.readFileSync(
      path.join(__dirname, 'faZwnjVeto.txt'), 'utf8'
    );
    veto = new Set(txt.split('\n'));
    veto.delete('');
  } catch {
    veto = new Set();
  }
  return veto;
}

/**
 * Trust tier per pair key:
 *   2 = real corpus usage  (mined from 1M Persian Wikipedia sentences)
 *   1 = curated corpus      (human-checked Nim Faseleh corpus)
 *   0 = broad lexicon only  (noisy, needs vetting)
 *
 * Tiers 2 and 1 are never vetoed by the function-word blocklists, because a
 * human-checked corpus entry such as "پس‌زمینه" or "شده‌است" is genuine even
 * though its fragments look like function words. Tier 0 hits are checked
 * against the blocklists.
 */
function loadTier() {
  if (tier) return tier;
  try {
    tier = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'faZwnjTier.json'), 'utf8')
    );
  } catch {
    tier = {};
  }
  return tier;
}

/**
 * Left-hand fragments that never form a ZWNJ compound with what follows.
 * These are clitics, conjunctions, prepositions and pronouns. The raw
 * lexicon contains "که‌در", "آن‌در", "برای‌این" as artefacts of how the
 * word list was collected; joining them would be wrong. Genuine compounds
 * with these stems ("آن‌ها", "هم‌پوشانی", "به‌کار") are covered by the
 * curated rule table instead, so blocking the lexicon here is safe.
 */
const FUNC_LEFT = new Set([
  'و', 'یا', 'اما', 'ولی', 'ولیکن', 'اگر', 'چون', 'که', 'تا', 'پس', 'جز',
  'اگرچه', 'چنانچه', 'بنابراین', 'زیرا', 'چراکه', 'هرچند',
  'بر', 'برای', 'درباره', 'طبق', 'مانند', 'مثل', 'غیر', 'ضد', 'نسبت',
  'راجع', 'مبتنی', 'منطبق', 'بجز', 'سوای', 'علاوه', 'غیر از',
  'این', 'آن', 'هر', 'همه', 'هیچ', 'چند', 'چندین', 'همان', 'همین', 'چنین',
  'خود', 'دیگر', 'هرکدام', 'هریک', 'هم', 'وی', 'او', 'من', 'تو',
  'آنها', 'اینها', 'را', 'رای', 'برو', 'تا',
]);

/**
 * Right-hand fragments that never form a ZWNJ compound with what precedes:
 * "که‌این", "ی‌آن", "و‌با", "در‌و" — the lexicon's junk compounds.
 */
const FUNC_RIGHT = new Set([
  'و', 'یا', 'اما', 'ولی', 'ولیکن', 'اگر', 'چون', 'که', 'تا', 'پس', 'جز',
  'این', 'آن', 'هر', 'همه', 'هیچ', 'چند', 'چندین', 'همان', 'همین', 'چنین',
  'خود', 'دیگر', 'را', 'از', 'به', 'در', 'بر', 'با', 'باید', 'بود', 'باشد',
  'است', 'شد', 'شده', 'کرد', 'کرده', 'کند', 'کنند', 'شود', 'گفت', 'آمد',
  'دارد', 'دارند', 'یک', 'هرکدام', 'بودند', 'شدند', 'کردند', 'شوند',
]);

/** Persian/Arabic letters only — the fragments we may join. */
const AR_RE = /[\u0600-\u06FF]/;

/** Punctuation that may cling to a token without being part of the word. */
const EDGE_PUNCT_RE = /^([\p{P}\p{S}]*)(.*?)([\p{P}\p{S}]*)$/u;

/**
 * Split a token into (prefix punctuation, core, suffix punctuation).
 * The core keeps joiners (ZWNJ/ZWJ) — they belong to the word.
 */
function splitToken(token) {
  const m = EDGE_PUNCT_RE.exec(token);
  if (!m) return ['', token, ''];
  return [m[1], m[2], m[3]];
}

/** Is this core a Persian word we could join? */
function isPersianCore(core) {
  if (!core) return false;
  // ZWNJ is allowed: a compound repaired earlier can be the left half of
  // the next join ("نرم‌افزار" + "های" -> "نرم‌افزار‌های").
  const letters = (core.match(/[\u0600-\u06FF]/gu) || []).length;
  return letters >= 2;
}

/**
 * Join two adjacent tokens with a ZWNJ when the dictionary knows the pair.
 * Returns the joined token, or null when the pair is unknown.
 *
 * The blocklists veto *lexicon* hits only. The raw 494k word list contains
 * artefacts like "که‌در" and "شده‌و" that are not real Persian words. Curated
 * entries bypass the veto, because a human-checked corpus entry such as
 * "پس‌زمینه" or "شده‌است" is genuine even though its fragments look like
 * function words.
 */
function joinPair(left, right) {
  const map = loadPairs();
  const key = left + SEP + right;
  const hit = map[key];
  if (!hit) return null;
  const trust = loadTier()[key];
  // Curated (human-checked) compounds bypass the veto: they are genuine even
  // if their fragments look like function words.
  if (trust === 1) return hit;
  // Space-only veto: pairs the corpus NEVER writes with a ZWNJ are two
  // separate words; this also undoes the library's over-eager joins.
  if (loadVeto().has(key)) return null;
  // Space-dominance veto: if the space form is >= 90% of usage, the pair
  // is overwhelmingly a separate-words form (e.g. "شده بودند",
  // "می‌شده است"). Joining would be a false positive, so veto it.
  const sfreq = loadSpaceFreq()[key] || 0;
  const zfreq = loadZwnjFreq()[key] || 0;
  if (sfreq > 0 && zfreq / (sfreq + zfreq) < 0.1) return null;
  // The blocklists veto lexicon hits only (tier 0).
  if (trust === 0 &&
      (FUNC_LEFT.has(left) || FUNC_RIGHT.has(right))) return null;
  return hit;
}

/**
 * Repair half-spaces across whitespace-separated tokens.
 *
 * The tokens are walked once, left to right. When a token and the next one
 * form a known compound they are fused with a ZWNJ and the fused word is
 * itself offered to the next token, so a compound split at several points
 * ("نرم افزار های") is repaired in one pass.
 */
function applyZwnjCompounds(text) {
  const src = String(text || '');
  if (!src || !AR_RE.test(src)) return src;

  // Tokenise, keeping the whitespace so the original layout survives.
  const parts = src.split(/(\s+)/);
  const out = [];

  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i];
    if (!tok || /^\s+$/.test(tok)) {
      out.push(tok);
      continue;
    }

    const [lp, lc, ls] = splitToken(tok);
    if (!isPersianCore(lc)) {
      out.push(tok);
      continue;
    }

    // Fuse as many following tokens as the dictionary allows.
    let core = lc;
    let last = i;
    let trailing = ls;
    for (;;) {
      let k = last + 1;
      while (k < parts.length && /^\s+$/.test(parts[k])) k++;
      if (k >= parts.length) break;

      const [, rc, rs] = splitToken(parts[k]);
      if (!isPersianCore(rc)) break;
      if (!joinPair(core, rc)) break;

      core += ZWNJ + rc;
      last = k;
      if (rs) {
        // The right-hand token carried trailing punctuation: keep it.
        trailing = rs;
        break;
      }
    }

    if (last === i) {
      out.push(tok);
      continue;
    }

    out.push(lp + core + trailing);
    // Skip the whitespace and the tokens that were folded in.
    i = last;
  }

  return out.join('');
}

/**
 * Regex-based prefix/suffix rules for Persian ZWNJ.
 *
 * These are the high-confidence patterns that Persian typography ALWAYS
 * writes with a ZWNJ. They complement the dictionary and persian-tools'
 * halfSpace() by covering cases the dictionary misses.
 *
 * Prefixes (left token):  می، نمی، بی، نا  → always join with next word
 * Suffixes (right token): ها، تر، ترین، ام، ات، اش، مان، تان، شان، های، ...
 */
const ZWNJ_PREFIXES = new Set(['می', 'نمی', 'بی', 'نا']);
const ZWNJ_SUFFIXES = new Set([
  'ها', 'های', 'هایم', 'هایت', 'هایش', 'هایمان', 'هایتان', 'هایشان',
  'تر', 'ترین', 'تری', 'ام', 'ات', 'اش', 'مان', 'تان', 'شان',
  'ای', 'ایم', 'اید', 'اند', 'است', 'بود', 'شد', 'کرد',
]);

/**
 * Apply prefix/suffix regex rules to join adjacent tokens with ZWNJ.
 * Returns the text with ZWNJ inserted where rules fire.
 */
function applyPrefixSuffixRules(text) {
  const src = String(text || '');
  if (!src || !AR_RE.test(src)) return src;

  const parts = src.split(/(\s+)/);
  const out = [];

  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i];
    if (!tok || /^\s+$/.test(tok)) {
      out.push(tok);
      continue;
    }

    const [lp, lc, ls] = splitToken(tok);
    if (!isPersianCore(lc)) {
      out.push(tok);
      continue;
    }

    // Check if current token is a prefix → join with next
    if (ZWNJ_PREFIXES.has(lc) && i + 2 < parts.length) {
      let k = i + 1;
      while (k < parts.length && /^\s+$/.test(parts[k])) k++;
      if (k < parts.length) {
        const [, rc] = splitToken(parts[k]);
        if (isPersianCore(rc)) {
          // Join: prefix + ZWNJ + next word
          const [, , rs] = splitToken(parts[k]);
          out.push(lp + lc + ZWNJ + rc + (rs || ''));
          i = k;
          continue;
        }
      }
    }

    // Check if next token is a suffix → join current + suffix
    let k = i + 1;
    while (k < parts.length && /^\s+$/.test(parts[k])) k++;
    if (k < parts.length) {
      const [, rc, rs] = splitToken(parts[k]);
      if (ZWNJ_SUFFIXES.has(rc) && isPersianCore(lc)) {
        out.push(lp + lc + ZWNJ + rc + (rs || ''));
        i = k;
        continue;
      }
    }

    out.push(tok);
  }

  return out.join('');
}


/**
 * Full repair.
 *
 * Order of operations:
 *   1. The pair dictionary joins the compounds it knows about (exact, and
 *      safe because every entry is backed by real usage or a curated list).
 *   2. The library's rule-based `halfSpace()` handles the rest (می‌شود,
 *      کتاب‌ها, بزرگ‌تر). Its rules are curated but incomplete, and a few
 *      of them are too eager ("بیشتر از" -> "بیشتر‌از").
 *   3. The corpus veto undoes any join the real corpus writes with a space.
 *
 * The veto runs last, so it also corrects the library's over-eager joins.
 */
function repairHalfSpaces(text) {
  const src = String(text || '');
  if (!src || !AR_RE.test(src)) return src;
  const withPairs = applyZwnjCompounds(src);
  // Apply regex-based prefix/suffix rules for high-confidence patterns
  // (می‌، بی‌، نا‌، ـها، ـتر، ـترین) that the dictionary may miss.
  const withRules = applyPrefixSuffixRules(withPairs);
  let out = withRules;
  try {
    out = halfSpace(withRules);
  } catch {
    out = withRules;
  }
  return undoVetoedJoins(out);
}

/**
 * Split a string back into the fragments a join would have fused, so a
 * vetoed join can be undone. "بیشتر‌از" -> "بیشتر از".
 */
function undoVetoedJoins(text) {
  if (!text || !text.includes(ZWNJ)) return text;
  const veto = loadVeto();
  const spaceFreq = loadSpaceFreq();
  const zwnjFreq = loadZwnjFreq();
  if (!veto.size && Object.keys(spaceFreq).length === 0) return text;
  return text.replace(
    /([\u0600-\u06FF\u200C]+)\u200C([\u0600-\u06FF\u200C]+)/gu,
    (full, left, right) => {
      const key = left + SEP + right;
      if (veto.has(key)) return left + " " + right;
      const sfreq = spaceFreq[key] || 0;
      const zfreq = zwnjFreq[key] || 0;
      if (sfreq > 0 && zfreq / (sfreq + zfreq) < 0.1) return left + " " + right;
      return full;
    }
  );
}
module.exports = {
  ZWNJ,
  applyZwnjCompounds,
  applyPrefixSuffixRules,
  repairHalfSpaces,
  loadPairs,
};
