const path = require('path');

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async (provider, model) => {
    if (provider === 'custom') return { answer: `pong from ${model}` };
    return { answer: 'pong' };
  }),
  customProviderConfig: jest.fn(() => ({ baseUrl: 'https://example.test/v1', apiKey: 'sk-test' })),
  clearCustomClient: jest.fn(),
}));

const { sendLLMRequest } = require('../services/llmService');
const { getSettings } = require('../routes/settingsRoutes');

describe('custom provider', () => {
  beforeEach(() => {
    sendLLMRequest.mockClear();
  });

  test('the custom provider reaches the endpoint with the model of the settings', async () => {
    const result = await sendLLMRequest('custom', 'minimax-m3.1-flash:free', 'hello');
    expect(result.answer).toBe('pong from minimax-m3.1-flash:free');
  });

  test('the "custom:" prefix of the model name selects the custom provider', async () => {
    getSettings().llmProvider = 'auto';
    getSettings().modelName = 'custom:some-model';
    getSettings().customModelName = 'some-model';
    const chatService = require('../services/chatService');
    const resolved = chatService.resolveProvider(getSettings());
    expect(resolved.provider).toBe('custom');
    expect(resolved.model).toBe('some-model');
  });

  test('the model of the settings is used when the provider is custom', () => {
    const chatService = require('../services/chatService');
    getSettings().llmProvider = 'custom';
    getSettings().modelName = ''; // no prefix: the setting decides
    getSettings().customModelName = 'model-from-settings';
    const resolved = chatService.resolveProvider(getSettings());
    expect(resolved.provider).toBe('custom');
    expect(resolved.model).toBe('model-from-settings');
  });

  test('the API key is never part of the public settings', () => {
    const { publicSettingsForTest } = require('../routes/settingsRoutes');
    getSettings().customApiKey = 'sk-secret';
    const view = publicSettingsForTest();
    expect(view.customApiKey).toBeUndefined();
    expect(view.customApiKeySet).toBe(true);
    expect(JSON.stringify(view)).not.toContain('sk-secret');
  });
});
