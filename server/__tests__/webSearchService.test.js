const http = require('http');

/**
 * A local http server stands in for a self-hosted SearXNG: the normalization,
 * the caching and the configuration rules are testable without any internet
 * access. Every case passes its configuration explicitly, like the settings
 * page does through the test button.
 */
describe('webSearchService', () => {
  let server;
  let requests = 0;
  let lastUrl;
  let base;
  let langsearchRequest = null;
  let flakyDrops = 0;

  const searxngConfig = (extra = {}) => ({ provider: 'searxng', searxngUrl: base, ...extra });

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      requests += 1;
      lastUrl = req.url;
      const url = new URL(req.url, 'http://127.0.0.1');
      const q = url.searchParams.get('q') || '';

      // The LangSearch provider: documented shape, so its parser is tested too.
      if (url.pathname === '/v1/web-search') {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(raw); } catch { /* keep empty */ }
          // Two refused connections in a row: the retry has to carry the call.
          if (String(body.query || '').includes('flaky') && flakyDrops < 2) {
            flakyDrops += 1;
            req.socket.destroy();
            return;
          }
          langsearchRequest = { auth: req.headers.authorization, body };
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            code: 200,
            msg: null,
            data: {
              webPages: {
                value: [
                  { id: 'r0', name: 'Lang Result', url: 'https://example.com/lang', datePublished: '2026-10-20', snippet: 'from langsearch' },
                ],
              },
            },
            usage: { input_tokens: 4, output_tokens: 9 },
          }));
        });
        return;
      }

      // The keyless fallback feed.
      if (url.pathname === '/rss/search') {
        res.setHeader('Content-Type', 'application/rss+xml');
        res.end(`<?xml version="1.0"?><rss><channel>
          <item><title>Fallback headline - Publisher</title><link>https://example.com/fallback</link><description>fallback snippet</description></item>
        </channel></rss>`);
        return;
      }

      if (q.includes('boom')) {
        res.statusCode = 500;
        res.end('{"error":"search engine is down"}');
        return;
      }
      if (q.includes('many')) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          results: Array.from({ length: 20 }, (_, i) => ({
            title: `Result ${i}`,
            url: `https://example.com/${i}`,
            content: `body ${i}`,
            score: 0.5,
          })),
        }));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        results: [
          { title: '<b>خبر</b> &amp; test', url: 'https://example.com/a', content: 'snippet <b>x</b>', score: 0.42 },
          { title: 'Second', url: 'https://example.com/b', content: 'no score here' },
          { title: 'Duplicate', url: 'https://example.com/a', content: 'dup' },
          { title: 'Relative', url: '/not-absolute', content: 'dropped' },
        ],
      }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  beforeEach(() => {
    requests = 0;
    lastUrl = undefined;
    langsearchRequest = null;
    flakyDrops = 0;
  });

  const service = () => require('../services/webSearchService');

  test('defaults to tavily and reports an unknown provider as tavily', () => {
    const { readConfig } = service();
    expect(readConfig({ provider: 'tavily' }).provider).toBe('tavily');
    expect(readConfig({ provider: 'something-else' }).provider).toBe('tavily');
    expect(readConfig({ provider: '' }).provider).toBe('tavily');
  });

  test('a provider that has no configuration is not available', () => {
    const { isAvailable } = service();
    expect(isAvailable({ provider: 'none' })).toBe(false);
    expect(isAvailable({ provider: 'brave' })).toBe(false); // no key
    expect(isAvailable({ provider: 'brave', apiKey: 'x' })).toBe(true);
    expect(isAvailable({ provider: 'searxng' })).toBe(false); // no address
    expect(isAvailable({ provider: 'searxng', searxngUrl: 'http://127.0.0.1:8888' })).toBe(true);
    expect(isAvailable({ provider: 'tavily' })).toBe(true); // keyless needs no key
  });

  test('the stored settings win over the environment', () => {
    const { getSettings } = require('../routes/settingsRoutes');
    const settings = getSettings();
    const before = {
      provider: settings.webSearchProvider,
      url: settings.webSearchSearxngUrl,
    };
    settings.webSearchProvider = 'searxng';
    settings.webSearchSearxngUrl = 'http://127.0.0.1:9999';
    process.env.WEB_SEARCH_PROVIDER = 'brave';
    try {
      const config = service().readConfig();
      expect(config.provider).toBe('searxng');
      expect(config.searxngUrl).toBe('http://127.0.0.1:9999');
      expect(service().isAvailable()).toBe(true);
    } finally {
      settings.webSearchProvider = before.provider;
      settings.webSearchSearxngUrl = before.url;
      delete process.env.WEB_SEARCH_PROVIDER;
    }
  });

  test('normalizes the engine output', async () => {
    const results = await service().searchWeb('عادی', { maxResults: 5, config: searxngConfig() });
    // The duplicate url and the relative url are dropped.
    expect(results.map(r => r.url)).toEqual(['https://example.com/a', 'https://example.com/b']);
    // Html is stripped and the entities are decoded.
    expect(results[0].title).toBe('خبر & test');
    expect(results[0].snippet).toBe('snippet x');
    // An explicit score is kept, a missing one falls back to the rank.
    expect(results[0].score).toBeCloseTo(0.42);
    expect(results[1].score).toBeGreaterThan(0);
    expect(results[1].score).toBeLessThanOrEqual(1);
  });

  test('caps the results at the requested maximum', async () => {
    const results = await service().searchWeb('many', { maxResults: 3, config: searxngConfig() });
    expect(results).toHaveLength(3);
  });

  test('asks a self-hosted instance for json', async () => {
    await service().searchWeb('فرمت', { maxResults: 2, config: searxngConfig() });
    expect(lastUrl).toContain('format=json');
    expect(lastUrl).toContain('q=');
  });

  test('a repeated query is answered from the cache', async () => {
    const { searchWeb } = service();
    const first = await searchWeb('کش', { maxResults: 2, config: searxngConfig() });
    const second = await searchWeb('کش', { maxResults: 2, config: searxngConfig() });
    expect(requests).toBe(1);
    expect(second).toEqual(first);
  });

  test('a cache-bypassing query always hits the network', async () => {
    const { searchWeb } = service();
    await searchWeb('تست‌دکمه', { maxResults: 2, config: searxngConfig(), noCache: true });
    await searchWeb('تست‌دکمه', { maxResults: 2, config: searxngConfig(), noCache: true });
    expect(requests).toBe(2);
  });

  test('an empty query never reaches the network', async () => {
    const results = await service().searchWeb('   ', { maxResults: 2, config: searxngConfig() });
    expect(results).toEqual([]);
    expect(requests).toBe(0);
  });

  test('rejects when the engine fails, so the caller can degrade', async () => {
    await expect(
      service().searchWeb('boom', { maxResults: 2, config: searxngConfig() }),
    ).rejects.toBeTruthy();
  });

  test('a bot-challenge page is explained, not reported as "no result"', () => {
    const error = new Error('DuckDuckGo requires a browser check (HTTP 202)');
    error.code = 'DDG_CHALLENGE';
    const message = service().explainError(error);
    expect(message).toContain('bot-challenge');
    expect(message).toContain('proxy');
  });

  test('a refused connection is explained', () => {
    const error = new Error('connect ECONNREFUSED 127.0.0.1:9');
    error.code = 'ECONNREFUSED';
    // With a proxy in the environment the message names it; without one it is
    // the plain wording. Either way it must not stay "Network Error".
    expect(service().explainError(error)).toMatch(/connection refused/i);
    expect(service().explainError(error)).not.toBe('Network Error');
  });

  test('an http status is explained', () => {
    const error = new Error('Request failed with status code 403');
    error.response = { status: 403 };
    expect(service().explainError(error)).toContain('403');
  });

  test('langsearch: sends the bearer key and parses the documented shape', async () => {
    process.env.LANGSEARCH_BASE_URL = `${base}/v1/web-search`;
    try {
      const results = await service().searchWeb('کوئری آزمایشی', {
        maxResults: 3,
        config: { provider: 'langsearch', apiKey: 'test-key' },
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        title: 'Lang Result',
        url: 'https://example.com/lang',
        snippet: 'from langsearch',
      });
      expect(langsearchRequest.auth).toBe('Bearer test-key');
      // The cheapest request: no full-text contents (it costs free-plan tokens).
      expect(langsearchRequest.body).toEqual({ query: 'کوئری آزمایشی', count: 3 });
    } finally {
      delete process.env.LANGSEARCH_BASE_URL;
    }
  });

  test('langsearch needs a key to be available', () => {
    expect(service().isAvailable({ provider: 'langsearch' })).toBe(false);
    expect(service().isAvailable({ provider: 'langsearch', apiKey: 'k' })).toBe(true);
  });

  test('a refused connection is retried instead of failing the search', async () => {
    process.env.LANGSEARCH_BASE_URL = `${base}/v1/web-search`;
    try {
      const results = await service().searchWeb('flaky query', {
        maxResults: 3,
        config: { provider: 'langsearch', apiKey: 'test-key' },
      });

      // Two dropped sockets, then the real answer.
      expect(requests).toBe(3);
      expect(results).toHaveLength(1);
      expect(results[0].url).toBe('https://example.com/lang');
    } finally {
      delete process.env.LANGSEARCH_BASE_URL;
    }
  });

  test('an unreachable provider falls back to Google News instead of failing', async () => {
    // Port 9 refuses everything: the "every address refused" case.
    process.env.LANGSEARCH_BASE_URL = 'http://127.0.0.1:9/v1/web-search';
    process.env.GOOGLE_NEWS_BASE_URL = `${base}/rss/search`;
    try {
      const results = await service().searchWeb('fallback query', {
        maxResults: 3,
        config: { provider: 'langsearch', apiKey: 'a-key' },
      });

      expect(results).toHaveLength(1);
      // The result says which provider really answered.
      expect(results.provider).toBe('googlenews');
      expect(results[0].url).toBe('https://example.com/fallback');
      expect(results[0].title).toBe('Fallback headline');
    } finally {
      delete process.env.LANGSEARCH_BASE_URL;
      delete process.env.GOOGLE_NEWS_BASE_URL;
    }
  });
});
