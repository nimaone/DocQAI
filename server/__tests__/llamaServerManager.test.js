const { buildPreset, presetId } = require('../services/llamaServerManager');

describe('llama.cpp models preset', () => {
  test('the model id is the file name without its extension', () => {
    expect(presetId('J:\\models\\Qwen3-4B-Thinking-Q8_0.gguf')).toBe('Qwen3-4B-Thinking-Q8_0');
    expect(presetId('C:/models/nanbeige.gguf')).toBe('nanbeige');
  });

  test('every model gets its own section with the model path', () => {
    const ini = buildPreset([
      { path: 'C:/models/first.gguf' },
      { path: 'D:/models/second.gguf' },
    ]);
    expect(ini).toContain('[first]');
    expect(ini).toContain('model = C:/models/first.gguf');
    expect(ini).toContain('[second]');
    expect(ini).toContain('model = D:/models/second.gguf');
  });

  test('models without a path are skipped', () => {
    expect(buildPreset([{ path: '' }, {}])).toBe('');
  });
});
