/**
 * The document outline (roadmap 4.3): structural heading extraction at
 * ingest, mapping to the chunk sequence, and the `outline` tool of the
 * agentic loop that navigates by it.
 */

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(),
}));

jest.mock('../sqlite_repos/documents', () => ({
  DocumentRepo: {
    getById: jest.fn(async (id) => ({
      id,
      name: 'جزوه.docx',
      originalName: 'جزوه.docx',
      type: 'docx',
      status: 'processed',
      chunks: 3,
      content: [
        'PERSONALITY DISORDERS',
        'A clinical overview of the diagnostic categories.',
        'Personality Disorders',
        'Personality Disorders',
        'Personality Disorders',
        'فصل اول: مقدمه‌ای بر اختلالات شخصیت',
        'تعریف شخصیت و پیامدهای بالینی آن در این فصل بررسی می‌شود.',
        '۱. paranoid personality disorder',
        'Criteria include distrust of others.',
        '۱.۲ schizoid personality disorder',
        'Detachment from social relationships.',
        'فهرست مطالب',
        'مقدمه .......... ۳',
        'فصل اول ........ ۷',
        '۱۳۷۰',
        'صفحه ۱۲',
        'منابع',
        'References and further reading follow.',
      ].join('\n'),
    })),
  },
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c0', documentId: 'd1', documentName: 'جزوه.docx', content: 'فصل اول: مقدمه‌ای بر اختلالات شخصیت. تعریف شخصیت و پیامدهای بالینی آن.', chunkIndex: 0 },
      { id: 'c1', documentId: 'd1', documentName: 'جزوه.docx', content: '۱. paranoid personality disorder. Criteria include distrust of others.', chunkIndex: 1 },
      { id: 'c2', documentId: 'd1', documentName: 'جزوه.docx', content: '۱.۲ schizoid personality disorder. Detachment from social relationships.', chunkIndex: 2 },
    ])),
  },
}));

jest.mock('../sqlite_repos/documentOutlines', () => {
  const store = new Map();
  return {
    DocumentOutlineRepo: {
      replaceForDocument: jest.fn(async (docId, sections) => {
        store.set(docId, sections);
        return sections.length;
      }),
      listByDocumentId: jest.fn(async (docId) =>
        (store.get(docId) || []).map((s, i) => ({ ...s, position: i }))),
      deleteByDocumentId: jest.fn(async (docId) => store.delete(docId)),
    },
    __store: store,
  };
});

const SAMPLE_TEXT = [
  'PERSONALITY DISORDERS',
  'A clinical overview of the diagnostic categories.',
  'Personality Disorders',
  'Personality Disorders',
  'Personality Disorders',
  'فصل اول: مقدمه‌ای بر اختلالات شخصیت',
  'تعریف شخصیت و پیامدهای بالینی آن در این فصل بررسی می‌شود.',
  '۱. paranoid personality disorder',
  'Criteria include distrust of others.',
  '۱.۲ schizoid personality disorder',
  'Detachment from social relationships.',
  'فهرست مطالب',
  'مقدمه .......... ۳',
  'فصل اول ........ ۷',
  '۱۳۷۰',
  'صفحه ۱۲',
  'منابع',
  'References and further reading follow.',
].join('\n');

const CHUNKS = [
  { id: 'c0', documentId: 'd1', documentName: 'جزوه.docx', content: 'فصل اول: مقدمه‌ای بر اختلالات شخصیت. تعریف شخصیت و پیامدهای بالینی آن.', chunkIndex: 0 },
  { id: 'c1', documentId: 'd1', documentName: 'جزوه.docx', content: '۱. paranoid personality disorder. Criteria include distrust of others.', chunkIndex: 1 },
  { id: 'c2', documentId: 'd1', documentName: 'جزوه.docx', content: '۱.۲ schizoid personality disorder. Detachment from social relationships.', chunkIndex: 2 },
];

const { extractOutlineFromText, buildOutlineForDocument, computeOutline, getOutline, locateHeading } = require('../services/outlineService');
const { DocumentOutlineRepo } = require('../sqlite_repos/documentOutlines');
const { buildToolMenu, CONTROL_PROMPT } = require('../services/agenticService');
const { listAgentTools } = require('../services/agentTools');
const { sendLLMRequest } = require('../services/llmService');

