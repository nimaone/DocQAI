jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async () => ({
    answer: '{"requires_decomposition": false, "reasoning": "single need", "resolved_query": "What is the revenue?", "sub_queries": ["What is the revenue?"]}',
  })),
}));

const { sendLLMRequest } = require('../services/llmService');
const { decomposeQuery, parseDecomposition } = require('../services/queryDecomposer');

describe('query decomposition', () => {
  beforeEach(() => {
    sendLLMRequest.mockClear();
  });

  test('a simple question is not decomposed', async () => {
    const result = await decomposeQuery({
      question: 'What is the revenue?',
      history: [],
      provider: 'ollama',
      model: 'test',
    });
    expect(result.requiresDecomposition).toBe(false);
    expect(result.subQueries).toEqual(['What is the revenue?']);
    expect(result.resolvedQuery).toBe('What is the revenue?');
  });

  test('a comparative question is split into sub-questions', async () => {
    sendLLMRequest.mockImplementationOnce(async () => ({
      answer: '{"requires_decomposition": true, "reasoning": "two years", "resolved_query": "How did the 2024 revenue compare with 2023?", "sub_queries": ["What was the revenue in 2024?", "What was the revenue in 2023?"]}',
    }));
    const result = await decomposeQuery({
      question: 'How did the 2024 revenue compare with 2023?',
      history: [],
      provider: 'ollama',
      model: 'test',
    });
    expect(result.requiresDecomposition).toBe(true);
    expect(result.subQueries).toHaveLength(2);
    expect(result.subQueries[0]).toContain('2024');
  });

  test('the prompt carries the question and the last turns', async () => {
    await decomposeQuery({
      question: 'and its cost?',
      history: [
        { type: 'user', content: 'What is a vector database?' },
        { type: 'assistant', content: 'A database of vectors.' },
        { type: 'user', content: 'How does it scale?' },
      ],
      provider: 'ollama',
      model: 'test',
    });
    const prompt = sendLLMRequest.mock.calls[0][2];
    expect(prompt).toContain('and its cost?');
    expect(prompt).toContain('What is a vector database?');
    // The assistant turn is not part of the history of the query.
    expect(prompt).not.toContain('A database of vectors.');
  });

  test('duplicate sub-questions are removed and the list is capped', async () => {
    const many = Array.from({ length: 15 }, (_, i) => `"sub ${i}"`).join(',');
    sendLLMRequest.mockImplementationOnce(async () => ({
      answer: `{"requires_decomposition": true, "resolved_query": "q", "sub_queries": [${many}, "sub 0"]}`,
    }));
    const result = await decomposeQuery({ question: 'q', history: [], provider: 'ollama', model: 'test' });
    expect(result.subQueries.length).toBeLessThanOrEqual(10);
    expect(new Set(result.subQueries).size).toBe(result.subQueries.length);
  });

  test('a failing model call falls back to the question', async () => {
    sendLLMRequest.mockImplementationOnce(async () => { throw new Error('model down'); });
    const result = await decomposeQuery({ question: 'q', history: [], provider: 'ollama', model: 'test' });
    expect(result.subQueries).toEqual(['q']);
    expect(result.requiresDecomposition).toBe(false);
  });

  test('an unparsable answer falls back to the question', async () => {
    sendLLMRequest.mockImplementationOnce(async () => ({ answer: 'no json here' }));
    const result = await decomposeQuery({ question: 'q', history: [], provider: 'ollama', model: 'test' });
    expect(result.subQueries).toEqual(['q']);
  });

  describe('parseDecomposition', () => {
    test('reads a JSON inside a code fence', () => {
      const parsed = parseDecomposition('```json\n{"requires_decomposition": true, "sub_queries": ["a"]}\n```');
      expect(parsed.requires_decomposition).toBe(true);
      expect(parsed.sub_queries).toEqual(['a']);
    });

    test('reads a JSON with text around it', () => {
      const parsed = parseDecomposition('Sure:\n{"requires_decomposition": false, "sub_queries": ["a"]}\nDone');
      expect(parsed.sub_queries).toEqual(['a']);
    });

    test('garbage returns null', () => {
      expect(parseDecomposition('nothing')).toBeNull();
      expect(parseDecomposition(null)).toBeNull();
    });
  });
});
