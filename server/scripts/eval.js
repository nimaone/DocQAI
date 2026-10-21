#!/usr/bin/env node
/**
 * Evaluation harness for the retrieval.
 *
 * Runs the golden question set against the real corpus and reports the
 * retrieval metrics, so every idea in ROADMAP.md can be judged by numbers
 * instead of by feeling.
 *
 * Usage:
 *   node scripts/eval.js                      # the golden set, top-k 5
 *   node scripts/eval.js --topk 3
 *   node scripts/eval.js --threshold 0        # ignore the similarity threshold
 *   node scripts/eval.js --out report.json    # write the full report
 *   node scripts/eval.js --no-dense           # BM25 only (no embedding model)
 *   node scripts/eval.js --full               # also generate the answers
 *
 * The embedding model (bge-m3) is loaded in-process, like the server does.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

// The settings live in the database; the golden set does not depend on them.
process.env.NODE_ENV = process.env.NODE_ENV || 'production';

const { initDb } = require('../db/sqlite');
const chatService = require('../services/chatService');
const { getSettings: readSettings } = require('../routes/settingsRoutes');

const GOLDEN_FILE = path.join(__dirname, '..', 'test', 'golden', 'questions.json');

// --- arguments -------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};

const topK = parseInt(option('--topk', '5'), 10);
const thresholdArg = option('--threshold', null);
const outFile = option('--out', null);
const useDense = !flag('--no-dense');
const full = flag('--full');
const only = option('--only', null); // filter by language: fa | en
const questionsFile = option('--questions', GOLDEN_FILE);

// --- metrics ---------------------------------------------------------------
/**
 * @param {Array<string>} retrieved the retrieved chunk ids, best first
 * @param {Array<string>} expected the chunk ids that hold the answer
 */
function score(retrieved, expected) {
  if (!expected || expected.length === 0) return null; // negative question
  const ranks = expected
    .map(id => retrieved.indexOf(id))
    .filter(r => r !== -1);
  const first = ranks.length ? Math.min(...ranks) : Infinity;
  // nDCG@5 over the expected chunks (a binary gain)
  let dcg = 0;
  for (const id of expected) {
    const rank = retrieved.indexOf(id);
    if (rank !== -1 && rank < 5) dcg += 1 / Math.log2(rank + 2);
  }
  const idcg = expected.length;
  return {
    hit: ranks.length > 0,
    firstRank: ranks.length ? first + 1 : null,
    reciprocalRank: ranks.length ? 1 / (first + 1) : 0,
    ndcg5: expected.length ? dcg / idcg : 0,
    found: ranks.length,
    total: expected.length,
  };
}

function average(values) {
  const list = values.filter(v => typeof v === 'number');
  if (!list.length) return null;
  return list.reduce((a, b) => a + b, 0) / list.length;
}

function groupBy(rows, key) {
  const out = new Map();
  for (const row of rows) {
    const k = row[key];
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(row);
  }
  return out;
}

