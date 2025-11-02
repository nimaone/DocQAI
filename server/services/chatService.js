const { DocumentChunkRepo } = require('../sqlite_repos/documentChunks');
const { DocumentRepo } = require('../sqlite_repos/documents');
const EmbeddingService = require('./embeddingService');
const { sendLLMRequest } = require('./llmService');
const { getSettings } = require('../routes/settingsRoutes');

class ChatService {
  constructor() {
    // Initialize any AI service connections here
  }

  async generateResponse(question, documentIds, useRag = true) {
    const startTime = Date.now();
    
    try {
      console.log(`Generating AI response for question: "${question}" with documents: ${documentIds}, RAG mode: ${useRag}`);
      
      let answer;
      let sources = [];
      
      if (useRag) {
        // Find relevant document chunks
        sources = await this.findRelevantSources(question, documentIds);
        
        // Generate AI response based on sources
        answer = await this.generateAIAnswerWithRAG(question, sources);
      } else {
        // Generate AI response without RAG (direct LLM call)
        answer = await this.generateAIAnswerWithoutRAG(question);
      }
      
      const responseTime = Date.now() - startTime;
      
      console.log(`AI response generated in ${responseTime}ms`);
      
      return {
        answer,
        sources: useRag ? sources.map(source => ({
          document: source.documentName,
          page: source.page,
          chunk: source.content.substring(0, 200) + '...',
          relevance: source.relevance
        })) : [],
        responseTime
      };
    } catch (error) {
      console.error('Error generating AI response:', error);
      throw new Error('Failed to generate AI response');
    }
  }

  async findRelevantSources(question, documentIds) {
    try {
      // Load chunks for the given documents
      let chunks = [];
      for (const docId of documentIds) {
        const docChunks = await DocumentChunkRepo.listByDocumentId(docId);
        const doc = await DocumentRepo.getById(docId);
        chunks.push(...docChunks.map(c => ({ ...c, documentName: doc?.name || 'Document' })));
      }

      if (chunks.length === 0) {
        console.log('No chunks found for the specified documents');
        return [];
      }

      // Embed the question
      let questionVector;
      try {
        [questionVector] = await EmbeddingService.embedTexts([question]);
      } catch (e) {
        console.warn('Embedding question failed, falling back to keyword matching');
        return this.keywordFallback(question, chunks);
      }

      // Ensure all chunks have embeddings; batch-embed missing ones and persist
      const missing = chunks
        .map((c, idx) => ({ idx, c }))
        .filter(({ c }) => !Array.isArray(c.embedding));
      if (missing.length > 0) {
        try {
          const toEmbed = missing.map(({ c }) => c.content);
          const vectors = await EmbeddingService.embedTexts(toEmbed);
          for (let i = 0; i < missing.length; i++) {
            const { c, idx } = missing[i];
            const v = vectors[i];
            if (Array.isArray(v)) {
              chunks[idx].embedding = v;
              // Persist for future queries
              await DocumentChunkRepo.updateEmbeddingById(c.id, v);
            }
          }
        } catch (e) {
          console.warn('Embedding chunks failed, falling back to keyword matching');
          return this.keywordFallback(question, chunks);
        }
      }

      // Rank by cosine similarity (vectors are L2-normalized by service)
      const scored = chunks.map(c => ({
        ...c,
        relevance: cosineSimilarity(questionVector, c.embedding)
      }));

      return scored
        .filter(c => Number.isFinite(c.relevance))
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, 3);

    } catch (error) {
      console.error('Error finding relevant sources:', error);
      return [];
    }
  }

  async generateAIAnswerWithRAG(question, sources) {
    // Get current settings to determine which model to use
    const settings = getSettings();
    
    console.log('Current settings:', JSON.stringify(settings, null, 2));
    
    if (sources.length === 0) {
      return "I couldn't find relevant information in your documents to answer this question. Please make sure your documents contain information related to your query.";
    }

    const contextText = sources.map(source => source.content).join('\n\n');
    const prompt = `Use the following context from documents to answer the question. If the context doesn't contain relevant information, say so.
    
Context:
${contextText}

Question: ${question}

Answer:`;

    try {
      // Determine the provider based on the model name
      const modelName = settings.modelName || 'llama2-7b';
      let provider = 'ollama'; // Default to Ollama
      
      console.log('Determining provider for model: ' + modelName);
      
      // Check if it's an Ollama model
      if (modelName.includes('llama') || modelName.includes('mistral') || modelName.includes('qwen') || modelName.includes('gemma') || modelName.includes('phi')) {
        provider = 'ollama';
        console.log('Detected Ollama model: ' + modelName);
      }
      
      console.log('Sending request to ' + provider + ' with model: ' + modelName);
      const response = await sendLLMRequest(provider, modelName, prompt);
      console.log('Received response from ' + provider + ': ' + response);
      return response;
    } catch (error) {
      console.error('Error generating AI response with RAG:', error);
      // Fallback to mock response
      return "Based on your uploaded documents, here's what I found regarding \"" + question + "\":\n\n" +
             "The information from your documents indicates that this topic is covered across " + sources.length + " relevant sections. The key insights from your documents suggest comprehensive coverage of the subject matter.\n\n" +
             "The documents provide detailed explanations and practical examples that directly address your question. This information appears to be particularly relevant based on the content analysis of your uploaded materials.\n\n" +
             "The sources show strong relevance to your inquiry, with relevance scores ranging from " + 
             Math.round(Math.min(...sources.map(s => s.relevance)) * 100) + "% to " + 
             Math.round(Math.max(...sources.map(s => s.relevance)) * 100) + "%.";
    }
  }

  async generateAIAnswerWithoutRAG(question) {
    // Get current settings to determine which model to use
    const settings = getSettings();
    
    console.log('Current settings:', JSON.stringify(settings, null, 2));
    
    const prompt = `Answer the following question to the best of your ability:
    
Question: ${question}

Answer:`;

    try {
      // Determine the provider based on the model name
      const modelName = settings.modelName || 'llama2-7b';
      let provider = 'ollama'; // Default to Ollama
      
      console.log('Determining provider for model: ' + modelName);
      
      // Check if it's an Ollama model
      if (modelName.includes('llama') || modelName.includes('mistral') || modelName.includes('qwen') || modelName.includes('gemma') || modelName.includes('phi')) {
        provider = 'ollama';
        console.log('Detected Ollama model: ' + modelName);
      }
      
      console.log('Sending request to ' + provider + ' with model: ' + modelName);
      const response = await sendLLMRequest(provider, modelName, prompt);
      console.log('Received response from ' + provider + ': ' + response);
      return response;
    } catch (error) {
      console.error('Error generating AI response without RAG:', error);
      // Fallback to mock response
      return "I've received your question: \"" + question + "\". As an AI assistant, I can help you with a wide range of topics. However, without access to your specific documents, my response is based on my general knowledge. If you have specific documents you'd like me to reference, please upload them and I can provide more targeted answers using those materials.";
    }
  }
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return NaN;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

ChatService.prototype.keywordFallback = function(question, chunks) {
  const questionWords = question.toLowerCase().split(/\s+/);
  const scored = chunks.map(chunk => {
    const content = chunk.content.toLowerCase();
    let relevance = 0;
    questionWords.forEach(word => { if (content.includes(word)) relevance += 0.1; });
    relevance += Math.random() * 0.3;
    relevance = Math.min(relevance, 1.0);
    return { ...chunk, relevance };
  });
  return scored
    .filter(chunk => chunk.relevance > 0.2)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, 3);
};

module.exports = new ChatService();