const axios = require('axios');

async function testEmbedding() {
  const url = 'http://localhost:11434/api/embeddings';
  const model = 'dengcao/Qwen3-Embedding-0.6B:Q8_0';
  const text = 'Hello world';
  
  console.log('Testing embedding with model:', model);
  console.log('Text to embed:', text);
  
  try {
    // Try with 'input' key
    console.log('Trying with "input" key...');
    const response1 = await axios.post(url, {
      model: model,
      input: text
    }, { timeout: 60_000 });
    
    console.log('Response 1:', JSON.stringify(response1.data, null, 2));
    
    // Try with 'prompt' key
    console.log('Trying with "prompt" key...');
    const response2 = await axios.post(url, {
      model: model,
      prompt: text
    }, { timeout: 60_000 });
    
    console.log('Response 2:', JSON.stringify(response2.data, null, 2));
    
  } catch (error) {
    console.error('Error:', error.message);
    if (error.response) {
      console.error('Response data:', JSON.stringify(error.response.data, null, 2));
    }
  }
}

testEmbedding();