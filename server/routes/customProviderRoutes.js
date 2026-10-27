/**
 * The custom providers: a list of endpoints, each with its own key and its
 * own list of models. The keys stay on the server.
 *
 * Mounted by settingsRoutes under /api/settings/custom-providers.
 */

const express = require('express');
const router = express.Router();
const settingsStore = require('../services/settingsStore');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');

router.get('/', authenticate, (req, res) => {
  res.json({ success: true, providers: settingsStore.publicCustomProviders(), activeProviderId: settingsStore.getSettings().activeCustomProviderId || '' });
});

/** Add a provider. The id is generated when it is not given. */
router.post('/', authenticate, async (req, res) => {
  const body = req.body || {};
  const baseUrl = String(body.baseUrl || '').trim();
  if (!baseUrl) {
    return res.status(400).json({ success: false, message: 'baseUrl is required' });
  }
  if (!/^https?:\/\/.+/i.test(baseUrl)) {
    return res.status(400).json({ success: false, message: 'baseUrl must start with http:// or https://' });
  }
  const apiKey = String(body.apiKey || '').trim();
  if (!apiKey) {
    return res.status(400).json({ success: false, message: 'apiKey is required' });
  }
  const settings = settingsStore.getSettings();
  const providers = settings.customProviders || [];
  let id;
  if (String(body.id || '').trim()) {
    id = String(body.id).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    // An explicit id is a wish, not a suggestion: a collision stays an error.
    if (providers.some(p => p.id === id)) {
      return res.status(409).json({ success: false, message: `A provider with the id "${id}" already exists` });
    }
  } else {
    // A generated id must be free: the naive `custom-${length + 1}` collided
    // after every remove + add.
    const base = `custom-${providers.length + 1}`;
    id = base;
    for (let n = 2; providers.some(p => p.id === id); n += 1) id = `${base}-${n}`;
  }
  const provider = {
    id,
    name: String(body.name || '').trim() || id,
    baseUrl,
    apiKey,
    models: Array.isArray(body.models) ? body.models.filter(m => typeof m === 'string') : [],
  };
  settings.customProviders = [...(settings.customProviders || []), provider];
  if (!settings.activeCustomProviderId) settings.activeCustomProviderId = id;
  await settingsStore.saveSettingsToDb();
  res.json({ success: true, providers: settingsStore.publicCustomProviders(), activeProviderId: settings.activeCustomProviderId });
});

/** Update a provider: its name, its address, its key and its list of models. */
router.put('/:id', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const settings = settingsStore.getSettings();
  const providers = settings.customProviders || [];
  const provider = providers.find(p => p.id === id);
  if (!provider) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  const body = req.body || {};
  if (body.name !== undefined) provider.name = String(body.name).trim() || provider.id;
  if (body.baseUrl !== undefined) {
    const baseUrl = String(body.baseUrl).trim();
    // The same rule as POST: a provider without an address only fails later,
    // at the first chat request.
    if (!baseUrl) {
      return res.status(400).json({ success: false, message: 'baseUrl is required' });
    }
    if (!/^https?:\/\/.+/i.test(baseUrl)) {
      return res.status(400).json({ success: false, message: 'baseUrl must start with http:// or https://' });
    }
    provider.baseUrl = baseUrl;
  }
  // An empty key keeps the stored one: the browser never receives it.
  if (body.apiKey !== undefined && String(body.apiKey).trim()) provider.apiKey = String(body.apiKey).trim();
  if (body.models !== undefined) {
    if (!Array.isArray(body.models) || body.models.some(m => typeof m !== 'string')) {
      return res.status(400).json({ success: false, message: 'models must be an array of strings' });
    }
    provider.models = Array.from(new Set(body.models.map(m => m.trim()).filter(Boolean)));
  }
  await settingsStore.saveSettingsToDb();
  res.json({ success: true, providers: settingsStore.publicCustomProviders(), activeProviderId: settings.activeCustomProviderId });
});

/** Remove a provider. */
router.delete('/:id', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const settings = settingsStore.getSettings();
  const providers = settings.customProviders || [];
  if (!providers.some(p => p.id === id)) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  settings.customProviders = providers.filter(p => p.id !== id);
  if (settings.activeCustomProviderId === id) {
    settings.activeCustomProviderId = settings.customProviders.length ? settings.customProviders[0].id : '';
  }
  await settingsStore.saveSettingsToDb();
  res.json({ success: true, providers: settingsStore.publicCustomProviders(), activeProviderId: settings.activeCustomProviderId });
});

/** The models a provider serves: the cheapest way to know that it works. */
router.post('/:id/test', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const provider = (settingsStore.getSettings().customProviders || []).find(p => p.id === id);
  if (!provider) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  try {
    const OpenAI = require('openai');
    const { proxyAgentOptions } = require('../services/llmService');
    const client = new OpenAI({ apiKey: provider.apiKey, baseURL: provider.baseUrl, ...proxyAgentOptions() });
    const models = await client.models.list();
    const ids = (models && models.data ? models.data : []).map(m => m.id).filter(Boolean);
    res.json({ success: true, baseUrl: provider.baseUrl, models: ids, added: provider.models || [] });
  } catch (error) {
    log.warn({ err: error.message }, 'Custom provider test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach the provider' });
  }
});

/** Test an address and a key that are not stored yet (before adding the provider). */
router.post('/test', authenticate, async (req, res) => {
  const body = req.body || {};
  const baseUrl = String(body.baseUrl || '').trim();
  const apiKey = String(body.apiKey || '').trim();
  if (!baseUrl) return res.status(400).json({ success: false, message: 'baseUrl is required' });
  if (!apiKey) return res.status(400).json({ success: false, message: 'apiKey is required' });
  try {
    const OpenAI = require('openai');
    const { proxyAgentOptions } = require('../services/llmService');
    const client = new OpenAI({ apiKey, baseURL: baseUrl, ...proxyAgentOptions() });
    const models = await client.models.list();
    const ids = (models && models.data ? models.data : []).map(m => m.id).filter(Boolean);
    res.json({ success: true, baseUrl, models: ids });
  } catch (error) {
    log.warn({ err: error.message }, 'Custom provider test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach the provider' });
  }
});

/**
 * Activate a model of a custom provider: it becomes the model of the chat.
 * The name of the model carries the id of the provider, so the model of every
 * provider can be used at the same time.
 */
router.post('/:id/activate', authenticate, async (req, res) => {
  const id = String(req.params.id || '');
  const model = String((req.body || {}).model || '').trim();
  const settings = settingsStore.getSettings();
  const provider = (settings.customProviders || []).find(p => p.id === id);
  if (!provider) {
    return res.status(404).json({ success: false, message: 'Provider not found' });
  }
  if (!model) {
    return res.status(400).json({ success: false, message: 'model is required' });
  }
  settings.activeCustomProviderId = id;
  settings.modelName = `custom:${id}:${model}`;
  settings.llmProvider = 'custom';
  await settingsStore.saveSettingsToDb();
  res.json({ success: true, modelName: settings.modelName, activeProviderId: id });
});

module.exports = router;
