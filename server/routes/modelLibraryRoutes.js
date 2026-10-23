/**
 * The model library: the GGUF files the user added (managed by modelCatalog)
 * plus whatever Ollama and a llama.cpp server happen to serve.
 *
 * Mounted by settingsRoutes under /api/settings/models.
 */

const express = require('express');
const router = express.Router();
const ollamaService = require('../services/ollamaService');
const llamaCppService = require('../services/llamaCppService');
const llamaServerManager = require('../services/llamaServerManager');
const modelCatalog = require('../services/modelCatalog');
const settingsStore = require('../services/settingsStore');
const { authenticate } = require('../middleware/auth');
const { log } = require('../middleware/security');

/** Same file, different separators: Windows accepts both. */
const samePath = (a, b) =>
  String(a || '').replace(/\//g, '\\').trim().toLowerCase() ===
  String(b || '').replace(/\//g, '\\').trim().toLowerCase();

/** Models the user added to the library (plus Ollama, when it happens to run). */
router.get('/', authenticate, async (req, res) => {
  try {
    const localModels = (await modelCatalog.listModels()).map((m) => ({
      // `name` remains the value the settings store (the full path) so existing
      // selections keep working; the UI renders `displayName`.
      name: m.path,
      path: m.path,
      id: m.id,
      displayName: m.displayName,
      fileName: m.fileName,
      provider: 'local',
      kind: m.kind,
      supportsThinking: m.supportsThinking ?? null,
      size: m.size,
      sizeBytes: m.sizeBytes,
      quantization: m.quantization,
      parameterLabel: m.parameterLabel,
      contextLength: m.contextLength,
      architecture: m.architecture,
      source: m.source,
      status: m.exists ? 'available' : 'missing',
      description: 'In-process GGUF model (no external service)',
    }));

    let ollamaModels = [];
    try {
      ollamaModels = (await ollamaService.getAvailableModels()).map(m => ({ ...m, provider: 'ollama', kind: 'chat' }));
    } catch (error) {
      log.warn({ err: error.message }, 'Ollama not reachable, listing local models only');
    }

    let llamaCppModels = [];
    try {
      llamaCppModels = await llamaCppService.getAvailableModels();
    } catch (error) {
      log.warn({ err: error.message }, 'llama.cpp server not reachable, skipping remote models');
    }

    res.json({ models: [...localModels, ...llamaCppModels, ...ollamaModels] });
  } catch (error) {
    log.error({ err: error.message }, 'Error fetching models');
    res.json({ models: [] });
  }
});

// Inspect ONE folder and report the GGUF model(s) inside it.
router.post('/discover', authenticate, async (req, res) => {
  try {
    const folderPath = (req.body || {}).folderPath;
    if (typeof folderPath !== 'string' || !folderPath.trim()) {
      return res.status(400).json({ success: false, code: 'EMPTY', message: 'folderPath is required' });
    }
    const result = await modelCatalog.discover(folderPath);
    if (!result.ok) {
      return res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({ success: false, code: result.code, message: result.message });
    }
    return res.json({ success: true, folder: result.folder, depth: result.depth, candidates: result.candidates });
  } catch (error) {
    log.error({ err: error.message }, 'Error discovering models');
    return res.status(500).json({ success: false, message: error.message || 'Could not scan that folder' });
  }
});

// Add a single model to the library.
router.post('/', authenticate, async (req, res) => {
  try {
    const modelPath = (req.body || {}).path;
    if (!modelPath || typeof modelPath !== 'string' || !modelPath.trim()) {
      return res.status(400).json({ success: false, code: 'EMPTY', message: 'path is required' });
    }
    const result = await modelCatalog.addModel(modelPath);
    if (!result.ok) {
      return res.status(result.code === 'NOT_FOUND' ? 404 : 400).json({ success: false, code: result.code, message: result.message });
    }
    // The bundled llama.cpp server serves the library — pick the new model up.
    await llamaServerManager.refreshPreset().catch(() => []);
    return res.status(201).json({ success: true, model: result.model });
  } catch (error) {
    log.error({ err: error.message }, 'Error adding model');
    return res.status(500).json({ success: false, message: error.message || 'Could not add that model' });
  }
});

// Remove a model from the library. The file itself is never touched.
router.delete('/:id', authenticate, async (req, res) => {
  try {
    const result = await modelCatalog.removeModel(req.params.id);
    if (!result.ok) {
      return res.status(404).json({ success: false, message: result.message });
    }
    const settings = settingsStore.getSettings();
    const removedPath = result.model.path;
    let changed = false;
    if (samePath(settings.modelName, removedPath)) {
      const remaining = (await modelCatalog.listModels()).filter(m => m.kind === 'chat' && m.exists);
      settings.modelName = remaining.length ? remaining[0].path : '';
      changed = true;
    }
    if (samePath(settings.embeddingModel, removedPath)) {
      const remaining = (await modelCatalog.listModels()).filter(m => m.kind === 'embed' && m.exists);
      settings.embeddingModel = remaining.length ? remaining[0].path : '';
      changed = true;
    }
    if (changed) await settingsStore.saveSettingsToDb();
    // Keep the bundled llama.cpp server in sync with the library.
    await llamaServerManager.refreshPreset().catch(() => []);
    return res.json({ success: true, removed: removedPath, settings: settingsStore.publicSettings() });
  } catch (error) {
    log.error({ err: error.message }, 'Error removing model');
    return res.status(500).json({ success: false, message: error.message || 'Could not remove that model' });
  }
});

module.exports = router;
module.exports.samePath = samePath;