// --- run -------------------------------------------------------------------
async function main() {
  await initDb();

  const golden = JSON.parse(fs.readFileSync(questionsFile, 'utf8'));
  let questions = golden.questions;
  if (only) questions = questions.filter(q => q.language === only);

  const settings = readSettings() || {};
  const threshold = thresholdArg !== null
    ? Math.min(1, Math.max(0, parseFloat(thresholdArg)))
    : (settings.similarityThreshold ?? 0);

  console.log(`\nEval: ${questions.length} questions | top-k ${topK} | threshold ${threshold} | dense ${useDense ? 'on' : 'off'}`);
  if (!useDense) {
    // Without the embedding model the dense signal is simply missing.
    const { EmbeddingService } = require('../services/embeddingService');
    EmbeddingService.embedTexts = async () => { throw new Error('dense disabled'); };
  }
  console.log('');

  const rows = [];
  const started = Date.now();

  for (const q of questions) {
    const t0 = Date.now();
    let retrieved = [];
    let error = null;
    try {
      const sources = await chatService.findRelevantSources(q.question, q.documentIds, {
        topK,
        threshold,
      });
      retrieved = sources.map(s => s.id);
    } catch (e) {
      error = e.message;
    }
    const ms = Date.now() - t0;
    const s = score(retrieved, q.expectedSources);
    rows.push({
      id: q.id,
      language: q.language,
      category: q.category,
      question: q.question,
      expected: q.expectedSources,
      retrieved,
      ms,
      error,
      ...(s || {}),
    });
    const flagHit = q.category === 'negative' ? '  —  ' : (s && s.hit ? ' hit ' : ' MISS');
    console.log(`${flagHit} ${q.id}  ${String(ms).padStart(5)}ms  ${q.category.padEnd(12)} ${q.question.slice(0, 62)}`);
  }

  const elapsed = Date.now() - started;

  // --- aggregation --------------------------------------------------------
  const scored = rows.filter(r => r.category !== 'negative');
  const negatives = rows.filter(r => r.category === 'negative');

  const aggregate = (subset) => {
    if (!subset.length) return null;
    const recall3 = average(subset.map(r => (r.hit && r.firstRank <= 3) ? 1 : 0));
    const recall5 = average(subset.map(r => (r.hit && r.firstRank <= 5) ? 1 : 0));
    return {
      count: subset.length,
      recallAt3: recall3 === null ? null : Math.round(recall3 * 1000) / 10,
      recallAt5: recall5 === null ? null : Math.round(recall5 * 1000) / 10,
      mrr: Math.round(average(subset.map(r => r.reciprocalRank)) * 1000) / 1000,
      ndcgAt5: Math.round(average(subset.map(r => r.ndcg5)) * 1000) / 1000,
      avgMs: Math.round(average(subset.map(r => r.ms))),
    };
  };

  const report = {
    generatedAt: new Date().toISOString(),
    questionsFile: path.relative(process.cwd(), questionsFile),
    config: { topK, threshold, dense: useDense, full },
    settings: {
      maxRetrievalResults: settings.maxRetrievalResults,
      similarityThreshold: settings.similarityThreshold,
      queryDecomposition: !!settings.queryDecomposition,
      answerVerification: !!settings.answerVerification,
      semanticCacheEnabled: !!settings.semanticCacheEnabled,
    },
    durationMs: elapsed,
    overall: aggregate(scored),
    byLanguage: {},
    byCategory: {},
    negatives: { count: negatives.length, note: 'only measurable with --full' },
    rows,
  };

  for (const [lang, subset] of groupBy(scored, 'language')) report.byLanguage[lang] = aggregate(subset);
  for (const [cat, subset] of groupBy(scored, 'category')) report.byCategory[cat] = aggregate(subset);

  // --- report -------------------------------------------------------------
  console.log('\n' + '='.repeat(72));
  console.log('OVERALL (factual questions)');
  console.log('='.repeat(72));
  printAggregate('all', report.overall);
  for (const [lang, agg] of Object.entries(report.byLanguage)) printAggregate(lang, agg);
  for (const [cat, agg] of Object.entries(report.byCategory)) printAggregate(cat, agg);
  console.log(`\nnegative questions: ${report.negatives.count} (not scorable in retrieval-only mode)`);
  console.log(`total duration: ${(elapsed / 1000).toFixed(1)}s`);

  if (outFile) {
    fs.writeFileSync(path.resolve(outFile), JSON.stringify(report, null, 2), 'utf8');
    console.log(`report written: ${outFile}`);
  }

  if (full) {
    console.log('\n(!) --full (answer generation) is not implemented in this script yet.');
  }
}

function printAggregate(label, agg) {
  if (!agg) return;
  console.log(
    `${label.padEnd(14)} n=${String(agg.count).padStart(3)}  ` +
    `recall@3 ${String(agg.recallAt3).padStart(5)}%  ` +
    `recall@5 ${String(agg.recallAt5).padStart(5)}%  ` +
    `MRR ${String(agg.mrr).padStart(6)}  ` +
    `nDCG@5 ${String(agg.ndcgAt5).padStart(6)}  ` +
    `avg ${String(agg.avgMs).padStart(5)}ms`
  );
}

main().catch((error) => {
  console.error('Eval failed:', error);
  process.exit(1);
});
