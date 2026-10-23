/**
 * The llama.cpp server routes: connection tests, the models it serves and the
 * runtime model switching (router load/unload, bundled-server restart).
 *
 * Mounted by settingsRoutes under /api/settings/llamacpp.
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const llamaCppService = require('../services/llamaCppService');
const llamaServerManager = require('../services/llamaServerManager');
const settingsStore = require('../services/settingsStore');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');

// Test connectivity to an external llama.cpp server (UI button).
router.post('/test', authenticate, async (req, res) => {
  try {
    const url = (req.body || {}).url;
    const result = await llamaCppService.checkConnection(url);
    res.json({ success: true, ...result });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp connection test failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach llama.cpp server' });
  }
});

// List models served by a llama.cpp server (the configured one, or ?url=...).
router.get('/models', authenticate, async (req, res) => {
  try {
    const url = (req.query && req.query.url) || '';
    const [props, models] = await Promise.all([
      llamaCppService.getProps(url),
      llamaCppService.listServerModels(url),
    ]);
    res.json({
      success: true,
      base: url ? String(url).replace(/\/+$/, '') : llamaCppService.baseUrl(),
      router: !!props && props.role === 'router',
      maxInstances: props && typeof props.max_instances === 'number' ? props.max_instances : null,
      models,
    });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp models fetch failed');
    res.status(502).json({ success: false, message: error.message || 'Could not reach llama.cpp server', models: [] });
  }
});

// Status of the bundled and the external llama.cpp server.
router.get('/status', authenticate, async (req, res) => {
  const bundled = llamaServerManager.status();
  const external = { base: llamaCppService.baseUrl(), reachable: false, router: false, maxInstances: null };
  try {
    const props = await llamaCppService.getProps();
    external.reachable = !!props;
    external.router = !!props && props.role === 'router';
    external.maxInstances = props && typeof props.max_instances === 'number' ? props.max_instances : null;
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp status probe failed');
  }
  res.json({ success: true, bundled, external });
});

/**
 * Unload every model of a router server except the one we are about to load.
 * Only one model stays in the RAM: switching is a single click.
 */
async function freeRouterMemory(base, keep) {
  let models = [];
  try {
    models = await llamaCppService.listServerModels(base);
  } catch (error) {
    log.warn({ err: error.message }, 'Could not read the model list of the llama.cpp server');
    return;
  }
  for (const m of models) {
    if (!['loaded', 'loading'].includes(m.loadState) || m.name === keep) continue;
    try {
      await llamaCppService.unloadModel(m.name, base);
      log.info({ model: m.name }, 'Unloaded the previous llama.cpp model from memory');
      await waitUntilUnloaded(base, m.name);
    } catch (error) {
      log.warn({ err: error.message, model: m.name }, 'Could not unload the previous llama.cpp model');
    }
  }
}

/**
 * The router stops an instance in the background: wait until the model is
 * really gone, otherwise the next load is refused (no free slot).
 */
async function waitUntilUnloaded(base, model, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const models = await llamaCppService.listServerModels(base).catch(() => []);
    const entry = models.find((m) => m.name === model);
    if (!entry || !['loaded', 'loading'].includes(entry.loadState)) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  log.warn({ model }, 'The llama.cpp server still reports the model as loaded');
  return false;
}

/** Make a llama.cpp model the active chat model. */
async function activateLlamaCppModel(model) {
  settingsStore.updateSettings({ llamaCppModel: model, modelName: `llamacpp:${model}`, llmProvider: 'llamacpp' });
  await settingsStore.saveSettingsToDb();
  return settingsStore.publicSettings();
}

// Load a model into the memory of a router server (llama.cpp "models/load").
router.post('/load-model', authenticate, async (req, res) => {
  try {
    const { model, url } = req.body || {};
    if (!model || typeof model !== 'string' || !model.trim()) {
      return res.status(400).json({ success: false, message: 'model is required' });
    }
    const name = model.trim();
    if (!(await llamaCppService.isRouter(url))) {
      return res.status(400).json({
        success: false,
        message: 'The server serves a single model. Restart it with another model to switch.',
      });
    }
    // Only one model stays in the memory of the server.
    await freeRouterMemory(url, name);
    await llamaCppService.loadModel(name, url);
    const updated = await activateLlamaCppModel(name);
    return res.json({ success: true, model: name, settings: updated });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp model load failed');
    return res.status(502).json({ success: false, message: error.message || 'Could not load the model' });
  }
});

