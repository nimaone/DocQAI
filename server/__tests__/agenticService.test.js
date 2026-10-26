/**
 * The agentic retrieval loop (roadmap T4): the model writes the search
 * queries and reads the chunks itself in a capped reason–act loop on
 * LangGraph, and its evidence replaces the static retrieval — nothing else
 * in the pipeline moves.
 */

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async (ids) => (
      Array.isArray(ids) && ids.length === 0
        ? []
        : [
          { id: 'c1', documentId: 'd1', documentName: 'جزوه.docx', content: 'تعریف پول و نقش آن در اقتصاد', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
          { id: 'c2', documentId: 'd1', documentName: 'جزوه.docx', content: 'بازار پول و ابزارهای آن', chunkIndex: 1, embedding: [0, 1, 0, 0, 0, 0, 0, 0] },
          { id: 'c3', documentId: 'd1', documentName: 'جزوه.docx', content: 'تورم و سیاست پولی', chunkIndex: 2, embedding: [0, 0, 1, 0, 0, 0, 0, 0] },
        ]
    )),
  },
}));

// The web fallback (the CRAG stage) is mocked at the network boundary; the
// real module stays in place for its pure helpers (hitsToSources).
jest.mock('../services/webSearchService', () => ({
  ...jest.requireActual('../services/webSearchService'),
  isAvailable: jest.fn(() => true),
  searchWeb: jest.fn(async () => []),
}));

const { sendLLMRequest } = require('../services/llmService');
const agenticService = require('../services/agenticService');
const { registerAgentTool } = require('../services/agentTools');
const webSearch = require('../services/webSearchService');
const { DEFAULT_SETTINGS } = require('../services/settingsStore');

/** Queue the control answers of one run (exhausted -> final). */
const reply = (actions) => {
  sendLLMRequest.mockImplementation(async () => ({
    answer: JSON.stringify(actions.length > 0 ? actions.shift() : { action: 'final', reason: 'done' }),
  }));
};

