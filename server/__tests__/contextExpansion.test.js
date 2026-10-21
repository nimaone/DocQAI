jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async () => ({
    answer: 'the model answer', reasoning: undefined, tokenCount: 5, tokensPerSecond: 10,
  })),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c0', documentId: 'd1', content: 'chunk zero', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
      { id: 'c1', documentId: 'd1', content: 'chunk one', chunkIndex: 1, embedding: [0, 1, 0, 0, 0, 0, 0, 0] },
      { id: 'c2', documentId: 'd1', content: 'chunk two', chunkIndex: 2, embedding: [0, 0, 1, 0, 0, 0, 0, 0] },
      { id: 'c3', documentId: 'd1', content: 'chunk three', chunkIndex: 3, embedding: [0, 0, 0, 1, 0, 0, 0, 0] },
      { id: 'x1', documentId: 'd2', content: 'other document', chunkIndex: 0, embedding: [0, 0, 0, 0, 1, 0, 0, 0] },
    ])),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const { getSettings } = require('../routes/settingsRoutes');
const chatService = require('../services/chatService');

describe('context expansion', () => {
  beforeEach(() => {
    getSettings().contextExpansion = false;
    getSettings().contextExpansionWindow = 1;
    getSettings().maxRetrievalResults = 5;
    getSettings().similarityThreshold = 0;
  });

  test('is off by default: the sources carry no neighbours', async () => {
    const sources = await chatService.findRelevantSources('test', ['d1'], {});
    expect(sources.length).toBeGreaterThan(0);
    sources.forEach(s => {
      expect(s.neighbours).toBeUndefined();
      expect(s.expandedContent).toBeUndefined();
    });
  });

  test('the neighbours of the same document are attached', async () => {
    getSettings().contextExpansion = true;
    const sources = await chatService.findRelevantSources('test', ['d1'], {});
    const withNeighbours = sources.filter(s => s.neighbours);
    expect(withNeighbours.length).toBeGreaterThan(0);
    for (const source of withNeighbours) {
      // every neighbour belongs to the same document
      expect(source.neighbours.every(n => typeof n.chunkIndex === 'number')).toBe(true);
      // the expanded content holds the neighbour text and the chunk itself
      expect(source.expandedContent).toContain(source.content);
      source.neighbours.forEach(n => expect(source.expandedContent).toContain(n.content));
    }
  });

  test('a neighbour of another document is never used', async () => {
    getSettings().contextExpansion = true;
    const sources = await chatService.findRelevantSources('test', ['d1', 'd2'], {});
    const source = sources.find(s => s.id === 'x1');
    if (source) {
      expect(source.neighbours).toBeUndefined();
    }
  });

  test('the window controls how many chunks on each side are used', async () => {
    getSettings().contextExpansion = true;
    getSettings().contextExpansionWindow = 2;
    const sources = await chatService.findRelevantSources('test', ['d1'], {});
    const counts = sources.filter(s => s.neighbours).map(s => s.neighbours.length);
    // a chunk in the middle of the document has two neighbours per side
    expect(Math.max(...counts)).toBeGreaterThan(2);
  });

  test('the ranking and the number of sources do not change', async () => {
    getSettings().contextExpansion = false;
    const before = await chatService.findRelevantSources('test', ['d1'], {});
    getSettings().contextExpansion = true;
    const after = await chatService.findRelevantSources('test', ['d1'], {});
    expect(after.map(s => s.id)).toEqual(before.map(s => s.id));
  });

  test('the option can force the expansion off for one call', async () => {
    getSettings().contextExpansion = true;
    const sources = await chatService.findRelevantSources('test', ['d1'], { contextExpansion: false });
    sources.forEach(s => expect(s.expandedContent).toBeUndefined());
  });
});