describe('the structural heading extraction', () => {
  test('numbered, keyword and Persian headings are recognized with their level', () => {
    const outline = extractOutlineFromText(SAMPLE_TEXT);
    const titles = outline.map((s) => s.title);

    expect(titles).toContain('فصل اول: مقدمه‌ای بر اختلالات شخصیت');
    expect(titles).toContain('۱. paranoid personality disorder');
    expect(titles).toContain('۱.۲ schizoid personality disorder');
    expect(titles).toContain('منابع');
    expect(titles).toContain('فهرست مطالب');

    const levels = Object.fromEntries(outline.map((s) => [s.title, s.level]));
    expect(levels['فصل اول: مقدمه‌ای بر اختلالات شخصیت']).toBe(1);
    expect(levels['۱. paranoid personality disorder']).toBe(1);
    expect(levels['۱.۲ schizoid personality disorder']).toBe(2);
  });

  test('prose, running headers, page numbers and dotted TOC lines are not headings', () => {
    const titles = extractOutlineFromText(SAMPLE_TEXT).map((s) => s.title);
    // Sentence lines:
    expect(titles).not.toContain('A clinical overview of the diagnostic categories.');
    expect(titles).not.toContain('References and further reading follow.');
    // The caps title repeats like a running page header — dropped on purpose:
    // anchoring on repeated title lines is exactly the TOC pollution (en-038)
    // the outline exists to avoid.
    expect(titles.some((t) => /^personality disorders$/i.test(t))).toBe(false);
    // Page furniture:
    expect(titles).not.toContain('۱۳۷۰');
    expect(titles).not.toContain('صفحه ۱۲');
    // Dotted TOC entries (the «فهرست مطالب» heading itself stays):
    expect(titles).not.toContain('مقدمه .......... ۳');
    expect(titles).not.toContain('فصل اول ........ ۷');
  });

  test('a heading is located in the chunk sequence across digit scripts and ZWNJ', () => {
    const chunks = CHUNKS;
    expect(locateHeading('فصل اول: مقدمه‌ای بر اختلالات شخصیت', chunks)).toBe(0);
    expect(locateHeading('۱. paranoid personality disorder', chunks)).toBe(1);
    expect(locateHeading('1.2 schizoid personality disorder', chunks)).toBe(2);
    expect(locateHeading('گزینه‌ای که در هیچ چانکی نیست', chunks)).toBeNull();
  });
});

describe('the outline of a document', () => {
  beforeEach(() => {
    DocumentOutlineRepo.replaceForDocument.mockClear();
    DocumentOutlineRepo.listByDocumentId.mockClear();
    require('../sqlite_repos/documentOutlines').__store.clear();
  });

  test('every section is mapped to the chunk it starts at and stored', async () => {
    const sections = await buildOutlineForDocument('d1');

    expect(sections.map((s) => s.chunkIndex)).toEqual([0, 1, 2, 2, 2].slice(0, sections.length));
    expect(sections[0]).toMatchObject({ title: 'فصل اول: مقدمه‌ای بر اختلالات شخصیت', chunkIndex: 0 });
    expect(sections[2]).toMatchObject({ title: '۱.۲ schizoid personality disorder', chunkIndex: 2 });
    expect(DocumentOutlineRepo.replaceForDocument).toHaveBeenCalledWith('d1', sections);
  });

  test('getOutline reads the stored outline and builds it lazily for old documents', async () => {
    // Old document, no outline rows yet: built on demand, then served stored.
    const built = await getOutline('d1');
    expect(built.length).toBeGreaterThan(0);
    expect(DocumentOutlineRepo.replaceForDocument).toHaveBeenCalledTimes(1);

    const stored = await getOutline('d1');
    expect(stored).toEqual(built);
    // The lazy build ran exactly once — the second read came from storage.
    expect(DocumentOutlineRepo.replaceForDocument).toHaveBeenCalledTimes(1);
  });

  test('an empty text produces an empty outline, not an error', async () => {
    const { DocumentRepo } = require('../sqlite_repos/documents');
    DocumentRepo.getById.mockResolvedValueOnce({ id: 'd2', content: '   ' });
    await expect(computeOutline('d2')).resolves.toEqual([]);
  });
});

describe('the outline tool inside the agentic loop', () => {
  const agenticService = require('../services/agenticService');

  beforeEach(() => {
    sendLLMRequest.mockReset();
  });

  test('the control prompt lists every registered tool, outline included', () => {
    const menu = buildToolMenu(new Map(listAgentTools().map((t) => [t.name, t])));
    expect(menu).toContain('- search:');
    expect(menu).toContain('- read_chunk:');
    expect(menu).toContain('- outline:');
    expect(CONTROL_PROMPT).toContain('retrieval agent');
  });

  test('the model can navigate the outline before searching', async () => {
    const actions = [
      { action: 'outline', reason: 'see where the document goes' },
      { action: 'final', reason: 'not needed' },
    ];
    sendLLMRequest.mockImplementation(async () => ({ answer: JSON.stringify(actions.shift()) }));

    const run = await agenticService.runAgenticRetrieval({
      question: 'اختلال شخصیت اسکیزوئید چیست؟',
      documentIds: ['d1'],
      settings: {},
    });

    // The tool menu of the very first control call shows the outline tool.
    expect(sendLLMRequest.mock.calls[0][2]).toContain('- outline:');
    // The observation the model received names the sections and their chunks.
    const toolStep = run.steps.find((s) => s.kind === 'tool');
    expect(toolStep.tool).toBe('outline');
    expect(toolStep.observation).toContain('[chunk 0]');
    expect(toolStep.observation).toContain('schizoid personality disorder');
    expect(toolStep.observation).toContain('جزوه.docx');
  });
});
