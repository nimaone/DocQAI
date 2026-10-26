/**
 * The live web search inside the chat service: the results must reach the
 * prompt as citable sources, and a failing search must never lose the answer.
 */

let lastPrompt = '';

jest.mock('../services/llmService', () => ({  sendLLMRequest: jest.fn(async (_provider, _model, message) => {
    global.__lastPrompt = String(message);
    return { answer: 'the model answer' };
  }),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c1', documentId: 'd1', content: 'سند نمونه درباره پول', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
    ])),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const webSearch = require('../services/webSearchService');
// The real module stays in place (hitsToSources and the pure helpers); only
// the network-facing functions are mocked.
jest.mock('../services/webSearchService', () => ({
  ...jest.requireActual('../services/webSearchService'),
  isAvailable: jest.fn(() => true),
  searchWeb: jest.fn(async () => ([
    {
      title: 'رئیس‌جمهور ایران',
      url: 'https://example.com/president',
      snippet: 'مسعود پزشکیان رئیس‌جمهور ایران است.',
      score: 0.9,
    },
  ])),
}));

const { sendLLMRequest } = require('../services/llmService');
const { getSettings } = require('../routes/settingsRoutes');
const semanticCache = require('../services/semanticCache');
const chatService = require('../services/chatService');

describe('web search in the chat service', () => {
  beforeEach(() => {
    global.__lastPrompt = '';
    lastPrompt = '';
    sendLLMRequest.mockClear();
    webSearch.searchWeb.mockClear();
    webSearch.isAvailable.mockReturnValue(true);
    semanticCache.clear();
    getSettings().answerVerification = false;
  });

  afterEach(() => {
    lastPrompt = global.__lastPrompt || '';
  });

  test('the live result reaches the prompt with its url', async () => {
    const result = await chatService.generateResponse(
      'آخرین رئیس جمهور ایران کیست؟', ['d1'], true, [], { webSearch: true, cacheScope: 'w1' },
    );
    const prompt = sendLLMRequest.mock.calls[0][2];

    expect(webSearch.searchWeb).toHaveBeenCalledTimes(1);
    expect(prompt).toContain('https://example.com/president');
    expect(prompt).toContain('رئیس‌جمهور ایران');
    // The model is told the page is live, so it can attribute it.
    expect(prompt).toContain('fetched live from the web');

    expect(result.webSearch).toEqual({ requested: true, results: 1, failed: false });
    const web = result.sources.find(s => s.type === 'web');
    expect(web).toBeTruthy();
    expect(web.url).toBe('https://example.com/president');
    // The document source is still there.
    expect(result.sources.some(s => s.type === 'document')).toBe(true);
  });

  test('the web search also works with the document retrieval turned off', async () => {
    const result = await chatService.generateResponse(
      'قیمت دلار امروز؟', [], false, [], { webSearch: true, cacheScope: 'w2' },
    );
    const prompt = sendLLMRequest.mock.calls[0][2];

    expect(prompt).toContain('https://example.com/president');
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].type).toBe('web');
  });

  test('a failing search does not lose the answer', async () => {
    webSearch.searchWeb.mockRejectedValueOnce(new Error('403 Forbidden'));

    const result = await chatService.generateResponse(
      'آخرین رئیس جمهور ایران کیست؟', ['d1'], true, [], { webSearch: true, cacheScope: 'w3' },
    );

    expect(result.answer).toBe('the model answer');
    expect(result.webSearch).toEqual({ requested: true, results: 0, failed: true });
    // Only the document remains.
    expect(result.sources.every(s => s.type === 'document')).toBe(true);
  });

  test('a provider without configuration is reported as failed, not as empty', async () => {
    webSearch.isAvailable.mockReturnValue(false);

    const result = await chatService.generateResponse(
      'سؤال', ['d1'], true, [], { webSearch: true, cacheScope: 'w4' },
    );

    expect(webSearch.searchWeb).not.toHaveBeenCalled();
    expect(result.webSearch).toEqual({ requested: true, results: 0, failed: true });
  });

  test('nothing is searched when the option is off', async () => {
    const result = await chatService.generateResponse(
      'سؤال', ['d1'], true, [], { cacheScope: 'w5' },
    );

    expect(webSearch.searchWeb).not.toHaveBeenCalled();
    expect(result.webSearch).toBeNull();
  });

  test('with the web search on and nothing to ground on, the model still answers', async () => {
    webSearch.searchWeb.mockResolvedValueOnce([]);

    const result = await chatService.generateResponse(
      'آخرین رئیس جمهور ایران کیست؟', [], true, [], { webSearch: true, cacheScope: 'w6' },
    );

    // The canned "not in your documents" reply must not swallow the turn.
    expect(result.answer).toBe('the model answer');
    expect(result.answer).not.toContain("couldn't find relevant information");
    expect(result.webSearch).toEqual({ requested: true, results: 0, failed: false });
  });

  test('without the web search the document-only reply is kept', async () => {
    // No chunk at all: there is nothing to ground an answer on.
    const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
    DocumentChunkRepo.listByDocumentIds.mockResolvedValueOnce([]);

    const result = await chatService.generateResponse(
      'سؤال بی‌ربط', ['d1'], true, [], { cacheScope: 'w7' },
    );

    expect(result.answer).toContain("couldn't find relevant information");
  });
});
