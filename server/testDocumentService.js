const EmbeddingService = require('./services/embeddingService');

async function testDocumentProcessing() {
  try {
    console.log('Testing document processing with Qwen3 embedding model...');
    
    // Create test chunks
    const chunkContents = [
      'This is a test document for embedding processing.',
      'It contains multiple sentences to test the embedding service.',
      'We are verifying that the Qwen3 embedding model works correctly.'
    ];
    
    console.log('Number of chunks:', chunkContents.length);
    
    // Test embedding chunks using the same method as documentService
    const embeddings = await EmbeddingService.embedTexts(chunkContents);
    
    console.log('Number of embeddings:', embeddings.length);
    console.log('Embedding dimension:', embeddings[0].length);
    console.log('First few values of first embedding:', embeddings[0].slice(0, 5));
    
    console.log('Document processing test passed!');
  } catch (error) {
    console.error('Document processing test failed:', error.message);
  }
}

testDocumentProcessing();