const fs = require('fs');
const path = require('path');

/**
 * Extra Persian vocabulary used by the RTL-reversal repair heuristics.
 * The word list lives in `faLexicon.txt` (one whitespace-separated blob per
 * line) so it stays readable and diff-friendly. The service strips diacritics,
 * joiners and edge punctuation before looking a token up, so the plain form
 * of each word is enough here.
 */
const raw = fs.readFileSync(path.join(__dirname, 'faLexicon.txt'), 'utf8');
const words = raw.split(/\s+/).filter(Boolean);

module.exports = words;
