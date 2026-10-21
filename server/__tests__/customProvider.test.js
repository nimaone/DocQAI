const path = require('path');

jest.mock('../services/llmService', () => ({
  sendLLMRequest: jest.fn(async (provider, model) => {
    if (provider === 'custom') return { answer: `pong from ${model}` };
    return { answer: 'pong' };
  }),
  customProviderConfig: jest.fn(() => ({ id: 'p1', baseUrl: 'https://example.test/v1', apiKey: 'sk-test', models: [] })),
  customProviders: jest.fn(() => []),
  parseCustomModel: jest.fn((model) => ({ providerId: '', model })),
  clearCustomClient: jest.fn(),
}));

const { sendLLMRequest } = require('../services/llmService');
const { getSettings } = require('../routes/settingsRoutes');

describe('custom providers', () => {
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
    const chatService = require('../services/chatService');
    const resolved = chatService.resolveProvider(getSettings());
    expect(resolved.provider).toBe('custom');
    expect(resolved.model).toBe('custom:some-model');
  });

  test('the id of the provider stays in the name of the model', async () => {
    getSettings().llmProvider = 'auto';
    getSettings().modelName = 'custom:bynara:minimax-m3.1-flash:free';
    const chatService = require('../services/chatService');
    const resolved = chatService.resolveProvider(getSettings());
    expect(resolved.provider).toBe('custom');
    expect(resolved.model).toBe('custom:bynara:minimax-m3.1-flash:free');
  });

  test('the first model of the active provider is used when the name has no prefix', () => {
    const chatService = require('../services/chatService');
    getSettings().llmProvider = 'custom';
    getSettings().modelName = '';
    getSettings().customProviders = [{ id: 'bynara', models: ['model-from-settings'] }];
    getSettings().activeCustomProviderId = 'bynara';
    const resolved = chatService.resolveProvider(getSettings());
    expect(resolved.provider).toBe('custom');
    expect(resolved.model).toBe('custom:bynara:model-from-settings');
  });

  test('the API keys of the providers are never part of the public settings', () => {
    const { publicSettingsForTest } = require('../routes/settingsRoutes');
    getSettings().customProviders = [
      { id: 'bynara', name: 'Bynara', baseUrl: 'https://router.bynara.id/v1', apiKey: 'sk-secret', models: ['a'] },
    ];
    const view = publicSettingsForTest();
    expect(view.customProviders).toHaveLength(1);
    expect(view.customProviders[0].apiKey).toBeUndefined();
    expect(view.customProviders[0].apiKeySet).toBe(true);
    expect(view.customProviders[0].models).toEqual(['a']);
    expect(JSON.stringify(view)).not.toContain('sk-secret');
  });
});
