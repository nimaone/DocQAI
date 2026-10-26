const axios = require('axios');
const { log } = require('../middleware/security');
const { proxyAgentOptions, proxySettings } = require('./llmService');

/**
 * Web search for the chat.
 *
 * The knowledge of a local model stops at its training date, so a question
 * about "the latest ..." cannot be answered from the documents alone. This
 * service turns a question into a small list of live web results that are then
 * fed to the model as extra sources (see chatService.generateResponse).
 *
 * The configuration lives in the settings of the app (the Settings page has a
 * "Web search" section with a test button). The environment is the fallback,
 * so an .env-only setup keeps working:
 *   webSearchProvider     tavily | langsearch | brave | searxng | duckduckgo | bing | googlenews | none
 *   webSearchApiKey       Tavily or Brave key (empty = Tavily "keyless")
 *   webSearchSearxngUrl   e.g. http://127.0.0.1:8888 (self-hosted, no quota)
 *   webSearchMaxResults   1..10
 *   WEB_SEARCH_TIMEOUT_MS default 9000
 *   WEB_SEARCH_RETRIES    default 3 (connection-level failures only)
 *
 * Tavily's keyless mode needs no account, no key and no setup at all.
 */

const PROVIDERS = ['tavily', 'langsearch', 'brave', 'searxng', 'duckduckgo', 'bing', 'googlenews', 'none'];
const DEFAULT_MAX_RESULTS = 5;
const MAX_RESULTS_CAP = 10;
const TIMEOUT_MS = Number(process.env.WEB_SEARCH_TIMEOUT_MS) || 9000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
const SNIPPET_MAX_CHARS = 700;

/** provider+query -> {at, results}: a repeated question costs no quota. */
const cache = new Map();

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function clamp(number, min, max) {
  const value = Number(number);
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function score0to1(value) {
  return clamp(value, 0, 1);
}

/**
 * The configuration of the search. The settings of the app win over the
 * environment, so the Settings page is the one place to look.
 * @param {object} [overrides] provider/apiKey/searxngUrl/maxResults
 */
function readConfig(overrides = {}) {
  let stored = {};
  try {
    const { getSettings } = require('../routes/settingsRoutes');
    stored = (getSettings && getSettings()) || {};
  } catch { /* the settings are not loaded yet */ }

  const rawProvider = String(
    overrides.provider || stored.webSearchProvider || process.env.WEB_SEARCH_PROVIDER || 'tavily',
  ).trim().toLowerCase();
  const provider = PROVIDERS.includes(rawProvider) ? rawProvider : 'tavily';

  // One key field, the one of the chosen service: the environment variable of
  // that service is the fallback.
  const envKey = provider === 'brave'
    ? process.env.BRAVE_API_KEY
    : provider === 'langsearch'
      ? process.env.LANGSEARCH_API_KEY
      : process.env.TAVILY_API_KEY;
  const apiKey = String(
    overrides.apiKey !== undefined ? overrides.apiKey : (stored.webSearchApiKey || envKey || ''),
  ).trim();

  const searxngUrl = String(
    overrides.searxngUrl !== undefined
      ? overrides.searxngUrl
      : (stored.webSearchSearxngUrl || process.env.SEARXNG_URL || ''),
  ).trim();

  const maxResults = Math.round(clamp(
    overrides.maxResults ?? stored.webSearchMaxResults ?? process.env.WEB_SEARCH_MAX_RESULTS ?? DEFAULT_MAX_RESULTS,
    1,
    MAX_RESULTS_CAP,
  ));

  return { provider, apiKey, searxngUrl, maxResults };
}

/**
 * Is there a usable provider? `brave` needs a key and `searxng` an address;
 * the keyless ones always are.
 */
function isAvailable(overrides = {}) {
  const config = readConfig(overrides);
  if (config.provider === 'none') return false;
  // These two live on a key.
  if (config.provider === 'brave' || config.provider === 'langsearch') return !!config.apiKey;
  if (config.provider === 'searxng') return !!config.searxngUrl;
  return true;
}

function provider(overrides = {}) {
  return readConfig(overrides).provider;
}

/** Strip the HTML a search engine puts in its titles/snippets. */
function cleanText(value) {
  return String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    // Numeric entities Bing puts in its snippets ("&#0183;", "&#32;").
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/\s+/g, ' ')
    .trim();
}

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.results;
}

