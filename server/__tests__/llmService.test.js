const { parseThinking } = require('../services/llmService');

describe('parseThinking', () => {
  test('keeps ordinary prose intact (regression: corrupted thinking tags)', () => {
    const content = 'The deployment is centralized and the vectors are quantized.';
    const { answer, reasoning } = parseThinking(content);
    expect(answer).toBe(content);
    expect(reasoning).toBeUndefined();
  });

  test('splits a <think> block into reasoning and answer', () => {
    const { answer, reasoning } = parseThinking('<think>internal</think>The answer.');
    expect(reasoning).toBe('internal');
    expect(answer).toBe('The answer.');
  });

  test('splits a <thinking> block into reasoning and answer', () => {
    const { answer, reasoning } = parseThinking('<thinking>internal</thinking>The answer.');
    expect(reasoning).toBe('internal');
    expect(answer).toBe('The answer.');
  });

  test('handles a closing tag without an opening one', () => {
    const { answer, reasoning } = parseThinking('internal</think>The answer.');
    expect(reasoning).toBe('internal');
    expect(answer).toBe('The answer.');
  });

  test('handles an unterminated opening tag', () => {
    const { answer, reasoning } = parseThinking('<think>The answer.');
    expect(reasoning).toBeUndefined();
    expect(answer).toBe('The answer.');
  });

  test('returns plain content when no tag is present', () => {
    const { answer, reasoning } = parseThinking('  plain answer  ');
    expect(answer).toBe('plain answer');
    expect(reasoning).toBeUndefined();
  });
});
