/**
 * Simple test to verify RAG works with external llama.cpp server
 * Run: node testRagLlamaCpp.js
 */
const axios = require('axios');

const LLAMA_CPP_URL = 'http://localhost:8080';  // External llama.cpp server
const EMBED_MODEL = 'default';  // Model name/alias served by llama.cpp

async function testEmbeddings() {
  console.log('=== Testing External llama.cpp Embeddings ===');
  console.log(`Server: ${LLAMA_CPP_URL}`);
  console.log(`Model: ${EMBED_MODEL}\n`);

  const texts = [
    'این یک متن تست به زبان فارسی است',
    'This is a test text in English',
    'دستورالعمل‌های پردازش سند و جستجوی معنایی'
  ];

  try {
    const response = await axios.post(
      `${LLAMA_CPP_URL}/v1/embeddings`,
      { input: texts, model: EMBED_MODEL },
      { timeout: 60000 }
    );

    const data = response.data;
    if (Array.isArray(data.data) && data.data.length === texts.length) {
      const embeddings = data.data.map(d => d.embedding).filter(e => Array.isArray(e));
      console.log(`✅ Success! Got ${embeddings.length} embeddings`);
      console.log(`   Dimension: ${embeddings[0].length}`);
      console.log(`   First 5 values of first embedding: ${embeddings[0].slice(0, 5).map(x => x.toFixed(4)).join(', ')}`);
      
      // Test similarity between Persian texts
      const sim = cosineSimilarity(embeddings[0], embeddings[2]);
      console.log(`\n   Similarity (Persian 1 vs Persian 2): ${sim.toFixed(4)}`);
      
      return true;
    }
    throw new Error('Unexpected response shape');
  } catch (err) {
    console.error('❌ Embedding test failed:', err.message);
    if (err.response) {
      console.error('   Status:', err.response.status);
      console.error('   Data:', JSON.stringify(err.response.data, null, 2));
    }
    return false;
  }
}

async function testChatCompletion() {
  console.log('\n=== Testing External llama.cpp Chat Completion ===');
  console.log(`Server: ${LLAMA_CPP_URL}`);
  console.log(`Model: ${EMBED_MODEL}\n`);

  try {
    const response = await axios.post(
      `${LLAMA_CPP_URL}/v1/chat/completions`,
      {
        model: EMBED_MODEL,
        messages: [
          { role: 'system', content: 'You are a helpful assistant. Answer in Persian.' },
          { role: 'user', content: 'سلام! RAG چیست؟' }
        ],
        max_tokens: 200,
        stream: false,
        temperature: 0.7
      },
      { timeout: 120000 }
    );

    const content = response.data?.choices?.[0]?.message?.content;
    if (content) {
      console.log('✅ Chat completion works!');
      console.log(`   Response: ${content.substring(0, 200)}...`);
      return true;
    }
    throw new Error('Invalid response format');
  } catch (err) {
    console.error('❌ Chat test failed:', err.message);
    if (err.response) {
      console.error('   Status:', err.response.status);
      console.error('   Data:', JSON.stringify(err.response.data, null, 2));
    }
    return false;
  }
}

async function testHealth() {
  console.log('=== Testing Server Health ===');
  try {
    const res = await axios.get(`${LLAMA_CPP_URL}/health`, { timeout: 5000, validateStatus: () => true });
    console.log(`Health endpoint: ${res.status} ${res.status === 200 ? '✅ Ready' : res.status === 503 ? '⏳ Loading' : '⚠️'}`);
    return res.status === 200;
  } catch (err) {
    console.error('❌ Health check failed:', err.message);
    return false;
  }
}

async function testModels() {
  console.log('\n=== Testing /v1/models endpoint ===');
  try {
    const res = await axios.get(`${LLAMA_CPP_URL}/v1/models`, { timeout: 8000 });
    const list = res.data?.data || res.data?.models || [];
    console.log(`Available models: ${list.map(m => m.id || m.name).join(', ') || 'none'}`);
    return true;
  } catch (err) {
    console.error('❌ Models list failed:', err.message);
    return false;
  }
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return NaN;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

async function main() {
  console.log('🧪 DocQAI RAG + External llama.cpp Test\n');
  
  const healthOk = await testHealth();
  if (!healthOk) {
    console.log('\n⚠️  Server not ready. Make sure llama.cpp server is running on port 8080');
    console.log('   You can start it with: ./llama-server.exe -m <model.gguf> --host 127.0.0.1 --port 8080');
    process.exit(1);
  }

  await testModels();
  const embedOk = await testEmbeddings();
  const chatOk = await testChatCompletion();

  console.log('\n=== Summary ===');
  console.log(`Health:     ${healthOk ? '✅' : '❌'}`);
  console.log(`Embeddings: ${embedOk ? '✅' : '❌'}`);
  console.log(`Chat:       ${chatOk ? '✅' : '❌'}`);

  if (embedOk && chatOk) {
    console.log('\n🎉 All tests passed! RAG with external llama.cpp should work.');
    console.log('   Configure in DocQAI Settings:');
    console.log('   - llamaCppUrl: http://localhost:8080');
    console.log('   - llamaCppModel: <your-chat-model-alias>');
    console.log('   - llamaCppEmbeddingModel: <your-embedding-model-alias>');
    console.log('   - llmProvider: llamacpp');
  } else {
    console.log('\n⚠️  Some tests failed. Check server logs and model configuration.');
    process.exit(1);
  }
}

main();