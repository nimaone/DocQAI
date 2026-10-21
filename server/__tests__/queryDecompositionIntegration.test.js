/**
 * The retrieval with a decomposed question: every sub-question is retrieved
 * on its own and the rankings are fused.
 */

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async (_provider, _model, message) => {
    if (String(message).includes('query decomposition')) {
      return {
        answer: JSON.stringify({
          requires_decomposition: true,
          reasoning: 'two parts',
          resolved_query: 'Q',
          sub_queries: ['Q part one', 'Q part two'],
        }),
      };
    }
    return { answer: 'the model answer' };
  }),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c1', documentId: 'd1', content: 'بخش اول درباره پول', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
      { id: 'c2', documentId: 'd1', content: 'بخش دوم درباره بازار', chunkIndex: 1, embedding: [0, 1, 0, 0, 0, 0, 0, 0] },
      { id: 'c3', documentId: 'd1', content: 'بخش سوم درباره تورم', chunkIndex: 2, embedding: [0, 0, 1, 0, 0, 0, 0, 0] },
    ])),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const { getSettings } = require('../routes/settingsRoutes');
const { sendLLMRequest } = require('../services/llmService');
const chatService = require('../services/chatService');

describe('query decomposition in the retrieval', () => {
  beforeEach(() => {
    sendLLMRequest.mockClear();
    getSettings().queryDecomposition = false;
    getSettings().maxRetrievalResults = 5;
    getSettings().similarityThreshold = 0;
  });

  test('without the decomposition the question is the only query', async () => {
    const sources = await chatService.findRelevantSources('پول', ['d1'], {});
    expect(sources.length).toBeGreaterThan(0);
    // Every chunk has the same fake embedding, so the ranking is by chunk order.
    expect(sources[0].id).toBe('c1');
  });

  test('with the decomposition every sub-question is retrieved and fused', async () => {
    getSettings().queryDecomposition = true;
    const sources = await chatService.findRelevantSources('پول', ['d1'], {});
    expect(sources.length).toBeGreaterThan(0);
    // The fused ranking keeps every chunk that one of the sub-questions found.
    const ids = sources.map(s => s.id);
    expect(ids).toContain('c1');
    expect(ids).toContain('c2');
    // The scores of the fusion are there.
    expect(sources[0].retrievalScore).toBeGreaterThan(0);
  });

  test('the decomposition gets the history of the conversation', async () => {
    getSettings().queryDecomposition = true;
    await chatService.findRelevantSources('پول', ['d1'], {
      history: [{ type: 'user', content: 'سؤال قبلی' }],
    });
    const prompt = sendLLMRequest.mock.calls[0][2];
    expect(prompt).toContain('سؤال قبلی');
  });
});
