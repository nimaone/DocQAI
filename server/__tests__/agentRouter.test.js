/**
 * The adaptive router (roadmap 4.5): which questions enter the agentic loop.
 * Zero extra model calls — lexical signals first, then the decomposer verdict
 * reused from the call the static pipeline would make anyway.
 */

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c1', documentId: 'd1', documentName: 'جزوه.docx', content: 'تعریف پول و نقش آن در اقتصاد', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
      { id: 'c2', documentId: 'd1', documentName: 'جزوه.docx', content: 'بازار پول و ابزارهای آن', chunkIndex: 1, embedding: [0, 1, 0, 0, 0, 0, 0, 0] },
    ])),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const { routeQuery, lexicalComplexity } = require('../services/agentRouter');
const { sendLLMRequest } = require('../services/llmService');

describe('the lexical gate', () => {
  test('comparison questions are recognized in both languages', () => {
    expect(lexicalComplexity('تفاوت بین پول کاغذی و سکه چیست؟').complex).toBe(true);
    expect(lexicalComplexity('What is the difference between Cluster A and B?').complex).toBe(true);
    expect(lexicalComplexity('رژیم غذایی را با ورزش مقایسه کنید').complex).toBe(true);
  });

  test('several question marks and long questions are multi-part', () => {
    expect(lexicalComplexity('پول چیست؟ بانک چه نقشی دارد؟').complex).toBe(true);
    expect(lexicalComplexity('x'.repeat(150) + '؟').complex).toBe(true);
  });

  test('simple factual questions stay static', () => {
    expect(lexicalComplexity('پول چیست؟').complex).toBe(false);
    expect(lexicalComplexity('What is money?').complex).toBe(false);
    // A bare 'یا' inside one need is not a comparison:
    expect(lexicalComplexity('سیستم banking یا بانکداری چیست؟').complex).toBe(false);
  });
});

describe('the router decision', () => {
  beforeEach(() => {
    sendLLMRequest.mockReset();
  });

  test("'always' routes everything, with no model call", async () => {
    const decision = await routeQuery({
      question: 'پول چیست؟',
      settings: { agenticRouting: 'always' },
    });
    expect(decision.use).toBe(true);
    expect(decision.reason).toBe('always');
    expect(sendLLMRequest).not.toHaveBeenCalled();
  });

  test('a lexically complex question enters the loop with no model call', async () => {
    const decision = await routeQuery({
      question: 'تفاوت پول کاغذی و سکه چیست؟',
      settings: { agenticRouting: 'adaptive' },
    });
    expect(decision.use).toBe(true);
    expect(decision.reason).toBe('lexical:comparison');
    expect(decision.decomposition).toBeNull();
    expect(sendLLMRequest).not.toHaveBeenCalled();
  });

  test('a simple question with decomposition off stays static, no call', async () => {
    const decision = await routeQuery({
      question: 'پول چیست؟',
      settings: { agenticRouting: 'adaptive' },
    });
    expect(decision.use).toBe(false);
    expect(decision.reason).toBe('simple');
    expect(sendLLMRequest).not.toHaveBeenCalled();
  });

  test('with decomposition on the verdict is reused — one call serves both router and static', async () => {
    sendLLMRequest.mockImplementation(async () => ({
      answer: JSON.stringify({
        requires_decomposition: true,
        reasoning: 'two needs',
        resolved_query: 'Q',
        sub_queries: ['قسمت اول', 'قسمت دوم'],
      }),
    }));
    const decision = await routeQuery({
      question: 'پول چیست؟',
      settings: { agenticRouting: 'adaptive', queryDecomposition: true },
    });
    expect(decision.use).toBe(true);
    expect(decision.reason).toBe('decomposer');
    expect(sendLLMRequest).toHaveBeenCalledTimes(1);
    // The decomposition travels to the caller: the static fallback must not
    // ask the model a second time.
    expect(decision.decomposition.subQueries).toEqual(['قسمت اول', 'قسمت دوم']);
  });

  test('a single-need verdict keeps the question static and still carries the result', async () => {
    sendLLMRequest.mockImplementation(async () => ({
      answer: JSON.stringify({
        requires_decomposition: false,
        reasoning: 'one need',
        resolved_query: 'پول چیست؟',
        sub_queries: ['پول چیست؟'],
      }),
    }));
    const decision = await routeQuery({
      question: 'پول چیست؟',
      settings: { agenticRouting: 'adaptive', queryDecomposition: true },
    });
    expect(decision.use).toBe(false);
    expect(decision.reason).toBe('decomposer:single-need');
    expect(decision.decomposition.resolvedQuery).toBe('پول چیست؟');
  });
});

describe('the router inside generateResponse', () => {
  const { getSettings } = require('../routes/settingsRoutes');
  const chatService = require('../services/chatService');

  beforeEach(() => {
    sendLLMRequest.mockReset();
    getSettings().agenticRag = false;
    getSettings().similarityThreshold = 0;
  });

  test('adaptive: a simple question skips the loop entirely, the pipeline answers', async () => {
    const s = getSettings();
    s.agenticRag = true;
    s.agenticRouting = 'adaptive';
    sendLLMRequest.mockImplementation(async () => ({ answer: 'پاسخ استاتیک' }));

    const res = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], {});
    expect(res.answer).toBe('پاسخ استاتیک');
    expect(res.agentSteps).toBeUndefined();
    // No control call ever mentioned the loop prompt.
    const prompts = sendLLMRequest.mock.calls.map((c) => String(c[2]));
    expect(prompts.some((p) => p.includes('retrieval agent'))).toBe(false);
  });

  test("adaptive: a comparison question enters the loop ('always' is not needed)", async () => {
    const s = getSettings();
    s.agenticRag = true;
    s.agenticRouting = 'adaptive';
    s.similarityThreshold = 0;
    const actions = [
      { action: 'search', query: 'پول', reason: '1' },
      { action: 'read_chunk', chunkId: 'c1', reason: 'read it' },
      { action: 'final', reason: 'done' },
    ];
    sendLLMRequest.mockImplementation(async (_p, _m, message) => {
      if (String(message).includes('retrieval agent')) {
        return { answer: JSON.stringify(actions.shift()) };
      }
      return { answer: 'پاسخ عامل' };
    });

    const res = await chatService.generateResponse('تفاوت سکه و پول کاغذی چیست؟', ['d1'], true, [], {});
    expect(res.answer).toBe('پاسخ عامل');
    expect(res.agentSteps.map((s) => s.kind)).toEqual(['search', 'read']);
  });

  test("the decomposer result flows to the loop as suggested queries, and 'always' keeps the pre-router behaviour", async () => {
    const s = getSettings();
    s.agenticRag = true;
    s.agenticRouting = 'always';
    s.similarityThreshold = 0;
    sendLLMRequest.mockImplementation(async () => ({ answer: 'پاسخ' }));
    const res = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], {});
    expect(res.answer).toBe('پاسخ');
    const prompts = sendLLMRequest.mock.calls.map((c) => String(c[2]));
    expect(prompts.some((p) => p.includes('retrieval agent'))).toBe(true);
  });
});