function cacheSet(key, results) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    // Map keeps the insertion order: the first key is the oldest one.
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), results });
}

/**
 * The network options of a request: everything goes through the proxy of the
 * settings, except a search engine on this machine (a self-hosted SearXNG must
 * not depend on an outbound proxy being up).
 *
 * `config.transport` carries the per-attempt options of runSearch (a pinned
 * `lookup` for one address), which is how a host whose addresses are partly
 * blocked still gets reached.
 */
function netOptions(url, config) {
  const transport = (config && config.transport) || {};
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')) {
      return {};
    }
  } catch { /* not a parsable url: use the proxy */ }
  return { ...proxyAgentOptions(), ...transport };
}

// ----------------------------------------------------------------- providers

/** Tavily: keyless when there is no key, keyed (1k credits/month) otherwise. */
async function tavilySearch(query, maxResults, config) {
  const { data } = await axios.post(
    'https://api.tavily.com/search',
    { query, max_results: maxResults, search_depth: 'basic', include_answer: false },
    {
      timeout: TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey
          ? { Authorization: `Bearer ${config.apiKey}` }
          : { 'X-Tavily-Access-Mode': 'keyless' }),
      },
      ...netOptions('https://api.tavily.com/search', config),
    },
  );
  const results = Array.isArray(data && data.results) ? data.results : [];
  return results.map(r => ({ title: r.title, url: r.url, snippet: r.content, score: r.score }));
}

/** Brave Search API: independent index, ~2k free queries per month. */
async function braveSearch(query, maxResults, config) {
  const { data } = await axios.get('https://api.search.brave.com/res/v1/web/search', {
    timeout: TIMEOUT_MS,
    params: { q: query, count: maxResults, safesearch: 'moderate' },
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': config.apiKey,
    },
    ...netOptions('https://api.search.brave.com/res/v1/web/search', config),
  });
  const results = data && data.web && Array.isArray(data.web.results) ? data.web.results : [];
  return results.map((r, i) => ({
    title: r.title,
    url: r.url,
    snippet: r.description,
    // Brave returns no per-result score: the rank is the only signal.
    score: (maxResults - i) / maxResults,
  }));
}

/** SearXNG (self-hosted): no quota, no data leaving the machine. */
async function searxngSearch(query, maxResults, config) {
  const base = String(config.searxngUrl || '').trim().replace(/\/+$/, '');
  const { data } = await axios.get(`${base}/search`, {
    timeout: TIMEOUT_MS,
    params: { q: query, format: 'json', safesearch: 1, language: 'all' },
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    ...netOptions(base, config),
  });
  const results = Array.isArray(data && data.results) ? data.results : [];
  return results.slice(0, maxResults).map((r, i) => ({
    title: r.title,
    url: r.url,
    snippet: r.content,
    score: r.score != null ? r.score : (maxResults - i) / maxResults,
  }));
}

/**
 * DuckDuckGo HTML endpoint: no key at all. It is a scrape, so it may answer
 * with a CAPTCHA page; in that case the caller gets an empty list.
 */
async function duckduckgoSearch(query, maxResults, config) {
  const body = new URLSearchParams({ q: query, kl: 'wt-wt' }).toString();
  const { data } = await axios.post(
    'https://html.duckduckgo.com/html/',
    body,
    {
      timeout: TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
        Accept: 'text/html',
      },
      ...netOptions('https://html.duckduckgo.com/html/', config),
    },
  );
  const html = String(data || '');
  // DuckDuckGo answers a non-browser client with a 202 bot-challenge page. No
  // result is parsable there, and reporting "no result" would hide the real
  // problem (the service does not work from this network).
  if (/bots use DuckDuckGo|anomaly-modal|challenge-form/i.test(html)) {
    const error = new Error('DuckDuckGo requires a browser check (HTTP 202)');
    error.code = 'DDG_CHALLENGE';
    throw error;
  }
  const anchorRe = /<a\b([^>]*\bclass="[^"]*result__a[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a\b[^>]*\bclass="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;

  const snippets = [];
  let snippetMatch;
  while ((snippetMatch = snippetRe.exec(html)) !== null) {
    snippets.push(cleanText(snippetMatch[1]));
  }

  const results = [];
  let anchorMatch;
  while ((anchorMatch = anchorRe.exec(html)) !== null && results.length < maxResults) {
    const attrs = anchorMatch[1] || '';
    const hrefMatch = attrs.match(/\bhref="([^"]*)"/i);
    if (!hrefMatch) continue;
    let url = decodeURIComponent(hrefMatch[1].replace(/&amp;/g, '&'));
    // DDG wraps every link: /l/?uddg=<encoded target>
    const wrapped = url.match(/[?&]uddg=([^&]+)/);
    if (wrapped) {
      try { url = decodeURIComponent(wrapped[1]); } catch { /* keep the wrapper */ }
    }
    if (!/^https?:\/\//i.test(url)) continue;
    const index = results.length;
    results.push({
      title: cleanText(anchorMatch[2]),
      url,
      snippet: snippets[index] || '',
      score: (maxResults - index) / maxResults,
    });
  }
  if (results.length === 0) log.warn('DuckDuckGo returned no parsable result');
  return results;
}

