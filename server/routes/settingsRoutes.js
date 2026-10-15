const express = require('express');
const router = express.Router();
const ollamaService = require('../services/ollamaService');

// In-memory settings for now; could be persisted later
let settings = {
  modelName: 'llama2-7b',
  llmProvider: 'auto', // 'auto' | 'ollama' | 'openai' | 'anthropic'
  embeddingModel: 'sentence-transformers/all-MiniLM-L6-v2',
  chunkSize: 1000,
  chunkOverlap: 200,
  maxRetrievalResults: 5,
  similarityThreshold: 0.7,
  responseMaxLength: 2000,
  temperature: 0.7,
  enableStreaming: true,
  enableCaching: true,
  storageLocation: 'data'
};

// Range/type validation for known settings keys. Returns error message or null.
function validateSetting(key, value) {
  switch (key) {
    case 'temperature': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2) {
        return 'temperature must be a number between 0 and 2';
      }
      return null;
    }
    case 'maxRetrievalResults': {
      if (!Number.isInteger(value) || value < 1 || value > 20) {
        return 'maxRetrievalResults must be an integer between 1 and 20';
      }
      return null;
    }
    case 'similarityThreshold': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        return 'similarityThreshold must be a number between 0 and 1';
      }
      return null;
    }
    case 'responseMaxLength': {
      if (!Number.isInteger(value) || value < 100 || value > 16000) {
        return 'responseMaxLength must be an integer between 100 and 16000';
      }
      return null;
    }
    case 'chunkSize': {
      if (!Number.isInteger(value) || value < 100 || value > 8000) {
        return 'chunkSize must be an integer between 100 and 8000';
      }
      return null;
    }
    case 'chunkOverlap': {
      if (!Number.isInteger(value) || value < 0 || value > 2000) {
        return 'chunkOverlap must be an integer between 0 and 2000';
      }
      return null;
    }
    case 'llmProvider': {
      if (typeof value !== 'string' || !['auto', 'ollama', 'openai', 'anthropic'].includes(value.toLowerCase())) {
        return "llmProvider must be one of 'auto', 'ollama', 'openai', 'anthropic'";
      }
      return null;
    }
    case 'modelName': {
      if (typeof value !== 'string' || value.trim().length === 0) {
        return 'modelName must be a non-empty string';
      }
      return null;
    }
    default:
      return null;
  }
}

// Export settings getter
const getSettings = () => settings;

router.get('/', (req, res) => {
  res.json({ settings });
});

router.put('/', (req, res) => {
  try {
    const body = req.body || {};
    const incoming = body.settings;
    if (typeof incoming !== 'object' || Array.isArray(incoming) || incoming === null) {
      return res.status(400).json({ success: false, message: 'Invalid settings payload' });
    }
    for (const [key, value] of Object.entries(incoming)) {
      if (!(key in settings)) {
        return res.status(400).json({ success: false, message: `Unknown setting: ${key}` });
      }
      const current = settings[key];
      if (current !== null && current !== undefined && typeof current !== typeof value) {
        return res.status(400).json({ success: false, message: `Invalid type for ${key}. Expected ${typeof current}` });
      }
      const err = validateSetting(key, value);
      if (err) {
        return res.status(400).json({ success: false, message: err });
      }
    }
    settings = { ...settings, ...incoming };
    res.json({ success: true, message: 'Settings updated successfully' });
  } catch (e) {
    res.status(400).json({ success: false, message: 'Invalid settings payload' });
  }
});

// Update a single setting value by key
router.patch('/:key', (req, res) => {
  try {
    const key = req.params.key;
    if (!(key in settings)) {
      return res.status(404).json({ success: false, message: 'Setting not found' });
    }
    const { value } = req.body || {};
    if (value === undefined) {
      return res.status(400).json({ success: false, message: 'Missing value in request body' });
    }
    // Optional: basic type check to avoid accidental type change
    const current = settings[key];
    if (current !== null && current !== undefined && typeof current !== typeof value) {
      return res.status(400).json({ success: false, message: `Invalid type for ${key}. Expected ${typeof current}` });
    }
    const err = validateSetting(key, value);
    if (err) {
      return res.status(400).json({ success: false, message: err });
    }
    settings = { ...settings, [key]: value };
    return res.json({ success: true, message: 'Setting updated', settings });
  } catch (e) {
    return res.status(400).json({ success: false, message: 'Invalid request' });
  }
});

router.get('/models', async (req, res) => {
  try {
    // Get models from Ollama service
    const models = await ollamaService.getAvailableModels();
    
    // If no models found, return empty array
    if (!models || models.length === 0) {
      return res.json({ models: [] });
    }
    
    // Return all models as they are, without filtering
    // The frontend will handle the filtering
    res.json({ models });
  } catch (error) {
    console.error('Error fetching models:', error.message);
    // Fallback to hardcoded models if Ollama is not accessible
    res.json({
      models: [
        { name: 'llama2-7b', size: '3.8GB', status: 'available', description: 'Llama 2 7B parameter model for general text generation' },
        { name: 'llama2-13b', size: '7.3GB', status: 'not_downloaded', description: 'Llama 2 13B parameter model with improved performance' },
        { name: 'mistral-7b', size: '4.1GB', status: 'available', description: 'Mistral 7B model optimized for instruction following' },
        { name: 'sentence-transformers/all-MiniLM-L6-v2', size: '90MB', status: 'available', description: 'Lightweight sentence embedding model' },
        { name: 'sentence-transformers/all-mpnet-base-v2', size: '420MB', status: 'downloading', description: 'High-quality sentence embedding model' }
      ]
    });
  }
});

module.exports = router;
module.exports.getSettings = getSettings;


