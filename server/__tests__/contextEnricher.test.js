/**
 * Contextual enrichment (roadmap 1.4): the batched LLM call that writes a
 * context sentence per chunk, the robust JSON parsing, and the ingestion
 * pipeline that embeds «context + chunk» while storing the bare chunk.
 */

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(),
}));

jest.mock('../sqlite_repos/documents', () => ({
  DocumentRepo: {
    getById: jest.fn(async (id) => ({
      id, name: 'bio.txt', originalName: 'bio.txt', type: 'txt',
      filePath: '', status: 'processed',
    })),
    updateProcessing: jest.fn(async () => undefined),
  },
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    deleteByDocumentId: jest.fn(async () => undefined),
    insertMany: jest.fn(async (chunks) => chunks.map((c, i) => `id${i}`)),
  },
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const { sendLLMRequest } = require('../services/llmService');
const { enrichChunks, parseContexts, buildPrompt, BATCH_SIZE } = require('../services/contextEnricher');
const documentService = require('../services/documentService');
const EmbeddingService = require('../services/embeddingService');
const { getSettings } = require('../routes/settingsRoutes');

describe('parseContexts', () => {
  test('a clean JSON object parses and aligns with the chunk count', () => {
    expect(parseContexts('{"contexts": ["یک", "دو"]}', 2)).toEqual(['یک', 'دو']);
  });

  test('a fenced answer with a sentence around it still parses', () => {
    const text = 'Here you go:\n```json\n{"contexts": ["ctx"]}\n```';
    expect(parseContexts(text, 1)).toEqual(['ctx']);
  });

  test('missing or non-string entries stay empty, extras are dropped', () => {
    expect(parseContexts('{"contexts": ["ok", null, "  "]}', 3)).toEqual(['ok', '', '']);
    expect(parseContexts('{"contexts": ["a", "b", "c"]}', 2)).toEqual(['a', 'b']);
  });

  test('garbage is null, never a throw', () => {
    expect(parseContexts('the model rambled', 2)).toBeNull();
    expect(parseContexts('', 2)).toBeNull();
  });
});

describe('enrichChunks', () => {
  beforeEach(() => {
    sendLLMRequest.mockReset();
  });

  test('one call per batch, contexts aligned with the chunks', async () => {
    sendLLMRequest.mockResolvedValue({
      answer: JSON.stringify({ contexts: ['زمینهٔ یک', 'زمینهٔ دو'] }),
    });
    const contexts = await enrichChunks({
      documentName: 'گزارش',
      chunks: ['قطعه یک', 'قطعه دو'],
      provider: 'ollama',
      model: 'x',
    });
    expect(contexts).toEqual(['زمینهٔ یک', 'زمینهٔ دو']);
    expect(sendLLMRequest).toHaveBeenCalledTimes(1);
    // The prompt names the document and lists the numbered chunks.
    const prompt = sendLLMRequest.mock.calls[0][2];
    expect(prompt).toContain('گزارش');
    expect(prompt).toContain('1.');
  });

  test('a failing model embeds the chunks without a context', async () => {
    sendLLMRequest.mockRejectedValue(new Error('no quota left'));
    const contexts = await enrichChunks({
      documentName: 'd', chunks: ['a', 'b'], provider: 'ollama', model: 'x',
    });
    expect(contexts).toEqual(['', '']);
  });

  test(`more than ${BATCH_SIZE} chunks means several calls`, async () => {
    sendLLMRequest.mockResolvedValue({ answer: JSON.stringify({ contexts: ['x'] }) });
    const many = Array.from({ length: BATCH_SIZE + 1 }, (_, i) => `c${i}`);
    await enrichChunks({ documentName: 'd', chunks: many, provider: 'ollama', model: 'x' });
    expect(sendLLMRequest).toHaveBeenCalledTimes(2);
  });
});

describe('the ingestion pipeline with enrichment on', () => {
  let tmpFile;
  let capturedEmbedInputs;
  let originalEmbed;

  beforeAll(() => {
    tmpFile = path.join(os.tmpdir(), 'docqai_enrich_' + Date.now() + '.txt');
    fs.writeFileSync(tmpFile, 'Sara joined in 2019 and leads the design guild. The office closes at 6pm.', 'utf8');
    // The repo mock returns a doc whose file exists: point it at the temp file.
    const { DocumentRepo } = require('../sqlite_repos/documents');
    DocumentRepo.getById.mockImplementation(async (id) => ({
      id, name: 'bio.txt', originalName: 'Team Handbook.txt', type: 'txt',
      filePath: tmpFile, status: 'processed',
    }));
  });

  afterAll(() => {
    fs.unlinkSync(tmpFile);
  });

  beforeEach(async () => {
    getSettings().contextualEnrichment = false;
    sendLLMRequest.mockReset();
    capturedEmbedInputs = null;
    originalEmbed = EmbeddingService.embedTexts;
    EmbeddingService.embedTexts = async (texts) => {
      capturedEmbedInputs = texts;
      return texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0]);
    };
  });

  afterEach(() => {
    EmbeddingService.embedTexts = originalEmbed;
  });

  test('off: the bare chunk is embedded and no model call happens', async () => {
    await documentService.processDocument('doc1');
    expect(sendLLMRequest).not.toHaveBeenCalled();
    expect(capturedEmbedInputs[0]).not.toContain('Team Handbook');
  });

  test('on: the context is prepended for the embedding and kept in metadata', async () => {
    getSettings().contextualEnrichment = true;
    sendLLMRequest.mockResolvedValue({
      answer: JSON.stringify({ contexts: ['A member introduction of the Team Handbook: Sara and her role.'] }),
    });
    await documentService.processDocument('doc1');

    // The embedding saw context + chunk...
    expect(capturedEmbedInputs[0]).toContain('A member introduction of the Team Handbook');
    expect(capturedEmbedInputs[0]).toContain('Sara joined in 2019');
    // ...while the stored chunk stays bare and the context lands in metadata.
    const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
    const calls = DocumentChunkRepo.insertMany.mock.calls;
    const stored = calls[calls.length - 1][0][0];
    expect(stored.content).toContain('Sara joined in 2019');
    expect(stored.content).not.toContain('A member introduction');
    expect(stored.metadata.context).toBe('A member introduction of the Team Handbook: Sara and her role.');
  });

  test('a failing model still processes the document (no context, no crash)', async () => {
    getSettings().contextualEnrichment = true;
    sendLLMRequest.mockRejectedValue(new Error('provider down'));
    await documentService.processDocument('doc1');
    expect(capturedEmbedInputs[0]).toContain('Sara joined in 2019');
    const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
    const calls = DocumentChunkRepo.insertMany.mock.calls;
    const stored = calls[calls.length - 1][0][0];
    expect(stored.metadata.context).toBeUndefined();
  });
});