describe('the agentic retrieval loop', () => {
  beforeEach(() => {
    sendLLMRequest.mockReset();
    webSearch.searchWeb.mockClear();
    webSearch.isAvailable.mockReset().mockReturnValue(true);
  });

  test('is off by default, with a step cap of 3', () => {
    expect(DEFAULT_SETTINGS.agenticRag).toBe(false);
    expect(DEFAULT_SETTINGS.agenticMaxSteps).toBe(3);
    expect(DEFAULT_SETTINGS.agenticWebFallback).toBe(false);
  });

  test('the read chunks become the sources, the steps are emitted live', async () => {
    reply([
      { action: 'search', query: 'پول چیست', reason: 'first look' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'defines money' },
      { action: 'final', reason: 'enough' },
    ]);
    const stepKinds = [];
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول چیست؟',
      documentIds: ['d1'],
      settings: { similarityThreshold: 0 },
      onStep: (s) => stepKinds.push(s.kind),
    });

    expect(run.sources.map((s) => s.id)).toEqual(['c1']);
    expect(run.sources[0].content).toContain('تعریف پول');
    expect(run.controlCalls).toBe(3);
    expect(run.stoppedBy).toBe('model');
    expect(stepKinds).toEqual(['search', 'read']);

    // The control calls are deterministic (temperature 0) and carry the
    // question, the previews and the feedback of the previous tool.
    expect(sendLLMRequest.mock.calls[0][3].temperature).toBe(0);
    expect(sendLLMRequest.mock.calls[0][2]).toContain('پول چیست؟');
    expect(sendLLMRequest.mock.calls[1][2]).toContain('[c1 —');
    expect(sendLLMRequest.mock.calls[2][2]).toContain('c1');
  });

  test('the step cap stops the loop and the last hits are admitted', async () => {
    reply([
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'search', query: 'بازار', reason: '2' },
      { action: 'search', query: 'تورم', reason: 'never reached' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'اقتصاد؟',
      documentIds: ['d1'],
      settings: { similarityThreshold: 0 },
      maxSteps: 2,
    });

    expect(run.controlCalls).toBe(2);
    expect(run.stoppedBy).toBe('cap');
    // The model never read anything: the best hits of its last search are
    // admitted so the answer is still grounded.
    expect(run.sources.length).toBeGreaterThan(0);
    const kinds = run.steps.map((s) => s.kind);
    expect(kinds).toContain('admit');
    expect(kinds).toContain('stop');
  });

  test('an unparseable control answer ends the loop instead of spinning', async () => {
    sendLLMRequest.mockImplementation(async () => ({ answer: 'من مطمئن نیستم چه کنم' }));
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: {},
    });
    expect(run.stoppedBy).toBe('unparseable');
    expect(run.sources).toEqual([]);
    expect(run.controlCalls).toBe(1);
  });

  test('a dead provider on the first call returns null (static fallback)', async () => {
    sendLLMRequest.mockImplementation(async () => { throw new Error('429 quota exceeded'); });
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: {},
    });
    expect(run).toBeNull();
  });

  test('a failure mid-loop keeps the evidence collected so far', async () => {
    const actions = [
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'read it' },
    ];
    sendLLMRequest.mockImplementation(async () => {
      if (actions.length === 0) throw new Error('provider died mid-loop');
      return { answer: JSON.stringify(actions.shift()) };
    });
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول چیست؟', documentIds: ['d1'], settings: { similarityThreshold: 0 },
    });
    expect(run.sources.map((s) => s.id)).toEqual(['c1']);
    expect(run.controlCalls).toBe(2);
  });

  test('a bad chunk id is reported back to the model', async () => {
    reply([
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'read_chunk', chunkId: 'nope', reason: 'wrong id' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'good id' },
      { action: 'final', reason: 'done' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: { similarityThreshold: 0 }, maxSteps: 4,
    });
    // The next control prompt carries the failure of the bad read.
    expect(sendLLMRequest.mock.calls[2][2]).toContain('no chunk with id "nope"');
    expect(run.sources.map((s) => s.id)).toEqual(['c1']);
  });

  test('a tool registered later joins the loop without touching it', async () => {
    const restore = registerAgentTool({
      name: 'echo',
      description: 'echoes its argument',
      args: { text: 'the text' },
      execute: async (a) => ({ ok: true, observation: `echo:${a.text}` }),
    });
    reply([
      { action: 'echo', text: 'hello', reason: 'try the custom tool' },
      { action: 'final', reason: 'done' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: {},
    });
    const toolStep = run.steps.find((s) => s.kind === 'tool');
    expect(toolStep).toMatchObject({ tool: 'echo', observation: 'echo:hello' });
    restore();
  });

  test('a final over previews graded irrelevant is refused once and rewritten (CRAG)', async () => {
    reply([
      { action: 'search', query: 'پول', reason: 'first look' },
      // The model saw the previews, grades them irrelevant, but gives up:
      { action: 'final', grade: 'irrelevant', reason: 'nothing helps' },
      // The corrective note reaches the next control turn — the model rewrites:
      { action: 'search', query: 'پول کاغذی', reason: 'reformulated' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'this one helps' },
      { action: 'final', grade: 'relevant', reason: 'enough' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول چیست؟', documentIds: ['d1'], settings: { similarityThreshold: 0 }, maxSteps: 4,
    });

    // The third control call carries the corrective instruction.
    expect(sendLLMRequest.mock.calls[2][2]).toContain('You graded the current previews as irrelevant');
    expect(run.steps.filter((s) => s.kind === 'correct')).toHaveLength(1);
    expect(run.sources.map((s) => s.id)).toEqual(['c1']);
    expect(run.controlCalls).toBe(5);
  });

  test('the correction happens at most once: a second irrelevant final is accepted', async () => {
    reply([
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'final', grade: 'irrelevant', reason: 'nothing' },
      { action: 'final', grade: 'irrelevant', reason: 'still nothing' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: { similarityThreshold: 0 },
    });
    expect(run.steps.filter((s) => s.kind === 'correct')).toHaveLength(1);
    expect(run.stoppedBy).toBe('model');
    expect(run.controlCalls).toBe(3);
  });

  test('a relevant grade finalizes without any correction', async () => {
    reply([
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'final', grade: 'relevant', reason: 'previews suffice' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: { similarityThreshold: 0 },
    });
    expect(run.steps.some((s) => s.kind === 'correct')).toBe(false);
    expect(run.stoppedBy).toBe('model');
  });

  test('an empty loop is rescued from the web when the fallback is on (CRAG)', async () => {
    // The model gives up twice (one corrective rewrite): no search ran, so no
    // evidence and nothing to admit — the documents failed, the web gets its
    // one chance.
    reply([
      { action: 'final', grade: 'irrelevant', reason: 'nothing' },
      { action: 'final', grade: 'irrelevant', reason: 'still nothing' },
    ]);
    webSearch.searchWeb.mockResolvedValueOnce([
      { title: 'نتیجهٔ وب', url: 'https://example.com/a', snippet: 'محتوای زنده', score: 0.9 },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول چیست؟', documentIds: ['d1'],
      settings: { similarityThreshold: 0, agenticWebFallback: true },
    });

    expect(webSearch.searchWeb).toHaveBeenCalledWith('پول چیست؟');
    expect(run.sources).toHaveLength(1);
    expect(run.sources[0]).toMatchObject({
      sourceType: 'web', url: 'https://example.com/a', content: 'محتوای زنده',
    });
    expect(run.steps.some((s) => s.kind === 'web' && s.found === 1)).toBe(true);
    expect(run.stoppedBy).toBe('web-fallback');
  });

  test('the fallback is off by default: an empty loop stays empty', async () => {
    reply([
      { action: 'final', grade: 'irrelevant', reason: 'nothing' },
      { action: 'final', grade: 'irrelevant', reason: 'still nothing' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: { similarityThreshold: 0 },
    });
    expect(webSearch.searchWeb).not.toHaveBeenCalled();
    expect(run.sources).toEqual([]);
  });

  test('a failing web fallback is not fatal: the empty result stands', async () => {
    reply([
      { action: 'final', grade: 'irrelevant', reason: 'nothing' },
      { action: 'final', grade: 'irrelevant', reason: 'still nothing' },
    ]);
    webSearch.searchWeb.mockRejectedValueOnce(new Error('network down'));
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: { agenticWebFallback: true },
    });
    expect(run.sources).toEqual([]);
    expect(run.steps.some((s) => s.kind === 'web' && s.failed)).toBe(true);
  });

  test('with evidence read, the web is never asked', async () => {
    reply([
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'read it' },
      { action: 'final', reason: 'enough' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول چیست؟', documentIds: ['d1'],
      settings: { similarityThreshold: 0, agenticWebFallback: true },
    });
    expect(webSearch.searchWeb).not.toHaveBeenCalled();
    expect(run.sources.map((s) => s.id)).toEqual(['c1']);
  });

  test('a document-less session is rescued from the web directly', async () => {
    webSearch.searchWeb.mockResolvedValueOnce([
      { title: 'بدون سند', url: 'https://example.com/b', snippet: 'زنده', score: 0.8 },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: [], settings: { agenticWebFallback: true },
    });
    expect(run.controlCalls).toBe(0);
    expect(run.sources).toHaveLength(1);
    expect(run.sources[0].sourceType).toBe('web');
    expect(run.stoppedBy).toBe('web-fallback');
  });

  test('an unavailable search provider skips the fallback', async () => {
    webSearch.isAvailable.mockReturnValueOnce(false);
    reply([
      { action: 'final', grade: 'irrelevant', reason: 'nothing' },
      { action: 'final', grade: 'irrelevant', reason: 'still nothing' },
    ]);
    const run = await agenticService.runAgenticRetrieval({
      question: 'پول', documentIds: ['d1'], settings: { agenticWebFallback: true },
    });
    expect(webSearch.searchWeb).not.toHaveBeenCalled();
    expect(run.sources).toEqual([]);
  });

  test('the web fallback setting is validated as a boolean', () => {
    const { validateSetting } = require('../services/settingsStore');
    expect(validateSetting('agenticWebFallback', true)).toBeNull();
    expect(validateSetting('agenticWebFallback', 'yes')).toContain('boolean');
  });
});

