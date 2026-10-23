/**
 * The reranker service against a local llama.cpp-shaped /v1/rerank endpoint:
 * the request shape, the Cohere-style response parsing, the /rerank fallback
 * of older servers and the error the Settings page shows.
 */

const http = require('http');
const rerankService = require('../services/rerankService');

describe('rerankService', () => {
  // The modern server: /v1/rerank answers.
  let modern;
  // The old server: only /rerank exists, /v1/rerank is a 404.
  let legacy;
  let modernPort;
  let legacyPort;
  // What the last request looked like (the assertions read it).
  let lastRequest = null;

  const listen = (handler) => new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  beforeAll(async () => {
    modern = await listen((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        lastRequest = { url: req.url, body: JSON.parse(raw || '{}') };
        if (req.url !== '/v1/rerank') {
          res.statusCode = 404;
          return res.end('{}');
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          model: 'bge-reranker-v2-m3',
          results: [
            { index: 1, relevance_score: 0.93 },
            { index: 0, relevance_score: 0.21 },
          ],
        }));
      });
    });
    legacy = await listen((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        lastRequest = { url: req.url, body: JSON.parse(raw || '{}') };
        if (req.url === '/v1/rerank') {
          res.statusCode = 404;
          return res.end('{}');
        }
        if (req.url === '/rerank') {
          res.setHeader('Content-Type', 'application/json');
          return res.end(JSON.stringify({
            results: [{ index: 0, relevance_score: 0.5 }],
          }));
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    modernPort = modern.address().port;
    legacyPort = legacy.address().port;
  });

  afterAll(async () => {
    await new Promise((r) => modern.close(r));
    await new Promise((r) => legacy.close(r));
  });

  test('sends the Cohere-style body and returns the best document first', async () => {
    const base = `http://127.0.0.1:${modernPort}`;
    const results = await rerankService.rerank('پایتخت ایران؟', ['شیراز', 'تهران'], {
      baseUrl: base,
      model: 'bge-reranker-v2-m3',
      topN: 2,
    });
    expect(lastRequest.url).toBe('/v1/rerank');
    expect(lastRequest.body).toMatchObject({
      model: 'bge-reranker-v2-m3',
      query: 'پایتخت ایران؟',
      documents: ['شیراز', 'تهران'],
      top_n: 2,
    });
    expect(results).toEqual([
      { index: 1, score: 0.93 },
      { index: 0, score: 0.21 },
    ]);
  });

  test('an old llama.cpp (404 on /v1/rerank) is answered through /rerank', async () => {
    const base = `http://127.0.0.1:${legacyPort}`;
    const results = await rerankService.rerank('q', ['a', 'b'], { baseUrl: base, topN: 1 });
    // The first attempt missed, the second one landed.
    expect(lastRequest.url).toBe('/rerank');
    expect(results).toEqual([{ index: 0, score: 0.5 }]);
  });

  test('a refused connection becomes a message with the launch command', async () => {
    // Port 1 on localhost: nothing listens there.
    await expect(
      rerankService.rerank('q', ['a'], { baseUrl: 'http://127.0.0.1:1', topN: 1 })
    ).rejects.toThrow();
    const error = new Error('connect ECONNREFUSED 127.0.0.1:8081');
    error.code = 'ECONNREFUSED';
    expect(rerankService.explainError(error)).toContain('llama-server');
    expect(rerankService.explainError(error)).toContain('--reranking');
  });

  test('parseResults keeps only real indexes and sorts by score', () => {
    const parsed = rerankService.parseResults({
      results: [
        { index: 0, relevance_score: 0.1 },
        { index: 9, relevance_score: 0.99 },   // no such document
        { index: 1, relevance_score: 0.8 },
        { index: 2 },                          // no score
      ],
    }, 3);
    expect(parsed).toEqual([
      { index: 1, score: 0.8 },
      { index: 0, score: 0.1 },
    ]);
  });

  test('isAvailable follows the enabled flag of the configuration', () => {
    expect(rerankService.isAvailable({ enabled: true })).toBe(true);
    expect(rerankService.isAvailable({ enabled: false })).toBe(false);
  });
});
