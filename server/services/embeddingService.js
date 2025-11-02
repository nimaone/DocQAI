const axios = require('axios');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

class EmbeddingService {
  constructor() {
    this.ollamaUrl = process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
    this.model = process.env.OLLAMA_EMBED_MODEL || 'dengcao/Qwen3-Embedding-0.6B:Q8_0';
  }

  async embedTexts(texts) {
    console.log(`EmbeddingService: Attempting to embed ${texts.length} texts with model: ${this.model} at ${this.ollamaUrl}`);
    
    // Short-circuit during tests to avoid external dependency on Ollama
    if (process.env.NODE_ENV === 'test' || process.env.EMBEDDINGS_FAKE === '1') {
      console.log('EmbeddingService: Using fake embeddings for testing');
      const dim = 8;
      const unit = new Array(dim).fill(0);
      unit[0] = 1; // simple unit vector so cosine is stable
      return texts.map(() => unit);
    }

    if (!Array.isArray(texts) || texts.length === 0) {
      console.log('EmbeddingService: No texts to embed');
      return [];
    }

    // Process each text individually to ensure we get proper embeddings
    const embeddings = [];
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i];
      try {
        console.log(`EmbeddingService: Processing text ${i+1}/${texts.length}`);
        const url = `${this.ollamaUrl}/api/embeddings`;
        const response = await axios.post(url, {
          model: this.model,
          prompt: text
        }, { timeout: 60_000 });

        const data = response.data;
        if (Array.isArray(data.embedding)) {
          embeddings.push(data.embedding);
          console.log(`EmbeddingService: Successfully embedded text ${i+1}/${texts.length}, embedding dimension: ${data.embedding.length}`);
        } else {
          throw new Error('Unexpected embedding response shape');
        }
      } catch (error) {
        const message = error?.response?.data || error.message;
        console.error('EmbeddingService error for text:', text, message);
        console.error('Full error object:', error);
        throw new Error(`Failed to fetch embedding from Ollama: ${message}`);
      }
    }

    console.log(`EmbeddingService: Successfully embedded all ${texts.length} texts`);
    return embeddings;
  }
}

module.exports = new EmbeddingService();


