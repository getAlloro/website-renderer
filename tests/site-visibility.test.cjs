const assert = require('node:assert/strict');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// Not live = hidden from search engines (free-site-preview slice 1,
// services/site-visibility.service.ts). A site is live only when its custom
// domain is verified (domain_verified_at); project status is never read.
// Harness copied from domain-switch.test.cjs (in-memory DB rows and cache).
const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const originals = { getDb: database.getDb, getRedis: redis.getRedis };

const rows = {};
const cache = new Map();
let failCache = false;
const originalCanonicalMode = process.env.RENDERER_CANONICAL_DOMAIN_MODE;
const queried = [];
// failures(table, referencedColumns) -> error to throw, or null.
let failures = () => null;
const PUBLISHED_MARKER = 'APPROVED_PUBLIC_CONTENT';

function matches(column, value) {
  const criteria = typeof column === 'string' ? { [column]: value } : column;
  return (row) => Object.entries(criteria).every(([key, expected]) => row[key] === expected);
}

function query(table) {
  const name = table.replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  assert.ok(Object.hasOwn(rows, name), `Unexpected query table: ${table}`);
  const columns = new Set();
  let result = rows[name];
  const track = (column) => {
    if (typeof column === 'string') columns.add(column);
    else if (column && typeof column === 'object') Object.keys(column).forEach((key) => columns.add(key));
  };
  const settle = () => {
    queried.push({ table: name, columns: [...columns] });
    const error = failures(name, columns);
    if (error) throw error;
  };
  const chain = {
    where: (column, value) => {
      if (typeof column === 'function') {
        const conditions = [];
        const group = {
          where: (key, expected) => { track(key); conditions.push(matches(key, expected)); return group; },
          orWhere: (key, expected) => { track(key); conditions.push(matches(key, expected)); return group; },
          orWhereNotNull: (key) => { track(key); conditions.push((row) => row[key] != null); return group; },
        };
        column.call(group);
        result = result.filter((row) => conditions.some((condition) => condition(row)));
      } else {
        track(column);
        result = result.filter(matches(column, value));
      }
      return chain;
    },
    whereIn: (column, values) => { track(column); result = result.filter((row) => values.includes(row[column])); return chain; },
    whereNull: (column) => { track(column); result = result.filter((row) => row[column] == null); return chain; },
    whereNotNull: (column) => { track(column); result = result.filter((row) => row[column] != null); return chain; },
    leftJoin: () => chain,
    select: () => chain,
    join: () => chain,
    orderBy: () => chain,
    orderByRaw: () => chain,
    first: async () => { settle(); return result[0]; },
    then: (resolve, reject) => {
      try { settle(); } catch (error) { return Promise.reject(error).then(resolve, reject); }
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return chain;
}
query.raw = () => '1';

database.getDb = () => query;
redis.getRedis = () => ({
  get: async key => { if (failCache) throw new Error('synthetic cache unavailable'); return cache.get(key) ?? null; },
  set: async (key, value) => { if (failCache) throw new Error('synthetic cache unavailable'); return cache.set(key, value); },
});

const projects = require('../dist/services/project.service');
const canonical = require('../dist/services/sitemap.service');
const { extractSubdomain } = require('../dist/middleware/subdomain');
const { siteRoute } = require('../dist/routes/site');
const { verifyDomainRoute } = require('../dist/routes/verify-domain');
let server;

before(async () => {
  const app = express();
  app.get('/verify-domain', (req, res, next) => { verifyDomainRoute(req, res).catch(next); });
  app.use(extractSubdomain);
  app.get('*', (req, res, next) => { siteRoute(req, res).catch(next); });
  app.use((_error, _req, res, _next) => { res.status(500).send('Renderer failure'); });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

function project(overrides = {}) {
  return {
    id: 'project-a',
    generated_hostname: 'practice-a',
    custom_domain: 'new.test',
    custom_domain_alt: 'www.new.test',
    domain_verified_at: '2026-10-26',
    pending_custom_domain: null,
    pending_custom_domain_alt: null,
    archived_at: null,
    status: 'LIVE',
    template_id: null,
    wrapper: '<html><head></head><body>{{slot}}</body></html>',
    header: '',
    footer: '',
    ...overrides,
  };
}

beforeEach(() => {
  delete process.env.RENDERER_CANONICAL_DOMAIN_MODE;
  cache.clear();
  failCache = false;
  rows.projects = [project()];
  rows.project_domain_redirects = [];
  rows.pages = ['/', '/about'].map((path) => ({
    id: `page:${path}`,
    project_id: 'project-a',
    path,
    status: 'published',
    page_type: 'sections',
    sections: [{ name: 'content', content: PUBLISHED_MARKER }],
    seo_data: null,
  }));
  rows.header_footer_code = [];
  rows.website_integrations = [];
  rows.redirects = [];
  // Fresh page ACL reads find no members-only paths on these sites.
  rows.site_page_access = [];
  rows.site_post_access = [];
  rows.posts = [];
  queried.length = 0;
  failures = () => null;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  database.getDb = originals.getDb;
  redis.getRedis = originals.getRedis;
  if (originalCanonicalMode === undefined) delete process.env.RENDERER_CANONICAL_DOMAIN_MODE;
  else process.env.RENDERER_CANONICAL_DOMAIN_MODE = originalCanonicalMode;
});

async function request(host, path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path, headers: { host } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
  });
}

const NOINDEX_META = '<meta name="robots" content="noindex, nofollow">';
const robotsMetaCount = (html) => (html.match(/<meta\s+[^>]*name=["']?robots["']?[^>]*>/gi) || []).length;
const visibilityKeys = () => [...cache.keys()].filter((key) => /^(robots|sitemap):/.test(key));

// A preview: generated host only, no verified domain. Status LIVE on purpose: status is not read.
function preview(overrides = {}) {
  return project({ custom_domain: null, custom_domain_alt: null, domain_verified_at: null, status: 'LIVE', ...overrides });
}

test('1. live = verified custom domain; status is never the deciding field', async () => {
  const { isSiteLive } = require('../dist/services/site-visibility.service');
  assert.equal(isSiteLive({ domain_verified_at: null, status: 'LIVE' }), false);
  assert.equal(isSiteLive({ domain_verified_at: undefined, status: 'LIVE' }), false);
  assert.equal(isSiteLive({ domain_verified_at: '2026-12-01', status: 'CREATED' }), true);

  rows.projects = [preview()];
  assert.equal((await request('practice-a.sites.getalloro.com', '/')).headers['x-robots-tag'], 'noindex, nofollow');
  rows.projects = [project({ status: 'CREATED' })];
  assert.equal((await request('www.new.test', '/')).headers['x-robots-tag'], undefined);
});

test('2. every response of a not-live site carries X-Robots-Tag: noindex, nofollow', async () => {
  rows.projects = [preview()];
  rows.redirects = [{ id: 'r1', project_id: 'project-a', from_path: '/old', to_path: '/about', type: 301, is_wildcard: false }];
  const host = 'practice-a.sites.getalloro.com';
  const cases = [
    ['/', 200], ['/about', 200], ['/missing', 404], ['/about/', 301], ['/old', 301],
    ['/robots.txt', 200], ['/sitemap.xml', 200], ['/success', 200],
  ];
  for (const [path, status] of cases) {
    const response = await request(host, path);
    assert.equal(response.status, status, path);
    assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow', path);
  }
  // A site with no published page yet (404 "not ready") is hidden too.
  rows.pages = [];
  const notReady = await request(host, '/');
  assert.equal(notReady.status, 404);
  assert.equal(notReady.headers['x-robots-tag'], 'noindex, nofollow');
});

test('3. every HTML page of a not-live site has exactly one robots meta: noindex, nofollow', async () => {
  rows.projects = [preview()];
  // A page that asks to be indexed, with a second robots tag (max-image-preview), is still hidden.
  rows.pages[1].seo_data = { robots: 'index, follow', max_image_preview: 'large' };
  for (const path of ['/', '/about', '/success']) {
    const { body } = await request('practice-a.sites.getalloro.com', path);
    assert.match(body, new RegExp(PUBLISHED_MARKER + '|Thank'), path);
    assert.equal(robotsMetaCount(body), 1, path);
    assert.ok(body.includes(NOINDEX_META), path);
  }
});

test('4. a not-live robots.txt allows crawling (so the noindex is seen), with no Sitemap line', async () => {
  rows.projects = [preview()];
  const response = await request('practice-a.sites.getalloro.com', '/robots.txt');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^text\/plain/);
  assert.equal(response.body, 'User-agent: *\nAllow: /\n');
  assert.doesNotMatch(response.body, /Disallow|Sitemap/);
});

test('5. a not-live sitemap is a valid empty urlset, and no robots/sitemap cache is read or written', async () => {
  rows.projects = [preview()];
  rows.posts = [{ id: 'p1', project_id: 'project-a', slug: 'hello', status: 'published', type_slug: 'blog', updated_at: null, seo_data: null }];
  const response = await request('practice-a.sites.getalloro.com', '/sitemap.xml');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^application\/xml/);
  assert.match(response.body, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n\n<\/urlset>\n$/);
  assert.doesNotMatch(response.body, /<url>/);
  await request('practice-a.sites.getalloro.com', '/robots.txt');
  assert.deepEqual(visibilityKeys(), []);
  // A stale indexable sitemap already in the cache is not served either.
  cache.set('sitemap:project-a', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://practice-a.sites.getalloro.com/</loc>\n  </url>\n</urlset>\n');
  assert.doesNotMatch((await request('practice-a.sites.getalloro.com', '/sitemap.xml')).body, /<url>/);
});

test('6. a live (verified) site is unchanged, on its custom domain and its generated host, whatever its status', async () => {
  for (const status of ['LIVE', 'CREATED']) {
    rows.projects = [project({ status })];
    for (const host of ['www.new.test', 'practice-a.sites.getalloro.com']) {
      cache.clear();
      const page = await request(host, '/about');
      assert.equal(page.status, 200, `${status} ${host}`);
      assert.equal(page.headers['x-robots-tag'], undefined, `${status} ${host}`);
      assert.equal(robotsMetaCount(page.body), 0, `${status} ${host}`);
      const robots = await request(host, '/robots.txt');
      assert.equal(robots.headers['x-robots-tag'], undefined);
      assert.equal(robots.body, 'User-agent: *\nAllow: /\n\nSitemap: https://www.new.test/sitemap.xml\n');
      const sitemap = await request(host, '/sitemap.xml');
      assert.equal(sitemap.headers['x-robots-tag'], undefined);
      assert.match(sitemap.body, /<loc>https:\/\/www\.new\.test\/about<\/loc>/);
    }
  }
  // A live page's own robots meta is kept as the owner set it.
  rows.pages[1].seo_data = { robots: 'index, follow' };
  const own = await request('www.new.test', '/about');
  assert.equal(robotsMetaCount(own.body), 1);
  assert.match(own.body, /<meta name="robots" content="index, follow">/);
});

test('7. verifying the domain lifts the noindex on the next request, with no cache to clear', async () => {
  rows.projects = [preview()];
  const host = 'practice-a.sites.getalloro.com';
  for (const path of ['/', '/robots.txt', '/sitemap.xml']) await request(host, path);
  Object.assign(rows.projects[0], { custom_domain: 'new.test', custom_domain_alt: 'www.new.test', domain_verified_at: '2026-12-18' });
  const page = await request(host, '/about');
  assert.equal(page.headers['x-robots-tag'], undefined);
  assert.equal(robotsMetaCount(page.body), 0);
  assert.match((await request(host, '/robots.txt')).body, /^Sitemap: https:\/\/www\.new\.test\/sitemap\.xml$/m);
  assert.match((await request(host, '/sitemap.xml')).body, /<loc>https:\/\/www\.new\.test\/about<\/loc>/);
});

test('8. archived (410) and unknown (404) hosts are unchanged', async () => {
  rows.projects = [preview({ archived_at: '2026-12-01' })];
  const archived = await request('practice-a.sites.getalloro.com', '/');
  assert.equal(archived.status, 410);
  assert.equal(archived.headers['x-robots-tag'], undefined);
  const unknown = await request('nobody.sites.getalloro.com', '/');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers['x-robots-tag'], undefined);
});
