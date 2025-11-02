const EmbeddingService = require('./services/embeddingService');

async function testEmbeddingDirectly() {
  try {
    console.log('Testing embedding service directly...');
    
    // Test with a simple text
    const sampleText = 'This is a test document for verifying the embedding functionality.';
    const [vector] = await EmbeddingService.embedTexts([sampleText]);
    
    console.log('Embedding dimension:', Array.isArray(vector) ? vector.length : 0);
    console.log('First few values:', vector.slice(0, 5));
    console.log('Test passed!');
  } catch (error) {
    console.error('Test failed:', error.message);
  }
}

testEmbeddingDirectly();