/**
 * The light Persian stemmer (roadmap 1.5): the productive suffixes conflate,
 * the real words survive, Latin is untouched — and the BM25 keyword search
 * actually bridges «کتاب» ↔ «کتاب‌ها / کتابها» when stemming is on.
 */

const { stemToken, isSuffixParticle } = require('../services/faStemmer');
const chatService = require('../services/chatService');
const { getSettings } = require('../routes/settingsRoutes');

describe('faStemmer (light Persian stemming)', () => {
  test('the plural and comparative family conflates to the stem', () => {
    expect(stemToken('کتابها')).toBe('کتاب');
    expect(stemToken('کتابهایی')).toBe('کتاب');
    expect(stemToken('کتابهایم')).toBe('کتاب');
    expect(stemToken('کتابهایشان')).toBe('کتاب');
    expect(stemToken('بزرگتر')).toBe('بزرگ');
    expect(stemToken('بزرگترین')).toBe('بزرگ');
  });

  test('stripping is iterative: compound suffixes peel layer by layer', () => {
    // بزرگ + ترین + ها, attached without ZWNJ
    expect(stemToken('بزرگترینها')).toBe('بزرگ');
  });

  test('real words are not destroyed', () => {
    expect(stemToken('پایتخت')).toBe('پایتخت');  // ends in تش... no suffix
    expect(stemToken('چای')).toBe('چای');        // ی is never stripped
    expect(stemToken('گلاب')).toBe('گلاب');      // ends in اب, not a suffix
    // Too short after the strip: the form keeps its shape.
    expect(stemToken('پاها')).toBe('پاها');
  });

  test('Latin and mixed tokens pass through', () => {
    expect(stemToken('running')).toBe('running');
    expect(stemToken('washington')).toBe('washington');
    expect(stemToken('pdf')).toBe('pdf');
  });

  test('a standalone suffix segment is a particle and gets dropped', () => {
    expect(isSuffixParticle('ها')).toBe(true);
    expect(isSuffixParticle('های')).toBe(true);
    expect(isSuffixParticle('ترین')).toBe(true);
    expect(isSuffixParticle('مان')).toBe(true);   // خانه‌مان → خانه
    expect(isSuffixParticle('کتاب')).toBe(false);
    expect(isSuffixParticle('running')).toBe(false);
  });
});

describe('BM25 with stemming in the retrieval', () => {
  const chunks = [
    { id: 'c1', documentId: 'd1', content: 'قیمت کتاب‌ها در این فروشگاه بالا رفت', chunkIndex: 0 },
    { id: 'c2', documentId: 'd1', content: 'فصل سوم دربارهٔ بازار و تورم است', chunkIndex: 1 },
    { id: 'c3', documentId: 'd1', content: 'کتابهای تازه وارد شدند', chunkIndex: 2 },
  ];

  beforeEach(() => {
    getSettings().bm25Stemming = false;
  });

  test('without stemming, the ZWNJ split alone does not bridge the forms', () => {
    // «کتابها» (attached) stays a different token than «کتاب».
    const hits = chatService.keywordSearch('کتاب', chunks, { stem: false });
    // c1 matches («کتاب‌ها» splits into کتاب + ها), c3 does not.
    expect(hits.map(h => h.id)).toEqual(['c1']);
  });

  test('with stemming, the query word finds both document forms', () => {
    const hits = chatService.keywordSearch('کتاب', chunks, { stem: true });
    const ids = hits.map(h => h.id);
    expect(ids).toContain('c1');
    expect(ids).toContain('c3');
  });

  test('the possessive particle of a ZWNJ split is not counted as a term', () => {
    // «خانه‌مان» must rank the same as «خانه» — the bare «مان» segment is noise.
    const home = [
      { id: 'h1', documentId: 'd1', content: 'خانه‌مان در شمال شهر است', chunkIndex: 0 },
      { id: 'h2', documentId: 'd1', content: 'برای سفر قطار گرفتیم', chunkIndex: 1 },
    ];
    const hits = chatService.keywordSearch('خانه', home, { stem: true });
    expect(hits.map(h => h.id)).toEqual(['h1']);
    // The particle «مان» alone matches nothing.
    expect(chatService.keywordSearch('مان', home, { stem: true })).toEqual([]);
  });

  test('findRelevantSources honors the settings switch', async () => {
    const repo = require('../sqlite_repos/documentChunks');
    // «کتابها» is ATTACHED (no ZWNJ): without stemming it is a different
    // token than «کتاب»; with stemming both reduce to the same stem.
    repo.DocumentChunkRepo.listByDocumentIds = async () => ([
      { id: 's1', documentId: 'd1', content: 'انبار کتابها پر شد', chunkIndex: 0 },
      { id: 's2', documentId: 'd1', content: 'هواپیما در باند فرود آمد', chunkIndex: 1 },
    ]);
    getSettings().similarityThreshold = 0;
    getSettings().maxRetrievalResults = 5;

    // Embeddings fail in this context: BM25 alone decides (like --no-dense).
    const EmbeddingService = require('../services/embeddingService');
    const original = EmbeddingService.embedTexts;
    EmbeddingService.embedTexts = async () => { throw new Error('dense off'); };

    try {
      getSettings().bm25Stemming = true;
      const sources = await chatService.findRelevantSources('کتاب', ['d1'], {});
      expect(sources.map(s => s.id)).toContain('s1');

      getSettings().bm25Stemming = false;
      const sourcesOff = await chatService.findRelevantSources('کتاب', ['d1'], {});
      expect(sourcesOff.map(s => s.id)).not.toContain('s1');
    } finally {
      EmbeddingService.embedTexts = original;
    }
  });
});
