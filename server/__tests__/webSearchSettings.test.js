const http = require('http');
const request = require('supertest');

/**
 * The web-search section of the settings: the values are stored, the key never
 * travels back to the browser, and the Test button runs a real search.
 */

jest.setTimeout(30000);

let app;
let authHeader = {};
let server;
let base;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  app = require('../server');
  const { initDb } = require('../db/sqlite');
  await initDb();
  await require('../routes/settingsRoutes').initSettings();

  const unique = 'webtester_' + Date.now();
  const reg = await request(app).post('/api/auth/register').send({ username: unique, password: 'testpass123' });
  authHeader = { Authorization: 'Bearer ' + reg.body.token };

  // A stand-in for a self-hosted SearXNG.
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      results: [{ title: 'Iran', url: 'https://example.com/iran', content: 'president', score: 0.8 }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
});

describe('web search settings', () => {
  test('the defaults are exposed without any key', async () => {
    const res = await request(app).get('/api/settings').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.settings.webSearchProvider).toBe('tavily');
    expect(res.body.settings.webSearchMaxResults).toBe(5);
    expect(res.body.settings.webSearchApiKey).toBeUndefined();
    expect(res.body.settings.webSearchApiKeySet).toBe(false);
    // The effective proxy and its source are part of the public settings.
    expect(res.body.settings.proxyEffective).toBeTruthy();
    expect(typeof res.body.settings.proxyEffective.source).toBe('string');
  });

  test('the provider and the key are stored, and the key is never sent back', async () => {
    const put = await request(app).put('/api/settings').set(authHeader).send({
      settings: {
        webSearchProvider: 'searxng',
        webSearchSearxngUrl: base,
        webSearchMaxResults: 3,
        webSearchApiKey: 'super-secret-key',
      },
    });
    expect(put.status).toBe(200);

    const res = await request(app).get('/api/settings').set(authHeader);
    expect(res.body.settings.webSearchProvider).toBe('searxng');
    expect(res.body.settings.webSearchSearxngUrl).toBe(base);
    expect(res.body.settings.webSearchMaxResults).toBe(3);
    expect(res.body.settings.webSearchApiKey).toBeUndefined();
    expect(res.body.settings.webSearchApiKeySet).toBe(true);
    // The key must not leak through any other field.
    expect(JSON.stringify(res.body)).not.toContain('super-secret-key');
  });

  test('an empty key field keeps the stored key', async () => {
    await request(app).put('/api/settings').set(authHeader).send({
      settings: { webSearchApiKey: '' },
    });
    const res = await request(app).get('/api/settings').set(authHeader);
    expect(res.body.settings.webSearchApiKeySet).toBe(true);
  });

  test('the key is removed only on an explicit request', async () => {
    const put = await request(app).put('/api/settings').set(authHeader).send({
      settings: {},
      clearWebSearchApiKey: true,
    });
    expect(put.status).toBe(200);
    const res = await request(app).get('/api/settings').set(authHeader);
    expect(res.body.settings.webSearchApiKeySet).toBe(false);
  });

  test('an invalid provider is rejected', async () => {
    const res = await request(app).put('/api/settings').set(authHeader).send({
      settings: { webSearchProvider: 'not-a-service' },
    });
    expect(res.status).toBe(400);
  });

  test('the test button runs a real search', async () => {
    const res = await request(app).post('/api/settings/web-search/test').set(authHeader).send({
      provider: 'searxng',
      searxngUrl: base,
      maxResults: 3,
      query: 'رئیس جمهور ایران',
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.provider).toBe('searxng');
    expect(res.body.results[0].url).toBe('https://example.com/iran');
    expect(typeof res.body.ms).toBe('number');
  });

  test('a provider without configuration is a 400 with a readable message', async () => {
    const res = await request(app).post('/api/settings/web-search/test').set(authHeader).send({
      provider: 'searxng',
      searxngUrl: '',
    });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(String(res.body.message)).toContain('SearXNG');
  });

  test('a key-based provider without a key says so, instead of "provider: none"', async () => {
    // The bug this covers: LangSearch without a key used to answer "Web search
    // is turned off (provider: none)", which sent the user to the wrong place.
    await request(app).put('/api/settings').set(authHeader).send({
      settings: { webSearchApiKey: '' },
      clearWebSearchApiKey: true,
    });

    const res = await request(app).post('/api/settings/web-search/test').set(authHeader).send({
      provider: 'langsearch',
    });

    expect(res.status).toBe(400);
    expect(res.body.provider).toBe('langsearch');
    expect(String(res.body.message)).toContain('LangSearch');
    expect(String(res.body.message)).toContain('API key');
    expect(String(res.body.message)).not.toContain('provider: none');
  });

  test('an unreachable search engine is a 502 with the reason', async () => {
    const res = await request(app).post('/api/settings/web-search/test').set(authHeader).send({
      provider: 'searxng',
      // A port nothing listens on.
      searxngUrl: 'http://127.0.0.1:9',
    });
    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(String(res.body.message).length).toBeGreaterThan(0);
  });

  test('a dead proxy is reported as a proxy problem, not a generic error', async () => {
    // Exactly the case that used to surface as "Network Error": the proxy field
    // points at an address where nothing listens.
    await request(app).put('/api/settings').set(authHeader).send({
      settings: { proxyEnabled: true, proxyUrl: 'http://127.0.0.1:9' },
    });

    const res = await request(app).post('/api/settings/web-search/test').set(authHeader).send({
      provider: 'tavily',
    });

    expect(res.status).toBe(502);
    expect(String(res.body.message)).toContain('127.0.0.1:9');
    expect(String(res.body.message)).toMatch(/proxy/i);
    expect(String(res.body.message)).not.toBe('Network Error');
    expect(res.body.viaProxy).toContain('127.0.0.1:9');

    // Leave the settings clean for the next suite.
    await request(app).put('/api/settings').set(authHeader).send({
      settings: { proxyEnabled: true, proxyUrl: '' },
    });
  });
});
