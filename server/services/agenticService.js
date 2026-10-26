/**
 * The agentic retrieval loop (roadmap T4): a capped reason–act loop on
 * LangGraph in which the model itself writes the search queries, reads the
 * chunks and decides when the evidence is enough.
 *
 * The loop only COLLECTS the sources — it is an alternative to
 * chatService.findRelevantSources, not to the pipeline. The answer
 * generation, the citations, the groundedness check and the semantic cache
 * stay exactly as they are, so turning the setting off restores the static
 * pipeline bit for bit.
 *
 * Failure semantics (a weak local model must never break the answer):
 *   - the first control call failing  -> null, the caller falls back to the
 *     static retrieval;
 *   - a failure mid-loop              -> the evidence collected so far;
 *   - an unparseable control answer   -> the loop ends (no spinning);
 *   - the step budget exhausted       -> the loop ends at the cap.
 */

const { sendLLMRequest } = require('./llmService');
const { parseJsonObject } = require('./jsonExtract');
const { resolveProvider, splitReasoning, formatHistory } = require('./promptBuilder');
const { expandWithNeighbours, clampInt } = require('./retrievalUtils');
const { createToolContext, listAgentTools } = require('./agentTools');
const webSearch = require('./webSearchService');
const { log } = require('../middleware/security');

// Optional at runtime: without the package the loop answers null and the
// static retrieval serves the question (the app keeps booting).
let langgraph = null;
try {
  langgraph = require('@langchain/langgraph');
} catch {
  langgraph = null;
}

/** The control answers are tiny: an action and a reason, nothing else. */
const CONTROL_MAX_TOKENS = 300;
/** Hard ceiling regardless of the settings (a runaway loop would burn the CPU). */
const ABSOLUTE_MAX_STEPS = 6;
/** How many previews the control prompt repeats (the freshest ones stay). */
const MAX_PROMPT_PREVIEWS = 12;

const CONTROL_PROMPT = `You are the retrieval agent of a local document question-answering system.
Your only job: collect the document chunks that together answer the user's question.

Answer with ONE JSON object and nothing else — a tool name with its arguments, or final:
{"action": "<tool name>", "<argument>": "<value>", "grade": "relevant" | "irrelevant", "reason": "<at most 15 words>"}
{"action": "final", "grade": "relevant" | "irrelevant", "reason": "<at most 15 words>"}

Rules:
- "grade" describes the previews you see right now: "irrelevant" when none of them helps answer the question.
- Write each search query in the same language as the question and make it standalone (resolve pronouns using the conversation).
- Never repeat a query that already ran; reformulate it instead.
- Only chunks opened with read_chunk count as evidence for the answer. Read every chunk you intend to cite.
- Choose final as soon as the evidence you have read is enough to answer. Do not over-search.`;

/**
 * The tool menu of the control prompt, built from the registry snapshot:
 * a tool registered later (outline, MCP servers, …) shows up here without
 * the loop knowing anything about it.
 */
function buildToolMenu(tools) {
  return Array.from(tools.values()).map((tool) => {
    const args = tool.args && typeof tool.args === 'object'
      ? Object.entries(tool.args).map(([name, hint]) => `"${name}": ${JSON.stringify(hint)}`).join(', ')
      : '';
    return `- ${tool.name}: ${tool.description}${args ? ` Arguments: { ${args} }` : ''}`;
  }).join('\n');
}

/** The state block the control model sees: what it asked, found and read. */
function buildControlPrompt(state, ctx) {
  const previews = Array.from(ctx.seenPreviews.values()).slice(-MAX_PROMPT_PREVIEWS);
  const previewText = previews.length === 0
    ? '(nothing found yet)'
    : previews
      .map((p) => `[${p.id} — ${p.documentName}, chunk ${p.chunkIndex}] ${p.preview}`)
      .join('\n');
  const evidenceText = state.evidenceIds.length === 0
    ? '(none yet)'
    : state.evidenceIds.join(', ');
  const queriesText = state.queriesRun.length === 0
    ? '(none yet)'
    : state.queriesRun.map((q) => `"${q}"`).join(', ');

  return `${CONTROL_PROMPT}

Available tools:
${buildToolMenu(ctx.tools || new Map())}

Conversation so far (context only, not a factual source):
${formatHistory(state.history) || '(no conversation)'}

Question: ${state.question}

Tool calls left: ${state.stepsLeft}
Queries already run: ${queriesText}
${state.queriesRun.length === 0 ? suggestedQueriesText(state.suggested) : ''}Last tool result: ${state.lastNote || 'ok'}

Search previews so far:
${previewText}

Evidence read so far (chunks admitted for the answer): ${evidenceText}

Your JSON:`;
}

