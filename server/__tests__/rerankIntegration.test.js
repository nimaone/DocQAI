/**
 * The reranker inside the retrieval: the cross-encoder reorders the top of
 * the hybrid ranking, its score becomes the displayed relevance, a cutoff
 * drops the irrelevant chunks, and a failing reranker keeps the RRF order.
 */

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c1', documentId: 'd1', content: 'بخش اول درباره پول', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
      { id: 'c2', documentId: 'd1', content: 'بخش دوم درباره بازار', chunkIndex: 1, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
      { id: 'c3', documentId: 'd1', content: 'بخش سوم درباره تورم', chunkIndex: 2, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
    ])),
    listIdsWithoutEmbedding: jest.fn(async () => []),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const { getSettings } = require('../routes/settingsRoutes');
const rerankService = require('../services/rerankService');
const chatService = require('../services/chatService');

describe('reranking in the retrieval', () => {
  let rerankSpy;

  beforeEach(() => {
    const settings = getSettings();
    settings.rerankEnabled = false;
    settings.rerankCandidates = 20;
    settings.rerankMinScore = 0;
    settings.maxRetrievalResults = 3;
    settings.similarityThreshold = 0;
    rerankSpy = jest.spyOn(rerankService, 'rerank');
  });

  afterEach(() => {
    rerankSpy.mockRestore();
  });

  test('off by default: the reranker is not even asked', async () => {
    const sources = await chatService.findRelevantSources('پول', ['d1'], {});
    expect(sources.length).toBeGreaterThan(0);
    expect(rerankSpy).not.toHaveBeenCalled();
    // The RRF order (identical fake embeddings -> chunk order).
    expect(sources[0].id).toBe('c1');
  });

  test('the cross-encoder decides the order and the displayed relevance', async () => {
    getSettings().rerankEnabled = true;
    // The fused pool of the question "تورم" is [c3, c1, c2] (BM25 puts the
    // chunk that owns the word first): index 0 is c3, 1 is c1, 2 is c2.
    rerankSpy.mockResolvedValue([
      { index: 0, score: 0.9 },
      { index: 1, score: 0.5 },
      { index: 2, score: 0.1 },
    ]);
    const sources = await chatService.findRelevantSources('تورم', ['d1'], {});
    expect(sources.map(s => s.id)).toEqual(['c3', 'c1', 'c2']);
    expect(sources[0].relevance).toBe(0.9);
    expect(sources[0].rerankScore).toBe(0.9);
    // The question and the chunk contents are what the reranker reads.
    const [query, documents] = rerankSpy.mock.calls[0];
    expect(query).toBe('تورم');
    expect(documents).toHaveLength(3);
  });

  test('rerankMinScore drops the chunks the reranker judged irrelevant', async () => {
    getSettings().rerankEnabled = true;
    getSettings().rerankMinScore = 0.3;
    rerankSpy.mockResolvedValue([
      { index: 0, score: 0.9 },
      { index: 1, score: 0.05 },
    ]);
    const sources = await chatService.findRelevantSources('تورم', ['d1'], {});
    expect(sources.map(s => s.id)).toEqual(['c3']);
  });

  test('a failing reranker keeps the hybrid ranking (and answers anyway)', async () => {
    getSettings().rerankEnabled = true;
    rerankSpy.mockRejectedValue(new Error('ECONNREFUSED: no reranker running'));
    const sources = await chatService.findRelevantSources('پول', ['d1'], {});
    expect(sources.map(s => s.id)).toEqual(['c1', 'c2', 'c3']);
  });
});
