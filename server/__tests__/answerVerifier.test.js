jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async () => ({
    answer: '{"verdict": "SUPPORTED", "is_grounded": true, "reasoning": "The context says so.", "confidence_score": 90}',
  })),
}));

const { sendLLMRequest } = require('../services/llmService');
const { verifyAnswer, parseVerification } = require('../services/answerVerifier');

describe('answer verification', () => {
  beforeEach(() => {
    sendLLMRequest.mockClear();
  });

  test('reads a plain JSON answer', async () => {
    const result = await verifyAnswer({
      question: 'What color is the sky?',
      context: 'The sky appears blue during the day.',
      answer: 'The sky is blue during the day.',
      provider: 'ollama',
      model: 'test',
    });
    expect(result).not.toBeNull();
    expect(result.verdict).toBe('SUPPORTED');
    expect(result.grounded).toBe(true);
    expect(result.confidence).toBe(90);
    expect(result.reasoning).toBe('The context says so.');
  });

  test('the prompt carries the question, the context and the answer', async () => {
    await verifyAnswer({
      question: 'Q?', context: 'CTX', answer: 'ANS', provider: 'ollama', model: 'test',
    });
    const prompt = sendLLMRequest.mock.calls[0][2];
    expect(prompt).toContain('"Q?"');
    expect(prompt).toContain('CTX');
    expect(prompt).toContain('ANS');
  });

  test('the context is clamped', async () => {
    await verifyAnswer({
      question: 'Q?', context: 'x'.repeat(9000), answer: 'ANS', provider: 'ollama', model: 'test',
    });
    const prompt = sendLLMRequest.mock.calls[0][2];
    expect(prompt.length).toBeLessThan(9000);
  });

  describe('parseVerification', () => {
    test('accepts a JSON inside a code fence', () => {
      const parsed = parseVerification('```json\n{"verdict":"SUPPORTED","is_grounded":true,"reasoning":"ok","confidence_score":80}\n```');
      expect(parsed.verdict).toBe('SUPPORTED');
      expect(parsed.confidence).toBe(80);
    });

    test('accepts JSON with text around it', () => {
      const parsed = parseVerification('Here is the result:\n{"verdict":"NOT_SUPPORTED","is_grounded":false,"reasoning":"nope","confidence_score":75}\nDone.');
      expect(parsed.verdict).toBe('NOT_SUPPORTED');
      expect(parsed.grounded).toBe(false);
      expect(parsed.confidence).toBe(75);
    });

    test('a zero confidence is a parse failure, not a verdict', () => {
      expect(parseVerification('{"verdict":"NOT_SUPPORTED","is_grounded":false,"reasoning":"Failed async parse","confidence_score":0}')).toBeNull();
    });

    test('garbage returns null', () => {
      expect(parseVerification('I cannot verify this')).toBeNull();
      expect(parseVerification('')).toBeNull();
      expect(parseVerification(null)).toBeNull();
    });

    test('an unknown verdict becomes NOT_SUPPORTED', () => {
      const parsed = parseVerification('{"verdict":"MAYBE","is_grounded":true,"reasoning":"?","confidence_score":60}');
      expect(parsed.verdict).toBe('NOT_SUPPORTED');
    });

    test('the confidence is clamped to 0..100', () => {
      expect(parseVerification('{"verdict":"SUPPORTED","confidence_score":150}').confidence).toBe(100);
      // A confidence of zero means the model did not judge anything.
      expect(parseVerification('{"verdict":"SUPPORTED","confidence_score":-5}')).toBeNull();
    });
  });

  test('a failing model call does not throw', async () => {
    sendLLMRequest.mockImplementationOnce(async () => { throw new Error('model down'); });
    const result = await verifyAnswer({
      question: 'Q?', context: 'C', answer: 'A', provider: 'ollama', model: 'test',
    });
    expect(result).toBeNull();
  });
});