/**
 * The sub-questions a preprocessing pass (query decomposition) already
 * produced for this question, shown on the FIRST control turn only — the
 * loop should not pay for them again, but a weak model benefits from the
 * starting points.
 */
function suggestedQueriesText(suggestedQueries) {
  const list = (Array.isArray(suggestedQueries) ? suggestedQueries : [])
    .filter((q) => typeof q === 'string' && q.trim());
  if (list.length === 0) return '';
  return `\nPrecomputed sub-questions (starting points, adapt freely):\n${list.map((q) => `- ${q}`).join('\n')}\n`;
}

/**
 * One run of the loop.
 *
 * @param {object} params
 * @param {string} params.question the user question
 * @param {string[]} params.documentIds scope documents
 * @param {Array<{type:string,content:string}>} [params.history] conversation
 * @param {object} [params.settings] the live settings
 * @param {(step: object) => void} [params.onStep] live progress emitter
 * @param {number} [params.maxSteps] override of settings.agenticMaxSteps
 * @param {string[]} [params.suggestedQueries] sub-questions from a preprocessing
 *        pass (the router's decomposer), shown once on the first control turn
 * @returns {Promise<{sources: Array, steps: Array, controlCalls: number,
 *                    stoppedBy: string}|null>} null = use the static retrieval
 */
