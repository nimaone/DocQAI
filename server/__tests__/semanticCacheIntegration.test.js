/**
 * End-to-end check of the semantic cache inside the chat service:
 * the same question in the same scope must not hit the model twice.
 */

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async () => ({
    answer: 'the model answer',
    reasoning: undefined,
    tokenCount: 12,
    tokensPerSecond: 30,
  })),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c1', documentId: 'd1', content: 'پول در اقتصاد', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
      { id: 'c2', documentId: 'd1', content: 'بازار و عرضه', chunkIndex: 1, embedding: [0, 1, 0, 0, 0, 0, 0, 0] },
    ])),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const { sendLLMRequest } = require('../services/llmService');
const semanticCache = require('../services/semanticCache');
const chatService = require('../services/chatService');

describe('semantic cache in the chat service', () => {
  beforeEach(() => {
    sendLLMRequest.mockClear();
    semanticCache.clear();
  });

  test('a repeated question reuses the cached answer', async () => {
    const opts = { cacheScope: 'user1::session1::doc1' };

    const first = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], opts);
    expect(first.cached).toBe(false);
    expect(first.answer).toBe('the model answer');
    expect(sendLLMRequest).toHaveBeenCalledTimes(1);

    const second = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], opts);
    expect(second.cached).toBe(true);
    expect(second.answer).toBe('the model answer');
    expect(second.similarity).toBeGreaterThan(0.9);
    // The model was NOT called a second time.
    expect(sendLLMRequest).toHaveBeenCalledTimes(1);
  });

  test('another scope does not see the cached answer', async () => {
    await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 'user1::session1::doc1' });
    const other = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 'user1::session2::doc1' });
    expect(other.cached).toBe(false);
    expect(sendLLMRequest).toHaveBeenCalledTimes(2);
  });

  test('without a scope the cache is not used at all', async () => {
    await chatService.generateResponse('پول چیست؟', ['d1'], true, []);
    const second = await chatService.generateResponse('پول چیست؟', ['d1'], true, []);
    expect(second.cached).toBe(false);
    expect(sendLLMRequest).toHaveBeenCalledTimes(2);
  });

  test('a non-RAG answer is never cached', async () => {
    const opts = { cacheScope: 'user1::session3::doc1' };
    await chatService.generateResponse('سلام', [], false, [], opts);
    const second = await chatService.generateResponse('سلام', [], false, [], opts);
    expect(second.cached).toBe(false);
    expect(sendLLMRequest).toHaveBeenCalledTimes(2);
  });
});
