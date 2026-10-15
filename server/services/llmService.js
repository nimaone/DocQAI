const axios = require('axios');
const dotenv = require('dotenv');

dotenv.config();

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

const MAX_RETRIES = 3;
const RETRY_DELAY = 1000;

// Lazy initialization of clients
let openaiClient = null;
let anthropicClient = null;

function getOpenAIClient() {
  if (!openaiClient && process.env.OPENAI_API_KEY) {
    const OpenAI = require('openai');
    openaiClient = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });
  }
  return openaiClient;
}

function getAnthropicClient() {
  if (!anthropicClient && process.env.ANTHROPIC_API_KEY) {
    const Anthropic = require('@anthropic-ai/sdk');
    anthropicClient = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });
  }
  return anthropicClient;
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function clampTemperature(t) {
  const n = Number(t);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(2, Math.max(0, n));
}

function clampMaxTokens(n, fallback) {
  const v = parseInt(n, 10);
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.min(16000, v);
}

async function sendRequestToOpenAI(model, message, options = {}) {
  // Check if API key is available
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable is not set');
  }

  const openai = getOpenAIClient();
  const params = {
    model: model,
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) params.temperature = temperature;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      const response = await openai.chat.completions.create(params);
      return response.choices[0].message.content;
    } catch (error) {
      console.error(`Error sending request to OpenAI (attempt ${i + 1}):`, error.message);
      if (i === MAX_RETRIES - 1) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

async function sendRequestToAnthropic(model, message, options = {}) {
  // Check if API key is available
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY environment variable is not set');
  }

  const anthropic = getAnthropicClient();
  const params = {
    model: model,
    messages: [{ role: 'user', content: message }],
    max_tokens: clampMaxTokens(options.maxTokens, 1024),
  };
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) params.temperature = temperature;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      console.log(`Sending request to Anthropic with model: ${model} (prompt ${message.length} chars)`);
      const response = await anthropic.messages.create(params);
      return response.content[0].text;
    } catch (error) {
      console.error(`Error sending request to Anthropic (attempt ${i + 1}):`, error.message);
      if (i === MAX_RETRIES - 1) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

async function sendRequestToOllama(model, message, ollamaUrl = DEFAULT_OLLAMA_URL, options = {}) {
  const body = {
    model: model,
    prompt: message,
    stream: false
  };
  const ollamaOptions = {};
  const temperature = clampTemperature(options.temperature);
  if (temperature !== undefined) ollamaOptions.temperature = temperature;
  const numPredict = clampMaxTokens(options.maxTokens, 0);
  if (numPredict > 0) ollamaOptions.num_predict = numPredict;
  if (Object.keys(ollamaOptions).length > 0) body.options = ollamaOptions;

  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      console.log(`Sending request to Ollama with model: ${model} (prompt ${message.length} chars)`);

      const response = await axios.post(`${ollamaUrl}/api/generate`, body, {
        timeout: 60000, // 60 second timeout
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        }
      });

      return response.data.response;
    } catch (error) {
      console.error(`Error sending request to Ollama (attempt ${i + 1}):`, error.message);
      if (i === MAX_RETRIES - 1) throw error;
      await sleep(RETRY_DELAY);
    }
  }
}

async function sendLLMRequest(provider, model, message, options = {}) {
  const ollamaUrl = options.ollamaUrl || process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
  switch (provider.toLowerCase()) {
    case 'openai':
      return sendRequestToOpenAI(model, message, options);
    case 'anthropic':
      return sendRequestToAnthropic(model, message, options);
    case 'ollama':
      return sendRequestToOllama(model, message, ollamaUrl, options);
    default:
      throw new Error(`Unsupported LLM provider: ${provider}`);
  }
}

module.exports = {
  sendLLMRequest
};