async function runAgenticRetrieval(params) {
  const {
    question, documentIds, history = [], settings = {},
    onStep, maxSteps, suggestedQueries = null,
  } = params;

  if (!langgraph) {
    log.warn('Agentic loop requested but @langchain/langgraph is not installed');
    return null;
  }

  const budget = clampInt(maxSteps ?? settings.agenticMaxSteps ?? 3, 1, ABSOLUTE_MAX_STEPS);
  const steps = [];
  let controlCalls = 0;

  const emit = (step) => {
    const entry = { ...step, index: steps.length + 1 };
    steps.push(entry);
    if (typeof onStep === 'function') {
      try { onStep(entry); } catch { /* a listener must not break the loop */ }
    }
  };

  /**
   * The last resort of the loop (the corrective stage of CRAG): the documents
   * came up empty — nothing found, nothing admitted — and a live web search
   * rescues the answer when the setting allows it. The hits join as sources
   * with sourceType 'web', exactly like the chat's own web search. A failing
   * search is not fatal: the empty result stands and the static retrieval
   * takes over in the caller.
   */
  const webFallbackSources = async () => {
    if (!settings.agenticWebFallback || !webSearch.isAvailable()) return [];
    let hits = [];
    try {
      hits = await webSearch.searchWeb(question);
    } catch (e) {
      log.warn({ err: e.message }, 'Agentic web fallback failed, the answer stays without sources');
    }
    emit(hits.length > 0
      ? { kind: 'web', query: question, found: hits.length }
      : { kind: 'web', query: question, found: 0, failed: true });
    return webSearch.hitsToSources(hits);
  };

  const ctx = await createToolContext({ documentIds, settings });
  if (ctx.chunks.length === 0) {
    // No documents in scope at all: the web fallback is the only chance of
    // evidence (a session without documents is a legitimate state).
    const webSources = await webFallbackSources();
    return {
      sources: webSources,
      steps,
      controlCalls: 0,
      stoppedBy: webSources.length > 0 ? 'web-fallback' : 'empty',
    };
  }
  // The tools of this run: a snapshot, so the registry may change later.
  // The control prompt builds its menu from this snapshot.
  const tools = new Map(listAgentTools().map((t) => [t.name, t]));
  ctx.tools = tools;

  const { Annotation, StateGraph, START, END } = langgraph;
  const AgentState = Annotation.Root({
    question: Annotation({ default: () => '' }),
    history: Annotation({ default: () => [] }),
    stepsLeft: Annotation({ default: () => 0 }),
    queriesRun: Annotation({ default: () => [] }),
    evidenceIds: Annotation({ default: () => [] }),
    action: Annotation({ default: () => '' }),
    args: Annotation({ default: () => ({}) }),
    /** Feedback of the last tool call, shown to the model on the next turn. */
    lastNote: Annotation({ default: () => '' }),
    /** Precomputed sub-questions (first turn only). */
    suggested: Annotation({ default: () => [] }),
    /** The grade of the previews from the last control answer (CRAG-lite). */
    grade: Annotation({ default: () => '' }),
    /** The one forced query rewrite after an "irrelevant" grade was spent. */
    corrected: Annotation({ default: () => false }),
    stoppedBy: Annotation({ default: () => '' }),
  });

  /** Ask the model for the next action. Any failure becomes action "error". */
  const reasonNode = async (state) => {
    const { provider, model } = resolveProvider(settings);
    try {
      const raw = await sendLLMRequest(provider, model, buildControlPrompt(state, ctx), {
        temperature: 0,
        maxTokens: CONTROL_MAX_TOKENS,
      });
      controlCalls += 1;
      const { answer } = splitReasoning(raw);
      const parsed = parseJsonObject(answer);
      if (!parsed || typeof parsed.action !== 'string') {
        // Unusable output: stop instead of guessing what the model meant.
        return { action: 'final', args: {}, grade: '', stoppedBy: 'unparseable' };
      }
      const grade = parsed.grade === 'irrelevant' || parsed.grade === 'relevant' ? parsed.grade : '';
      return { action: parsed.action.trim().toLowerCase(), args: parsed, grade };
    } catch (e) {
      return { action: 'error', args: {}, grade: '', stoppedBy: e.message };
    }
  };

  /**
   * The CRAG correction (roadmap 4.6-adjacent): the model graded the previews
   * "irrelevant" but tried to finalize. Finalizing over irrelevant previews
   * would answer from nothing, so ONCE the loop forces a reformulated search
   * instead. No extra model call is spent here — the note reaches the model
   * on the next control turn.
   */
  const correctNode = async () => {
    emit({ kind: 'correct', reason: 'previews-irrelevant' });
    return {
      corrected: true,
      action: '',
      lastNote: 'You graded the current previews as irrelevant. Do not finalize: reformulate the query and search again.',
    };
  };

  /** Run the chosen tool and fold the result into the run context. */
  const actNode = async (state) => {
    const tool = tools.get(state.action);
    let result;
    if (!tool) {
      result = { ok: false, error: `unknown tool "${state.action}" — available: ${Array.from(tools.keys()).join(', ')}` };
    } else {
      try {
        result = await tool.execute(state.args, ctx);
      } catch (e) {
        result = { ok: false, error: e.message };
      }
    }

    const patch = {
      stepsLeft: state.stepsLeft - 1,
      queriesRun: state.queriesRun,
      evidenceIds: state.evidenceIds,
      lastNote: '',
    };

    if (state.action === 'search') {
      const query = String(state.args.query || '').trim();
      patch.queriesRun = [...state.queriesRun, query];
      if (result.ok) {
        for (const preview of result.hits) {
          if (!ctx.seenPreviews.has(preview.id)) ctx.seenPreviews.set(preview.id, preview);
        }
        emit({ kind: 'search', query, found: result.hits.length });
      } else {
        patch.lastNote = `search failed: ${result.error}`;
        emit({ kind: 'error', message: result.error });
      }
    } else if (state.action === 'read_chunk') {
      if (result.ok) {
        if (!patch.evidenceIds.includes(result.chunk.id)) {
          patch.evidenceIds = [...state.evidenceIds, result.chunk.id];
        }
        emit({
          kind: 'read',
          chunkId: result.chunk.id,
          documentName: result.chunk.documentName,
          chunkIndex: result.chunk.chunkIndex,
        });
      } else {
        patch.lastNote = `read_chunk failed: ${result.error}`;
        emit({ kind: 'error', message: result.error });
      }
    } else if (!result.ok) {
      patch.lastNote = result.error;
      emit({ kind: 'error', message: result.error });
    } else {
      // A registered custom tool (registerAgentTool): its observation goes
      // back to the model and into the step log.
      patch.lastNote = result.observation || 'ok';
      emit({ kind: 'tool', tool: state.action, observation: patch.lastNote });
    }
    return patch;
  };

  const graph = new StateGraph(AgentState)
    .addNode('reason', reasonNode)
    .addNode('act', actNode)
    .addNode('correct', correctNode)
    .addEdge(START, 'reason')
    .addConditionalEdges('reason', (state) => {
      if (state.action === 'final') {
        // Corrective RAG: a final over previews graded irrelevant is refused
        // once — the loop comes back for a reformulated search instead.
        if (state.grade === 'irrelevant' && !state.corrected && state.stepsLeft > 0) return 'correct';
        return 'end';
      }
      if (state.action === 'error') return 'end';
      if (state.stepsLeft <= 0) return 'end';
      return 'act';
    }, { act: 'act', correct: 'correct', end: END })
    .addEdge('correct', 'reason')
    // The budget is spent after the act node: no extra control call is made
    // just to be told the loop is over.
    .addConditionalEdges('act', (state) => (state.stepsLeft <= 0 ? 'end' : 'reason'), { reason: 'reason', end: END })
    .compile();

  let final;
  try {
    final = await graph.invoke(
      {
        question: String(question || ''), history, stepsLeft: budget,
        queriesRun: [], evidenceIds: [], action: '', args: {}, lastNote: '',
        suggested: Array.isArray(suggestedQueries) ? suggestedQueries : [],
        grade: '', corrected: false,
        stoppedBy: '',
      },
      { recursionLimit: budget * 2 + 12 },
    );
  } catch (e) {
    // The graph itself failed (not an LLM error — those are caught above).
    log.warn({ err: e.message }, 'Agentic loop crashed, using whatever was collected');
    final = null;
  }

  // The very first control call failed: nothing was collected at all, the
  // caller is better off with the static retrieval.
  if (controlCalls === 0) return null;

  let evidenceIds = final ? final.evidenceIds : [];
  // Evidence admission fallback: the model went final (or hit the cap) after
  // searching without reading. The previews it saw ARE its choice — the best
  // hits of the last search are admitted instead of answering with nothing.
  if (evidenceIds.length === 0 && ctx.lastHitIds.length > 0) {
    evidenceIds = ctx.lastHitIds;
    emit({ kind: 'admit', reason: 'final-after-search' });
  }

  const sources = evidenceIds
    .map((id) => {
      const chunk = ctx.byId.get(id);
      if (!chunk) return null;
      const preview = ctx.seenPreviews.get(id);
      return {
        ...chunk,
        relevance: preview ? preview.score : 0,
      };
    })
    .filter(Boolean);

  // The context expansion applies to the agent's evidence the same way it
  // applies to the static retrieval (the setting means one thing everywhere).
  let finalSources = sources;
  if (settings.contextExpansion && sources.length > 0) {
    finalSources = expandWithNeighbours(sources, ctx.chunks, settings.contextExpansionWindow ?? 1);
  }

  const stoppedBy = final
    ? (final.stoppedBy || (final.action === 'final' ? 'model' : (final.stepsLeft <= 0 ? 'cap' : 'model')))
    : 'crashed';
  if (stoppedBy !== 'model') {
    emit({ kind: 'stop', reason: stoppedBy });
  }

  // The corrective stage of CRAG: the loop ended without a single source —
  // the documents failed, the live web gets one chance.
  if (finalSources.length === 0) {
    const webSources = await webFallbackSources();
    if (webSources.length > 0) {
      log.info({ results: webSources.length }, 'Agentic loop rescued from the web');
      return { sources: webSources, steps, controlCalls, stoppedBy: 'web-fallback' };
    }
  }

  log.info({
    steps: steps.length, controlCalls, evidence: finalSources.length, stoppedBy,
  }, 'Agentic retrieval loop finished');

  return { sources: finalSources, steps, controlCalls, stoppedBy };
}

module.exports = { runAgenticRetrieval, CONTROL_PROMPT, buildToolMenu, ABSOLUTE_MAX_STEPS };
