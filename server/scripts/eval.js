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
const { getSettings: readSettings, initSettings } = require('../routes/settingsRoutes');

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
// 'on' | 'off' — overrides the context expansion for this run
const expansionArg = option('--context-expansion', null);
// 'on' | 'off' — overrides the query decomposition for this run
const decompositionArg = option('--decomposition', null);
// 'on' | 'off' — overrides the cross-encoder reranker for this run
const rerankArg = option('--rerank', null);
// 'on' | 'off' — overrides the agentic retrieval loop (T4) for this run
const agenticArg = option('--agentic', null);
// 'adaptive' | 'always' — how the agentic router routes questions
const agenticRoutingArg = option('--agentic-routing', null);
// 'on' | 'off' — overrides the light Persian stemming in BM25 for this run
const stemmingArg = option('--stemming', null);
// 'off' — force the JS dense scan instead of the sqlite-vec index (A/B)
const vecArg = option('--vec', null);
// filter by category: single-hop | multi-hop | comparative | negative
const category = option('--category', null);
// The generation is stochastic by default: a fixed temperature makes the
// comparison of two runs meaningful.
const temperatureArg = option('--temperature', null);
// The reasoning block is not needed for the measurement: it only costs time.
const think = args.includes('--think');
// The remote model is not deterministic, so a single run says little.
// With --repeat 3 the spread of the answer rate shows the noise of the model.
const repeat = Math.max(1, parseInt(option('--repeat', '1'), 10) || 1);
// How many questions are asked at the same time. The free models of the
// providers are slow: a few questions in parallel cut the waiting time.
const concurrency = Math.max(1, parseInt(option('--concurrency', '1'), 10) || 1);
// How many errors of the provider in a row stop the run. A provider that is
// out of quota does not come back in the middle of a run: the rest of the
// questions would only be errors too.
const maxConsecutiveErrors = Math.max(1, parseInt(option('--max-errors', '3'), 10) || 3);

/** The error of the provider is not about the question: the run has to stop. */
function isProviderFailure(message) {
  const m = String(message || '').toLowerCase();
  return /rate limit|429|quota|credits|401|403|forbidden|unauthorized|api key|network|econn|etimedout|timeout|abort|socket|502|503|504/.test(m);
}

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

// --- answer checking ------------------------------------------------------
/**
 * Normalize an answer so the term matching is not defeated by the writing
 * style: no spaces, no ZWNJ, no punctuation, and the Arabic letter variants
 * are folded to their Persian form.
 */
function normalizeForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .replace(/[‌‍‎‏]/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * The answer passes when it contains at least one term of every group.
 * @returns {{ok:boolean, matched:number, groups:number, missing:string[]}}
 */
function checkAnswerTerms(answer, groups) {
  if (!Array.isArray(groups) || groups.length === 0) return null;
  const haystack = normalizeForMatch(answer);
  const missing = [];
  let matched = 0;
  for (const group of groups) {
    const hit = group.some(term => haystack.includes(normalizeForMatch(term)));
    if (hit) matched += 1;
    else missing.push(group[0]);
  }
  return { ok: matched === groups.length, matched, groups: groups.length, missing };
}

// --- run -------------------------------------------------------------------
async function main() {
  await initDb();
  // The settings live in the database: without this the service would use the
  // defaults (and a model that does not exist).
  await initSettings();

  const golden = JSON.parse(fs.readFileSync(questionsFile, 'utf8'));
  let questions = golden.questions;
  if (only) questions = questions.filter(q => q.language === only);
  if (category) questions = questions.filter(q => q.category === category);

  const settings = readSettings() || {};
  const threshold = thresholdArg !== null
    ? Math.min(1, Math.max(0, parseFloat(thresholdArg)))
    : (settings.similarityThreshold ?? 0);

  // The context expansion can be forced for one run, so the same script
  // measures the "before" and the "after" of the idea.
  if (expansionArg !== null) {
    settings.contextExpansion = expansionArg === 'on' || expansionArg === 'true';
  }
  const windowArg = option('--window', null);
  if (windowArg !== null) {
    settings.contextExpansionWindow = parseInt(windowArg, 10);
  }
  if (decompositionArg !== null) {
    settings.queryDecomposition = decompositionArg === 'on' || decompositionArg === 'true';
  }
  if (rerankArg !== null) {
    settings.rerankEnabled = rerankArg === 'on' || rerankArg === 'true';
  }
  if (agenticArg !== null) {
    settings.agenticRag = agenticArg === 'on' || agenticArg === 'true';
  }
  if (agenticRoutingArg !== null) {
    settings.agenticRouting = agenticRoutingArg === 'always' ? 'always' : 'adaptive';
  }
  if (stemmingArg !== null) {
    settings.bm25Stemming = stemmingArg === 'on' || stemmingArg === 'true';
  }
  if (temperatureArg !== null) {
    settings.temperature = parseFloat(temperatureArg);
  }

  // The vector index is filled before the measurement: the first --vec run of
  // a corpus would otherwise pay (and measure) the one-time backfill.
  const vecIndex = require('../db/vecIndex');
  await vecIndex.ensureReady();
  if (vecIndex.isAvailable() && vecArg !== 'off') {
    await vecIndex.backfill();
  }
  const vecMode = vecArg === 'off' ? 'off' : (vecIndex.isAvailable() ? 'on' : 'n/a');

  console.log(`\nEval: ${questions.length} questions | top-k ${topK} | threshold ${threshold} | dense ${useDense ? 'on' : 'off'} | expansion ${settings.contextExpansion ? 'on' : 'off'} | decomposition ${settings.queryDecomposition ? 'on' : 'off'} | rerank ${settings.rerankEnabled ? 'on' : 'off'} | agentic ${settings.agenticRag ? `on (${settings.agenticMaxSteps} steps, routing ${settings.agenticRouting || 'adaptive'})` : 'off'} | stemming ${settings.bm25Stemming ? 'on' : 'off'} | vec ${vecMode} | temperature ${settings.temperature}`);
  if (!useDense) {
    // Without the embedding model the dense signal is simply missing.
    // (The module exports a singleton instance, not a class holder.)
    const EmbeddingService = require('../services/embeddingService');
    EmbeddingService.embedTexts = async () => { throw new Error('dense disabled'); };
  }
  console.log('');

  const allRows = [];
  const started = Date.now();
  let consecutiveErrors = 0;
  let stopped = null;

  const askOne = async (q, run) => {
    const t0 = Date.now();
    let retrieved = [];
    let error = null;
    let answer = null;
    let answerCheck = null;
    try {
      // With the agentic loop on, the loop IS the retrieval (and its empty
      // result falls back to the static ranking, exactly like chatService).
      let sources = null;
      if (settings.agenticRag) {
        const agent = await require('../services/agenticService').runAgenticRetrieval({
          question: q.question,
          documentIds: q.documentIds,
          history: [],
          settings,
        });
        sources = agent && agent.sources.length > 0 ? agent.sources : null;
      }
      if (!sources) {
        sources = await chatService.findRelevantSources(q.question, q.documentIds, {
          topK,
          threshold,
          vec: vecArg === 'off' ? false : undefined,
        });
      }
      retrieved = sources.map(s => s.id);

      if (full && q.category !== 'negative') {
        const response = await chatService.generateResponse(q.question, q.documentIds, true, [], { think });
        answer = response.answer;
        answerCheck = checkAnswerTerms(answer, q.answerTerms);
        if (response.fallback) {
          // A degraded answer quotes the excerpts: the terms would be found in
          // them, so a fallback must never count as a correct answer.
          answerCheck = { ok: false, matched: 0, groups: answerCheck ? answerCheck.groups : 0, missing: ['degraded'], degraded: true };
          // The provider failed (no quota, no network): that is not a
          // measurement of the retrieval, it is a broken run.
          if (response.providerError) error = response.providerError;
        }
      }
    } catch (e) {
      error = e.message;
    }
    const ms = Date.now() - t0;
    const s = score(retrieved, q.expectedSources);
    const row = {
      run,
      id: q.id,
      language: q.language,
      category: q.category,
      question: q.question,
      expected: q.expectedSources,
      retrieved,
      ms,
      error,
      ...(s || {}),
      ...(answerCheck ? { answerCheck, answer: (answer || '').slice(0, 400) } : {}),
    };
    const flagHit = q.category === 'negative' ? '  —  ' : (s && s.hit ? ' hit ' : ' MISS');
    const flagAnswer = answerCheck
      ? (answerCheck.degraded ? ' [DEGRADED]' : (answerCheck.ok ? ' [ans ok]' : ` [ans ${answerCheck.matched}/${answerCheck.groups}]`))
      : '';
    const flagError = error ? ` [ERR: ${String(error).slice(0, 70)}]` : '';
    console.log(`${flagHit} ${q.id}  ${String(ms).padStart(5)}ms  ${q.category.padEnd(12)}${flagAnswer}${flagError}  ${q.question.slice(0, 56)}`);
    return row;
  };

  for (let run = 0; run < repeat && !stopped; run++) {
    if (repeat > 1) console.log(`\n--- run ${run + 1}/${repeat} ---`);
    if (concurrency > 1) {
      // The questions go in small groups: one slow provider must not hold the
      // whole run back.
      const queue = questions.slice();
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (queue.length && !stopped) {
          const q = queue.shift();
          const row = await askOne(q, run);
          allRows.push(row);
          if (row.error) {
            consecutiveErrors += 1;
            if (consecutiveErrors >= maxConsecutiveErrors && isProviderFailure(row.error)) {
              stopped = `stopped after ${consecutiveErrors} errors in a row: ${String(row.error).slice(0, 160)}`;
              console.log(`\n!! ${stopped}`);
            }
          } else {
            consecutiveErrors = 0;
          }
        }
      });
      await Promise.all(workers);
    } else {
      for (const q of questions) {
        const row = await askOne(q, run);
        allRows.push(row);
        if (row.error) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= maxConsecutiveErrors && isProviderFailure(row.error)) {
            stopped = `stopped after ${consecutiveErrors} errors in a row: ${String(row.error).slice(0, 160)}`;
            console.log(`\n!! ${stopped}`);
            break;
          }
        } else {
          consecutiveErrors = 0;
        }
      }
    }
  }

  const elapsed = Date.now() - started;

  // --- aggregation --------------------------------------------------------
  const rows = allRows;
  const scored = rows.filter(r => r.category !== 'negative');
  const negatives = rows.filter(r => r.category === 'negative');

  const aggregate = (subset) => {
    if (!subset.length) return null;
    const recall3 = average(subset.map(r => (r.hit && r.firstRank <= 3) ? 1 : 0));
    const recall5 = average(subset.map(r => (r.hit && r.firstRank <= 5) ? 1 : 0));
    const answers = subset.filter(r => r.answerCheck);
    const answerRate = answers.length
      ? Math.round(average(answers.map(r => (r.answerCheck.ok ? 1 : 0))) * 1000) / 10
      : null;
    const degraded = subset.filter(r => r.answerCheck && r.answerCheck.degraded).length;
    return {
      count: subset.length,
      recallAt3: recall3 === null ? null : Math.round(recall3 * 1000) / 10,
      recallAt5: recall5 === null ? null : Math.round(recall5 * 1000) / 10,
      mrr: Math.round(average(subset.map(r => r.reciprocalRank)) * 1000) / 1000,
      ndcgAt5: Math.round(average(subset.map(r => r.ndcg5)) * 1000) / 1000,
      avgMs: Math.round(average(subset.map(r => r.ms))),
      answerRate,
      answered: answers.length,
      degraded,
      errors: subset.filter(r => r.error).length,
    };
  };

  const report = {
    generatedAt: new Date().toISOString(),
    questionsFile: path.relative(process.cwd(), questionsFile),
    config: { topK, threshold, dense: useDense, full, contextExpansion: !!settings.contextExpansion, queryDecomposition: !!settings.queryDecomposition, rerank: !!settings.rerankEnabled, agentic: !!settings.agenticRag, agenticMaxSteps: settings.agenticMaxSteps, agenticRouting: settings.agenticRouting || 'adaptive', stemming: !!settings.bm25Stemming, vec: vecArg !== 'off', concurrency, repeat },
    settings: {
      modelName: settings.modelName,
      llmProvider: settings.llmProvider,
      maxRetrievalResults: settings.maxRetrievalResults,
      similarityThreshold: settings.similarityThreshold,
      queryDecomposition: !!settings.queryDecomposition,
      answerVerification: !!settings.answerVerification,
      semanticCacheEnabled: !!settings.semanticCacheEnabled,
    },
    durationMs: elapsed,
    stopped,
    overall: aggregate(scored),
    byLanguage: {},
    byCategory: {},
    negatives: { count: negatives.length, note: 'only measurable with --full' },
    rows,
  };

  for (const [lang, subset] of groupBy(scored, 'language')) report.byLanguage[lang] = aggregate(subset);
  for (const [cat, subset] of groupBy(scored, 'category')) report.byCategory[cat] = aggregate(subset);

  // The spread over the runs: without it a difference of a few percent is
  // nothing but the noise of the model.
  if (repeat > 1) {
    report.runs = [];
    for (let run = 0; run < repeat; run++) {
      const subset = scored.filter(r => r.run === run);
      report.runs.push({ run, ...aggregate(subset) });
    }
    const rates = report.runs.map(r => r.answerRate).filter(v => v !== null);
    if (rates.length) {
      report.answerRateSpread = {
        min: Math.min(...rates),
        max: Math.max(...rates),
        delta: Math.round((Math.max(...rates) - Math.min(...rates)) * 10) / 10,
      };
    }
  }

  // --- report -------------------------------------------------------------
  console.log('\n' + '='.repeat(72));
  console.log('OVERALL (factual questions)');
  console.log('='.repeat(72));
  printAggregate('all', report.overall);
  for (const [lang, agg] of Object.entries(report.byLanguage)) printAggregate(lang, agg);
  for (const [cat, agg] of Object.entries(report.byCategory)) printAggregate(cat, agg);
  console.log(`\nnegative questions: ${report.negatives.count} (not scorable in retrieval-only mode)`);
  if (report.runs && report.answerRateSpread) {
    console.log(`\nanswer rate per run: ${report.runs.map(r => `${r.answerRate}%`).join('  ')}` +
      `   (spread ${report.answerRateSpread.delta} points)`);
  }
  console.log(`total duration: ${(elapsed / 1000).toFixed(1)}s`);
  if (stopped) console.log(`\n!! the run was stopped early: ${stopped}`);

  if (outFile) {
    fs.writeFileSync(path.resolve(outFile), JSON.stringify(report, null, 2), 'utf8');
    console.log(`report written: ${outFile}`);
  }
  // A run that was stopped early is not a measurement: the code says so.
  if (stopped) process.exit(2);
}

function printAggregate(label, agg) {
  if (!agg) return;
  const answer = agg.answered ? `  answer ${String(agg.answerRate).padStart(5)}%` : '';
  console.log(
    `${label.padEnd(14)} n=${String(agg.count).padStart(3)}  ` +
    `recall@3 ${String(agg.recallAt3).padStart(5)}%  ` +
    `recall@5 ${String(agg.recallAt5).padStart(5)}%  ` +
    `MRR ${String(agg.mrr).padStart(6)}  ` +
    `nDCG@5 ${String(agg.ndcgAt5).padStart(6)}  ` +
    `avg ${String(agg.avgMs).padStart(5)}ms` +
    answer
  );
}

main().catch((error) => {
  console.error('Eval failed:', error);
  process.exit(1);
});
