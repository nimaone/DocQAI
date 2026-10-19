const { Readable } = require('stream');
const { consumeSseStream } = require('../services/llmService');

/** Build a fake SSE stream out of the given lines. */
function sseStream(lines) {
  return Readable.from(lines.map((l) => Buffer.from(l)));
}

describe('llama.cpp SSE stream', () => {
  test('emits the answer and the thinking block separately', async () => {
    const chunks = [];
    const thoughts = [];
    const stream = sseStream([
      'data: {"choices":[{"delta":{"role":"assistant","content":null}}]}\n',
      'data: {"choices":[{"delta":{"reasoning_content":"I think"}}]}\n',
      'data: {"choices":[{"delta":{"reasoning_content":" therefore"}}]}\n',
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n',
      'data: {"choices":[{"delta":{"content":" world"}}]}\n',
      'data: {"timings":{"predicted_n":2,"predicted_per_second":12.5},"usage":{"completion_tokens":2}}\n',
      'data: [DONE]\n',
    ]);

    const result = await consumeSseStream(stream, {
      onChunk: (t) => chunks.push(t),
      onReasoning: (t) => thoughts.push(t),
    });

    expect(result.content).toBe('Hello world');
    expect(result.reasoning).toBe('I think therefore');
    expect(chunks.join('')).toBe('Hello world');
    expect(thoughts.join('')).toBe('I think therefore');
    expect(result.timings.predicted_per_second).toBe(12.5);
    expect(result.usage.completion_tokens).toBe(2);
  });

  test('ignores malformed lines and keeps the rest', async () => {
    const chunks = [];
    const stream = sseStream([
      'data: not-json\n',
      ': comment\n',
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n',
      'data: [DONE]\n',
    ]);

    const result = await consumeSseStream(stream, { onChunk: (t) => chunks.push(t) });
    expect(result.content).toBe('ok');
    expect(chunks).toEqual(['ok']);
  });
});