describe('the loop inside generateResponse', () => {
  const { getSettings } = require('../routes/settingsRoutes');
  const chatService = require('../services/chatService');

  beforeEach(() => {
    sendLLMRequest.mockReset();
    getSettings().agenticRag = false;
    getSettings().similarityThreshold = 0;
    getSettings().agenticWebFallback = false;
  });

  test('on: the loop collects the sources, the standard pipeline answers', async () => {
    getSettings().agenticRag = true;
    // The router is not under test here: force every question into the loop.
    getSettings().agenticRouting = 'always';
    const actions = [
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'read it' },
      { action: 'final', reason: 'done' },
    ];
    sendLLMRequest.mockImplementation(async (_p, _m, message) => {
      if (String(message).includes('retrieval agent')) {
        return { answer: JSON.stringify(actions.shift()) };
      }
      return { answer: 'پاسخ نهایی مدل' };
    });

    const stepKinds = [];
    const res = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], {
      onAgentStep: (s) => stepKinds.push(s.kind),
    });

    expect(res.answer).toBe('پاسخ نهایی مدل');
    expect(res.fallback).toBe(false);
    expect(res.sources[0].documentId).toBe('d1');
    expect(res.agentSteps.map((s) => s.kind)).toEqual(['search', 'read']);
    expect(stepKinds).toEqual(['search', 'read']);
    // The answer prompt carries the evidence the agent read.
    const answerPrompt = sendLLMRequest.mock.calls
      .map((c) => String(c[2]))
      .find((p) => !p.includes('retrieval agent'));
    expect(answerPrompt).toContain('تعریف پول');
  });

  test('off: the pipeline runs exactly as before, no agent calls', async () => {
    sendLLMRequest.mockImplementation(async () => ({ answer: 'پاسخ' }));
    const res = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], {});
    expect(res.answer).toBe('پاسخ');
    const prompts = sendLLMRequest.mock.calls.map((c) => String(c[2]));
    expect(prompts.some((p) => p.includes('retrieval agent'))).toBe(false);
    expect(res.agentSteps).toBeUndefined();
  });

  test('agentic + web fallback: a document-less question is answered from the web', async () => {
    getSettings().agenticRag = true;
    // The router is not under test here.
    getSettings().agenticRouting = 'always';
    getSettings().agenticWebFallback = true;
    getSettings().answerVerification = false;
    webSearch.searchWeb.mockResolvedValueOnce([
      { title: 'وب', url: 'https://example.com/w', snippet: 'محتوای وب زنده', score: 0.9 },
    ]);
    sendLLMRequest.mockImplementation(async () => ({ answer: 'پاسخ از وب' }));

    const res = await chatService.generateResponse('پول چیست؟', [], true, [], {});

    expect(res.answer).toBe('پاسخ از وب');
    expect(res.sources[0]).toMatchObject({ type: 'web', url: 'https://example.com/w' });
    expect(res.agentSteps.map((s) => s.kind)).toContain('web');
    // The answer prompt carries the live content, marked as web sources.
    const answerPrompt = sendLLMRequest.mock.calls
      .map((c) => String(c[2]))
      .find((p) => !p.includes('retrieval agent'));
    expect(answerPrompt).toContain('محتوای وب زنده');
    expect(answerPrompt).toContain('fetched live from the web');
  });
});