/**
 * Bing, scraped from the HTML endpoint (no key, no account).
 *
 * Known trap: without a full browser fingerprint Bing answers 200 with a valid
 * page whose results are *unrelated to the query* (its anti-bot mode: the same
 * fixed set of pages comes back for every question). Handing those to the model
 * would poison the answer with wrong sources, so they are detected and refused
 * instead of being reported as results.
 */
async function bingSearch(query, maxResults, config) {
  const { data } = await axios.get('https://www.bing.com/search', {
    timeout: TIMEOUT_MS,
    params: { q: query, count: maxResults },
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    ...netOptions('https://www.bing.com/search', config),
  });
  const html = String(data || '');
  const blocks = html.split('<li class="b_algo"').slice(1);
  if (blocks.length === 0) {
    if (/captcha|unusual traffic/i.test(html)) {
      const error = new Error('Bing answered with a CAPTCHA page');
      error.code = 'BING_CAPTCHA';
      throw error;
    }
    return [];
  }

  const results = [];
  for (const block of blocks) {
    if (results.length >= maxResults) break;
    const anchor = block.match(/<h2[^>]*>\s*<a[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const url = unwrapBingUrl(anchor[1]);
    if (!/^https?:\/\//i.test(url)) continue;
    const para = block.match(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i)
      || block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    results.push({
      title: cleanText(anchor[2]),
      url,
      snippet: cleanText(para && para[1]),
      score: (maxResults - results.length) / maxResults,
    });
  }

  // The anti-bot pages share no word with the question: refuse them rather than
  // return plausible-looking nonsense.
  if (results.length > 0 && !anyResultMatchesQuery(query, results)) {
    const error = new Error('Bing returned pages unrelated to the query (anti-bot mode)');
    error.code = 'BING_IRRELEVANT';
    throw error;
  }
  return results;
}

/** Every Bing result link is a redirect: bing.com/ck/a?…&u=a1<base64url target>. */
function unwrapBingUrl(href) {
  const raw = String(href || '').replace(/&amp;/g, '&');
  const match = raw.match(/[?&]u=a1([^&]+)/);
  if (match) {
    try {
      const padded = match[1].replace(/-/g, '+').replace(/_/g, '/');
      const decoded = Buffer.from(padded, 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch { /* keep the wrapper */ }
  }
  return raw;
}

/** Does any result actually mention a word of the query? */
function anyResultMatchesQuery(query, results) {
  const words = String(query || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length >= 3);
  if (words.length === 0) return true;
  return results.some((result) => {
    const haystack = `${result.title} ${result.snippet}`.toLowerCase();
    return words.some(word => haystack.includes(word));
  });
}

/**
 * Google News (RSS): keyless, and it keeps working on networks where the
 * search APIs are blocked. The index is news only — which is exactly what a
 * "latest …" question needs.
 */
async function googleNewsSearch(query, maxResults, config) {
  const persian = /[\u0600-\u06FF]/.test(query);
  const locale = persian
    ? { hl: 'fa', gl: 'IR', ceid: 'IR:fa' }
    : { hl: 'en-US', gl: 'US', ceid: 'US:en' };
  // Overridable so the tests can point at a local feed.
  const url = String(process.env.GOOGLE_NEWS_BASE_URL || 'https://news.google.com/rss/search').trim();
  const { data } = await axios.get(url, {
    timeout: TIMEOUT_MS,
    params: { q: query, ...locale },
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml,application/xml' },
    ...netOptions(url, config),
  });
  const items = parseRssItems(String(data || ''));
  return items.slice(0, maxResults).map((item, index) => ({
    title: item.title,
    url: item.url,
    snippet: item.snippet,
    score: (maxResults - index) / maxResults,
  }));
}

/** Decode the entities an RSS feed leaves in its text. */
function decodeEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/**
 * The items of an RSS feed: title, link and a plain-text summary.
 * Exported for the tests.
 */
function parseRssItems(xml) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRe.exec(xml)) !== null) {
    const body = match[1];
    const pick = (tag) => {
      const found = body.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      if (!found) return '';
      return found[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    };
    const url = decodeEntities(pick('link')).trim();
    if (!url || !/^https?:\/\//i.test(url)) continue;
    // Google News appends " - Publisher" to the headline.
    const title = cleanText(decodeEntities(pick('title'))).replace(/\s+-\s+[^-]{2,60}$/, '');
    const snippet = cleanText(decodeEntities(pick('description')));
    items.push({ title: title || url, url, snippet });
  }
  return items;
}

/**
 * LangSearch: a genuinely free web-search API ($0 plan, daily token allowance,
 * 5 requests/second) whose endpoints stay reachable from networks where the
 * Western providers answer 403. Key required, from the dashboard.
 *
 * POST {query, count} -> data.webPages.value[{name, url, snippet, datePublished}]
 */
async function langsearchSearch(query, maxResults, config) {
  // Overridable so the tests (and a self-hosted gateway) can point elsewhere.
  const url = String(process.env.LANGSEARCH_BASE_URL || 'https://api.langsearch.com/v1/web-search').trim();
  const { data } = await axios.post(
    url,
    // No `contents.text`: full text costs the free plan's output tokens, and a
    // snippet is enough for a citation.
    { query, count: maxResults },
    {
      timeout: TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      ...netOptions(url, config),
    },
  );

  const pages = data && data.data && data.data.webPages && data.data.webPages.value;
  if (!Array.isArray(pages)) {
    const code = data && data.code;
    if (typeof code === 'number' && code !== 200) {
      const error = new Error(`LangSearch answered code ${code}${data.msg ? ': ' + data.msg : ''}`);
      error.code = 'LANGSEARCH_ERROR';
      throw error;
    }
    return [];
  }
  return pages.map((page, index) => ({
    title: page.name,
    url: page.url,
    snippet: page.snippet || page.text || page.summary || '',
    score: (maxResults - index) / maxResults,
    publishedAt: page.datePublished || undefined,
  }));
}

const SEARCHERS = {
  tavily: tavilySearch,
  langsearch: langsearchSearch,
  brave: braveSearch,
  searxng: searxngSearch,
  duckduckgo: duckduckgoSearch,
  bing: bingSearch,
  googlenews: googleNewsSearch,
};

// ----------------------------------------------------------------- transport

/**
 * Connection-level failures. A provider that answered with an HTTP status is a
 * real answer and is never retried; these are the errors that mean the socket
 * never worked.
 */
const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN',
  'EHOSTUNREACH', 'ENETUNREACH', 'ECONNABORTED', 'EPIPE',
]);

const RETRY_ATTEMPTS = Math.max(1, Number(process.env.WEB_SEARCH_RETRIES) || 3);

/** The keyless provider used when the chosen one cannot be reached at all. */
const FALLBACK_PROVIDER = 'googlenews';

function errorCode(error) {
  return String((error && (error.code || (error.cause && error.cause.code))) || '');
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The endpoint a provider talks to, so the error can name it. */
function providerHost(provider, config) {
  try {
    switch (provider) {
      case 'tavily': return 'api.tavily.com';
      case 'langsearch': return new URL(process.env.LANGSEARCH_BASE_URL || 'https://api.langsearch.com/v1/web-search').hostname;
      case 'brave': return 'api.search.brave.com';
      case 'searxng': return String(config.searxngUrl || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      case 'bing': return 'www.bing.com';
      case 'googlenews': return 'news.google.com';
      case 'duckduckgo': return 'html.duckduckgo.com';
      default: return '';
    }
  } catch {
    return '';
  }
}

/** Addresses of a host, cached: the list changes rarely, the answers often. */
const addressCache = new Map();

async function resolveAddresses(host) {
  const key = String(host || '').toLowerCase();
  if (!key) return [];
  const cached = addressCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.list;
  const dns = require('dns').promises;
  const [ipv4, ipv6] = await Promise.all([
    dns.resolve4(key).catch(() => []),
    dns.resolve6(key).catch(() => []),
  ]);
  const list = [...ipv4, ...ipv6];
  addressCache.set(key, { at: Date.now(), list });
  return list;
}

/** A `lookup` that pins the connection to one address (TLS keeps the hostname). */
function pinnedLookup(address) {
  const family = address.includes(':') ? 6 : 4;
  return (_hostname, _options, callback) => callback(null, address, family);
}

/**
 * One search, tried address by address.
 *
 * Node picks one address of a host per attempt and keeps choosing it, so a
 * plain retry cannot escape a host whose first address is blocked (measured on
 * api.langsearch.com: one of its two addresses is refused intermittently while
 * the other answers). Each attempt therefore pins the connection to one
 * resolved address. With a proxy there is nothing to pin: the proxy resolves.
 */
async function runSearch(provider, query, maxResults, config) {
  const host = providerHost(provider, config);
  const addresses = activeProxy() ? [] : await resolveAddresses(host);
  const transports = addresses.length > 1
    ? addresses.map(address => ({ lookup: pinnedLookup(address) }))
    : Array.from({ length: RETRY_ATTEMPTS }, () => ({}));

  let lastError;
  for (let index = 0; index < transports.length; index++) {
    const transport = transports[index];
    try {
      return await SEARCHERS[provider](query, maxResults, { ...config, transport });
    } catch (error) {
      lastError = error;
      error.providerHost = host;
      error.providerAddress = transport.lookup ? addresses[index] : undefined;
      const code = errorCode(error);
      if (!CONNECTION_ERROR_CODES.has(code)) throw error;
      log.warn(
        { provider, attempt: index + 1, of: transports.length, code, host, address: error.providerAddress },
        'Search connection failed',
      );
      if (index < transports.length - 1) await delay(200 * (index + 1));
    }
  }
  if (lastError) lastError.providerAttempts = transports.length;
  throw lastError;
}

/**
 * Search the web and return a normalized, de-duplicated list.
 * @param {string} query
 * @param {{maxResults?:number, noCache?:boolean, config?:object}} [options]
 *        `config` overrides the stored settings (the test button of the
 *        settings page), `noCache` skips the cache so a test is a real request.
 * @returns {Promise<Array<{title:string,url:string,snippet:string,score:number}>>}
 * @throws when the provider fails (the caller decides whether that is fatal)
 */
async function searchWeb(query, options = {}) {
  const q = String(query || '').trim();
  const config = readConfig(options.config || {});
  const p = config.provider;
  if (!q || p === 'none' || !SEARCHERS[p]) return [];

  const maxResults = Math.round(clamp(options.maxResults ?? config.maxResults, 1, MAX_RESULTS_CAP));

  const cacheKey = `${p}::${maxResults}::${q.toLowerCase()}`;
  if (!options.noCache) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }

  const startedAt = Date.now();
  let usedProvider = p;
  let raw;
  try {
    raw = await runSearch(p, q, maxResults, config);
  } catch (error) {
    // A host that is filtered right now is not a reason to leave the answer
    // without sources: fall back to a keyless provider that stays reachable.
    const canFallback = options.fallback !== false
      && p !== FALLBACK_PROVIDER
      && CONNECTION_ERROR_CODES.has(errorCode(error));
    if (!canFallback) throw error;
    log.warn({ provider: p, code: errorCode(error), fallback: FALLBACK_PROVIDER }, 'Primary search provider unreachable');
    raw = await runSearch(FALLBACK_PROVIDER, q, maxResults, readConfig({ provider: FALLBACK_PROVIDER }));
    usedProvider = FALLBACK_PROVIDER;
    error.fallbackUsed = FALLBACK_PROVIDER;
  }

  const seen = new Set();
  const results = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item.url !== 'string') continue;
    const url = item.url.trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const title = cleanText(item.title) || url;
    const snippet = cleanText(item.snippet).slice(0, SNIPPET_MAX_CHARS);
    results.push({ title, url, snippet, score: score0to1(item.score) });
    if (results.length >= maxResults) break;
  }

  log.info(
    { provider: usedProvider, requested: p, results: results.length, ms: Date.now() - startedAt },
    'Web search done',
  );
  if (!options.noCache) cacheSet(cacheKey, results);
  // Which provider actually answered: the settings page and the chat toast
  // need it when the fallback stepped in. A custom property on the array is
  // invisible to JSON, so the payload shape is unchanged.
  results.provider = usedProvider;
  return results;
}

/**
 * The shape a web hit takes inside the chat pipeline: a source without a
 * document, cited by its url. Shared by the chat's own web search and the
 * agentic loop's last-resort fallback, so both produce identical sources.
 */
function hitsToSources(hits) {
  return (Array.isArray(hits) ? hits : []).map((hit, index) => ({
    // No document: the id is the url, which is what the citation shows.
    id: `web:${hit.url}`,
    documentId: null,
    documentName: `وب: ${hit.title}`,
    content: hit.snippet,
    url: hit.url,
    chunkIndex: index,
    page: null,
    relevance: hit.score,
    sourceType: 'web',
  }));
}

/**
 * The proxy every outbound search request goes through, or null.
 * An empty `proxyUrl` setting falls back to HTTPS_PROXY/HTTP_PROXY of the
 * environment, which is easy to forget: the settings page shows this value.
 */
function activeProxy() {
  try {
    const config = proxySettings();
    return config.enabled && config.url ? String(config.url) : null;
  } catch {
    return null;
  }
}

/** The address of a proxy without its credentials. */
function maskProxy(url) {
  return String(url || '').replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:***@');
}

/**
 * A readable reason for a failed search: the settings page shows it, so the
 * user learns whether the key, the address or the network is the problem.
 */
function explainError(error) {
  const status = error && error.response && error.response.status;
  const code = error && (error.code || (error.cause && error.cause.code));
  const proxy = activeProxy();
  const host = (error && error.providerHost) || '';
  const target = host ? ` ${host}` : '';
  const proxyNote = proxy ? ` (through the proxy ${maskProxy(proxy)})` : '';
  const tried = error && error.providerAttempts ? ` Tried ${error.providerAttempts} addresses.` : '';

  if (code === 'DDG_CHALLENGE') {
    return 'DuckDuckGo answered with its bot-challenge page instead of results: it does not work from this network. Use a proxy, or another provider.';
  }
  if (code === 'BING_IRRELEVANT') {
    return 'Bing returned pages that do not match the query (its anti-bot mode). Its results are unusable here — try Google News, or a proxy.';
  }
  if (code === 'BING_CAPTCHA') {
    return 'Bing answered with a CAPTCHA page instead of results. Try again later, or use Google News.';
  }
  if (status === 401 || status === 403) {
    return `The search service refused the request (HTTP ${status})${proxyNote}. Check the API key, or the proxy when the service is not reachable from this network.`;
  }
  if (status === 429) return 'The rate limit of the search service is reached (HTTP 429). Wait a moment, or use a key.';
  if (status === 404) return 'The search endpoint was not found (HTTP 404). Check the address of the instance.';
  if (status) return `The search service answered HTTP ${status}${proxyNote}.`;
  if (code === 'ECONNREFUSED') {
    return proxy
      ? `Nothing is listening at the proxy address ${maskProxy(proxy)} (connection refused). Fix the proxy, or turn it off in the settings.`
      : `The connection to${target} was refused on every address tried.${tried} A host whose addresses are partly blocked looks exactly like this; use a proxy, or switch provider.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return proxy
      ? `The proxy ${maskProxy(proxy)} could not resolve the address of the service.`
      : `The host${target} was not found: check the address and the internet connection.`;
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') {
    return proxy
      ? `The search request timed out${proxyNote}. The proxy may be slow or blocked.`
      : `The request to${target} timed out.${tried} The network is probably filtering it.`;
  }
  if (code === 'ECONNRESET' || String((error && error.message) || '').includes('Network Error')) {
    return proxy
      ? `The connection was reset${proxyNote}. The service may be blocked from this network, or the proxy is filtering it.`
      : `The connection to${target} was reset.${tried} The service is probably filtered on this network.`;
  }
  return String((error && error.message) || error);
}

module.exports = {
  searchWeb,
  hitsToSources,
  isAvailable,
  provider,
  readConfig,
  explainError,
  activeProxy,
  maskProxy,
  parseRssItems,
  anyResultMatchesQuery,
  PROVIDERS,
  MAX_RESULTS_CAP,
};
