const { log } = require('../middleware/security');
const axios = require('axios');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

class OllamaService {
  constructor() {
    this.ollamaUrl = process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
  }

  /**
   * Get list of available models from Ollama
   * @returns {Promise<Array>} Array of model objects with name, size, and other metadata
   */
  async getAvailableModels() {
    try {
      log.info(`OllamaService: Fetching available models from ${this.ollamaUrl}`);
      
      // Get list of models from Ollama
      const response = await axios.get(`${this.ollamaUrl}/api/tags`, { 
        timeout: 5000,
        headers: {
          'Accept': 'application/json'
        }
      });
      
      log.info('OllamaService: Successfully fetched models list');
      
      // Transform the response to match the expected format
      const models = (response.data?.models || []).map(model => ({
        name: model.name,
        size: this.formatBytes(model.size),
        status: 'available', // Ollama models are always available if listed
        description: this.getModelDescription(model.name)
      }));
      
      return models;
    } catch (error) {
      log.error({ err: error.message }, 'OllamaService error');
      throw new Error(`Failed to fetch models from Ollama: ${error.message}`);
    }
  }
  
  /**
   * Format bytes to human readable format
   * @param {number} bytes 
   * @returns {string}
   */
  formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }
  
  /**
   * Get a description for a model based on its name
   * @param {string} modelName 
   * @returns {string}
   */
  getModelDescription(modelName) {
    // Check for embedding models first
    if (modelName.includes('embedding') || 
        modelName.includes('sentence-transformers') ||
        modelName.includes('nomic-embed') ||
        modelName.includes('bge-') ||
        modelName.includes('dengcao')) {
      return 'Embedding model for text encoding';
    }
    
    // Check for language models
    const languageModelDescriptions = [
      { pattern: 'llama', description: 'Llama model for general text generation' },
      { pattern: 'mistral', description: 'Mistral model optimized for instruction following' },
      { pattern: 'phi', description: 'Phi model, small but powerful' },
      { pattern: 'gemma', description: 'Gemma model from Google' },
      { pattern: 'qwen', description: 'Qwen model from Alibaba' },
      { pattern: 'mixtral', description: 'Mixtral model with MoE architecture' },
      { pattern: 'dolphin', description: 'Dolphin model fine-tuned for assistant tasks' },
      { pattern: 'orca', description: 'Orca model fine-tuned for reasoning' },
      { pattern: 'neural', description: 'Neural model for specialized tasks' }
    ];
    
    // Find the best matching description for language models
    for (const { pattern, description } of languageModelDescriptions) {
      if (modelName.toLowerCase().includes(pattern)) {
        return description;
      }
    }
    
    // Default description
    return 'Language model for text generation';
  }
}

module.exports = new OllamaService();