// Unload a model from the memory of a router server (llama.cpp "models/unload").
router.post('/unload-model', authenticate, async (req, res) => {
  try {
    const { model, url } = req.body || {};
    if (!model || typeof model !== 'string' || !model.trim()) {
      return res.status(400).json({ success: false, message: 'model is required' });
    }
    const name = model.trim();
    if (!(await llamaCppService.isRouter(url))) {
      return res.status(400).json({
        success: false,
        message: 'The server serves a single model and cannot unload it.',
      });
    }
    await llamaCppService.unloadModel(name, url);
    return res.json({ success: true, model: name });
  } catch (error) {
    log.warn({ err: error.message }, 'llama.cpp model unload failed');
    return res.status(502).json({ success: false, message: error.message || 'Could not unload the model' });
  }
});

const sameServer = (a, b) => {
  const norm = (u) => String(u || '').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
};

/**
 * Switch the active model.
 * - A router server loads the model on demand (the previous one leaves RAM).
 * - The bundled server that the app manages is restarted with the new model.
 * - A single-model external server cannot be switched from here.
 */
router.post('/switch-model', authenticate, async (req, res) => {
  try {
    const { model, url } = req.body || {};
    if (!model || typeof model !== 'string' || !model.trim()) {
      return res.status(400).json({ success: false, message: 'model is required' });
    }
    const name = model.trim();
    const target = String(url || llamaCppService.baseUrl()).replace(/\/+$/, '');

    // 1) Router server: load on demand, no restart, the old model leaves RAM.
    if (await llamaCppService.isRouter(target)) {
      // Only one model stays in the memory of the server.
      await freeRouterMemory(target, name);
      await llamaCppService.loadModel(name, target);
      const updated = await activateLlamaCppModel(name);
      return res.json({ success: true, mode: 'router', model: name, settings: updated });
    }

    // 2) The bundled server the app manages: restart it with the new model.
    const bundled = llamaServerManager.status();
    const isPath = /\.gguf$/i.test(name) || /[\\/]/.test(name);
    if (!bundled.reusedExternal && isPath && sameServer(target, bundled.url)) {
      const result = await llamaServerManager.switchModel(name);
      const updated = await activateLlamaCppModel(path.basename(name).replace(/\.gguf$/i, ''));
      return res.json({ success: true, mode: 'bundled', model: name, result, settings: updated });
    }

    // 3) Single-model external server: nothing we can do from here.
    return res.status(400).json({
      success: false,
      message: 'This llama.cpp server serves a single model. Restart it with another model, or start it with --models-dir / --models-preset to switch models at runtime.',
    });
  } catch (error) {
    log.error({ err: error.message }, 'Failed to switch the llama.cpp model');
    return res.status(500).json({ success: false, message: error.message || 'Could not switch the model' });
  }
});

// Switch the bundled llama.cpp server to a different model at runtime.
router.post('/switch-bundled-model', authenticate, async (req, res) => {
  try {
    const modelPath = (req.body || {}).modelPath;
    if (typeof modelPath !== 'string' || !modelPath.trim()) {
      return res.status(400).json({ success: false, message: 'modelPath is required' });
    }
    const result = await llamaServerManager.switchModel(modelPath);
    const updated = await activateLlamaCppModel(path.basename(modelPath).replace(/\.gguf$/i, ''));
    res.json({ success: true, ...result, model: path.basename(modelPath), settings: updated });
  } catch (error) {
    log.error({ err: error.message }, 'Failed to switch bundled llama.cpp model');
    res.status(500).json({ success: false, message: error.message || 'Could not switch model' });
  }
});

module.exports = router;
