const embeddingService = require('./services/embeddingService');

async function testEmbeddingService() {
  try {
    console.log('Testing embedding service with Qwen3 model...');
    
    const texts = ['Hello world', 'This is a test'];
    const embeddings = await embeddingService.embedTexts(texts);
    
    console.log('Number of embeddings:', embeddings.length);
    console.log('Embedding dimension:', embeddings[0].length);
    console.log('First few values of first embedding:', embeddings[0].slice(0, 5));
    
    console.log('Test passed!');
  } catch (error) {
    console.error('Test failed:', error.message);
  }
}

testEmbeddingService();