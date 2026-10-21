/**
 * The groundedness check inside the chat service: the verdict travels with the
 * answer and the min-confidence setting decides what is "grounded".
 */

const verificationJson = (verdict, grounded, confidence) => JSON.stringify({
  verdict, is_grounded: grounded, reasoning: 'because', confidence_score: confidence,
});

let llmAnswer = 'the model answer';
let verifierAnswer = verificationJson('SUPPORTED', true, 90);

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async (_provider, _model, message) => {
    // The verifier prompt is the one that asks for the JSON verdict.
    if (String(message).includes('fact-checker')) {
      return { answer: global.__verifierAnswer };
    }
    return { answer: global.__llmAnswer };
  }),
}));

jest.mock('../sqlite_repos/documentChunks', () => ({
  DocumentChunkRepo: {
    listByDocumentIds: jest.fn(async () => ([
      { id: 'c1', documentId: 'd1', content: 'پول در اقتصاد', chunkIndex: 0, embedding: [1, 0, 0, 0, 0, 0, 0, 0] },
    ])),
    updateEmbeddings: jest.fn(async () => undefined),
  },
}));

const { sendLLMRequest } = require('../services/llmService');
const { getSettings } = require('../routes/settingsRoutes');
const semanticCache = require('../services/semanticCache');
const chatService = require('../services/chatService');

describe('answer verification in the chat service', () => {
  beforeEach(() => {
    global.__llmAnswer = 'the model answer';
    global.__verifierAnswer = verificationJson('SUPPORTED', true, 90);
    sendLLMRequest.mockClear();
    semanticCache.clear();
    getSettings().answerVerification = true;
    getSettings().answerVerificationMinConfidence = 70;
  });

  test('a grounded answer carries the verdict', async () => {
    const result = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 's1' });
    expect(result.verification).not.toBeNull();
    expect(result.verification.grounded).toBe(true);
    expect(result.verification.confidence).toBe(90);
    expect(result.verification.verdict).toBe('SUPPORTED');
  });

  test('a low confidence means the answer is not grounded', async () => {
    global.__verifierAnswer = verificationJson('SUPPORTED', true, 40);
    const result = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 's2' });
    expect(result.verification.grounded).toBe(false);
    expect(result.verification.confidence).toBe(40);
  });

  test('the check is skipped when it is turned off', async () => {
    getSettings().answerVerification = false;
    const result = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 's3' });
    expect(result.verification).toBeNull();
  });

  test('an unparsable verdict is not reported', async () => {
    global.__verifierAnswer = 'I do not know';
    const result = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 's4' });
    expect(result.verification).toBeNull();
  });

  test('the verdict survives in the cache', async () => {
    await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 's5' });
    const second = await chatService.generateResponse('پول چیست؟', ['d1'], true, [], { cacheScope: 's5' });
    expect(second.cached).toBe(true);
    expect(second.verification).not.toBeNull();
    expect(second.verification.confidence).toBe(90);
  });
});
