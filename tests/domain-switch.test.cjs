const assert = require('node:assert/strict');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// Domain switch: a live site keeps its verified domain while a new one is PENDING
// (served as-is), and after promotion its old domain lives in
// project_domain_redirects and 301s to the new serving host. These tests pin the
// fallback order: the verified lookup runs first and is unchanged; pending and
// redirect lookups run only on a miss; a missing table/column means "no match".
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

function schemaError(code) {
  return Object.assign(new Error(`synthetic ${code}`), { code });
}

function touchedDomainSwitchSchema() {
  return queried.some(
    (entry) =>
      entry.table === 'project_domain_redirects' ||
      entry.columns.includes('pending_custom_domain') ||
      entry.columns.includes('pending_custom_domain_alt')
  );
}

test('a verified domain resolves exactly as before and never reaches the fallbacks', async () => {
  // Another project holding this host as its pending domain must not shadow it.
  rows.projects.push(project({ id: 'project-b', custom_domain: 'other.test', custom_domain_alt: null, pending_custom_domain: 'www.new.test' }));
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-b', from_domain: 'www.new.test', kind: 'switch' }];

  const served = await request('www.new.test', '/about');
  assert.equal(served.status, 200);
  assert.match(served.body, new RegExp(PUBLISHED_MARKER));
  assert.equal(touchedDomainSwitchSchema(), false);

  const verified = await projects.getProjectByCustomDomain('new.test');
  assert.equal(verified.id, 'project-a');
});

test('the www-unification 301 on a verified domain is unchanged', async () => {
  const response = await request('new.test', '/about?x=1');
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, 'https://www.new.test/about?x=1');
  assert.equal(response.headers['cache-control'], undefined);
  assert.equal(touchedDomainSwitchSchema(), false);
});

test('a pending domain (and its alt) serves the live site without bouncing to the current host', async () => {
  rows.projects = [project({ custom_domain: 'old.test', custom_domain_alt: 'www.old.test', pending_custom_domain: 'new.test', pending_custom_domain_alt: 'www.new.test' })];
  for (const host of ['new.test', 'www.new.test']) {
    const response = await request(host, '/about');
    assert.equal(response.status, 200, host);
    assert.match(response.body, new RegExp(PUBLISHED_MARKER));
    // Canonical stays on the current verified host until promotion.
    assert.match(response.body, /https:\/\/www\.old\.test\/about/);
  }
});

test('a pending domain on a project with no verified domain, or an archived one, is not served', async () => {
  rows.projects = [project({ custom_domain: 'old.test', domain_verified_at: null, pending_custom_domain: 'new.test' })];
  assert.equal((await request('new.test', '/')).status, 404);
  assert.equal(await projects.getProjectByPendingDomain('new.test'), null);

  rows.projects = [project({ custom_domain: 'old.test', archived_at: '2026-10-01', pending_custom_domain: 'new.test' })];
  assert.equal(await projects.getProjectByPendingDomain('new.test'), null);
});

test('an old domain 301s to the serving host with path and query preserved', async () => {
  rows.project_domain_redirects = [
    { id: 'r1', project_id: 'project-a', from_domain: 'old.test', kind: 'switch' },
    { id: 'r2', project_id: 'project-a', from_domain: 'www.old.test', kind: 'switch' },
  ];
  for (const host of ['old.test', 'www.old.test']) {
    const response = await request(host, '/about?utm_source=card&x=1');
    assert.equal(response.status, 301, host);
    // www twin configured -> www serving host, same rule as the sitemap.
    assert.equal(response.headers.location, 'https://www.new.test/about?utm_source=card&x=1');
    assert.equal(response.headers['cache-control'], 'public, max-age=86400');
  }
});

test('an old domain redirects to the bare host when the project has no www twin', async () => {
  rows.projects = [project({ custom_domain_alt: 'shop.new.test' })];
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-a', from_domain: 'old.test', kind: 'switch' }];
  const response = await request('old.test', '/');
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, 'https://new.test/');
});

test('a redirect row for an archived or unverified project is not honored', async () => {
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-a', from_domain: 'old.test', kind: 'switch' }];

  rows.projects = [project({ archived_at: '2026-10-20' })];
  assert.equal((await request('old.test', '/about')).status, 404);
  assert.equal(await projects.getDomainRedirectTarget('old.test'), null);

  rows.projects = [project({ domain_verified_at: null })];
  assert.equal((await request('old.test', '/about')).status, 404);
});

test('a missing domain-switch table or column means no match, not a 500', async () => {
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-a', from_domain: 'old.test', kind: 'switch' }];
  rows.projects.push(project({ id: 'project-b', custom_domain: 'other.test', pending_custom_domain: 'pending.test' }));
  failures = (table, columns) => {
    if (table === 'project_domain_redirects') return schemaError('42P01');
    if (columns.has('pending_custom_domain')) return schemaError('42703');
    return null;
  };

  assert.equal(await projects.getProjectByPendingDomain('pending.test'), null);
  assert.equal(await projects.getDomainRedirectTarget('old.test'), null);
  assert.equal((await request('old.test', '/')).status, 404);
  assert.equal((await request('pending.test', '/')).status, 404);
  // The verified path is untouched by the missing schema.
  assert.equal((await request('www.new.test', '/')).status, 200);
});

test('any other database error from a fallback still surfaces', async () => {
  failures = (table) => (table === 'project_domain_redirects' ? schemaError('57P01') : null);
  await assert.rejects(projects.getDomainRedirectTarget('old.test'), /57P01/);
  assert.equal((await request('old.test', '/')).status, 500);
});

test('the TLS ask allows pending and redirect domains, existence only', async () => {
  rows.projects = [project({ custom_domain: 'old.test', custom_domain_alt: 'www.old.test', pending_custom_domain: 'new.test', pending_custom_domain_alt: 'www.new.test' })];
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-z', from_domain: 'former.test', kind: 'switch' }];

  for (const domain of ['old.test', 'www.old.test', 'new.test', 'www.new.test', 'former.test']) {
    const response = await request('renderer.internal', `/verify-domain?domain=${domain}`);
    assert.equal(response.status, 200, domain);
  }
  assert.equal((await request('renderer.internal', '/verify-domain?domain=unknown.test')).status, 404);
});

test('the TLS ask treats a missing domain-switch schema as no match', async () => {
  failures = (table, columns) =>
    table === 'project_domain_redirects' || columns.has('pending_custom_domain') ? schemaError('42P01') : null;
  assert.equal((await request('renderer.internal', '/verify-domain?domain=new.test')).status, 200);
  assert.equal((await request('renderer.internal', '/verify-domain?domain=unknown.test')).status, 404);
});

// Extra domains (Alloro plans/11232026-extra-domain-forwarding): the same table
// holds domains an owner added; they are live only once verified_at is set.

function extraRow(from_domain, verified_at) {
  return { id: `x:${from_domain}`, project_id: 'project-a', from_domain, kind: 'extra', added_as: 'extra.test', verified_at };
}

test('an extra domain waiting for its DNS gets no 301 and no certificate', async () => {
  rows.project_domain_redirects = [extraRow('extra.test', null), extraRow('www.extra.test', null)];
  for (const host of ['extra.test', 'www.extra.test']) {
    assert.equal((await request(host, '/about')).status, 404, host);
    assert.equal((await request('renderer.internal', `/verify-domain?domain=${host}`)).status, 404, host);
  }
  assert.equal(await projects.getDomainRedirectTarget('extra.test'), null);
});

test('a verified extra domain 301s to the serving host and gets a certificate', async () => {
  rows.project_domain_redirects = [extraRow('extra.test', '2026-11-23'), extraRow('www.extra.test', '2026-11-23')];
  for (const host of ['extra.test', 'www.extra.test']) {
    const response = await request(host, '/about?utm_source=card');
    assert.equal(response.status, 301, host);
    assert.equal(response.headers.location, 'https://www.new.test/about?utm_source=card');
    assert.equal((await request('renderer.internal', `/verify-domain?domain=${host}`)).status, 200, host);
  }
});

test('before the extra-domain columns exist, old switch domains still 301 and keep their certificate', async () => {
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-a', from_domain: 'old.test' }];
  failures = (table, columns) =>
    table === 'project_domain_redirects' && (columns.has('kind') || columns.has('verified_at')) ? schemaError('42703') : null;

  const response = await request('old.test', '/about');
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, 'https://www.new.test/about');
  assert.equal((await request('renderer.internal', '/verify-domain?domain=old.test')).status, 200);
});


test('canonical mode defaults to the existing www preference and rejects unknown configuration', () => {
  assert.equal(canonical.resolveCanonicalDomainMode(), 'www-preferred');
  assert.equal(canonical.resolveCanonicalDomainMode('primary-configured'), 'primary-configured');
  assert.equal(canonical.primaryPublicHost(project()), 'www.new.test');
  assert.equal(canonical.primaryPublicHost(project({ custom_domain_alt: null })), 'new.test');
  for (const value of ['', 'primary', 'www', 'primary-configured\n', 'primary-configured ']) {
    assert.throws(() => canonical.resolveCanonicalDomainMode(value), /RENDERER_CANONICAL_DOMAIN_MODE/);
  }
});

test('invalid canonical mode refuses startup before opening a listener', () => {
  const result = spawnSync(process.execPath, ['dist/index.js'], {
    cwd: require('node:path').resolve(__dirname, '..'), encoding: 'utf8', timeout: 2000,
    env: { PATH: process.env.PATH, NODE_ENV: 'test', PORT: '0', RENDERER_BIND_HOST: '127.0.0.1', RENDERER_CANONICAL_DOMAIN_MODE: 'invalid' },
  });
  assert.equal(result.status, 1); assert.match(result.stderr, /RENDERER_CANONICAL_DOMAIN_MODE/);
  assert.doesNotMatch(result.stdout, /Site renderer listening/);
});

test('primary-configured serves the exact connected domain and redirects its alt with path/query intact', async () => {
  process.env.RENDERER_CANONICAL_DOMAIN_MODE = 'primary-configured';
  const served = await request('new.test', '/about');
  assert.equal(served.status, 200); assert.match(served.body, new RegExp(PUBLISHED_MARKER));
  assert.match(served.body, /<link rel="canonical" href="https:\/\/new\.test\/about">/);
  assert.match(served.body, /<meta property="og:url" content="https:\/\/new\.test\/about">/);
  const alt = await request('www.new.test', '/about?x=1&y=2');
  assert.equal(alt.status, 301); assert.equal(alt.headers.location, 'https://new.test/about?x=1&y=2');
  rows.project_domain_redirects = [{ id: 'r1', project_id: 'project-a', from_domain: 'former.test', kind: 'switch' }];
  assert.equal((await request('former.test', '/about?x=1')).headers.location, 'https://new.test/about?x=1');
});

test('primary-configured preserves an explicitly connected www host and generated-host fallback', async () => {
  process.env.RENDERER_CANONICAL_DOMAIN_MODE = 'primary-configured';
  assert.equal(canonical.primaryPublicHost(project({ custom_domain: 'www.new.test', custom_domain_alt: 'new.test' })), 'www.new.test');
  for (const mode of ['www-preferred', 'primary-configured']) {
    process.env.RENDERER_CANONICAL_DOMAIN_MODE = mode;
    rows.projects = [project({ custom_domain: null, custom_domain_alt: null })];
    assert.equal(canonical.primaryPublicHost(rows.projects[0]), 'practice-a.sites.getalloro.com');
    const response = await request('practice-a.sites.getalloro.com', '/about');
    assert.equal(response.status, 200); assert.equal(response.headers.location, undefined);
    assert.match(response.body, /rel="canonical" href="https:\/\/practice-a\.sites\.getalloro\.com\/about"/);
  }
});

test('robots and sitemap rebuild wrong-host payloads using the existing invalidation keys', async () => {
  cache.set('robots:project-a', 'stale legacy robots'); cache.set('sitemap:project-a', 'stale legacy sitemap');
  for (const [mode, host] of [['www-preferred', 'www.new.test'], ['primary-configured', 'new.test'], ['www-preferred', 'www.new.test']]) {
    process.env.RENDERER_CANONICAL_DOMAIN_MODE = mode;
    const robots = await request(host, '/robots.txt'); const sitemap = await request(host, '/sitemap.xml');
    assert.equal(robots.status, 200); assert.equal(sitemap.status, 200);
    assert.equal(robots.body, `User-agent: *\nAllow: /\n\nSitemap: https://${host}/sitemap.xml\n`);
    assert.ok(sitemap.body.includes(`<loc>https://${host}/about</loc>`));
    assert.doesNotMatch(sitemap.body, /stale legacy/);
  }
  assert.deepEqual([...cache.keys()].sort(), ['robots:project-a', 'sitemap:project-a']);
  rows.pages = rows.pages.filter(page => page.path !== '/about');
  cache.delete('sitemap:project-a'); // The app's existing publication/SEO invalidation.
  assert.doesNotMatch((await request('www.new.test', '/sitemap.xml')).body, /<loc>[^<]*\/about<\/loc>/);
});


test('same-host and valid empty sitemap caches stay usable while invalid payloads rebuild', async () => {
  process.env.RENDERER_CANONICAL_DOMAIN_MODE = 'primary-configured';
  const first = await request('new.test', '/sitemap.xml'); assert.equal(first.status, 200);
  const pageReads = () => queried.filter(entry => entry.table === 'pages').length;
  const before = pageReads();
  assert.equal((await request('new.test', '/sitemap.xml')).body, first.body);
  assert.equal(pageReads(), before, 'matching host uses the cached sitemap');
  const empty = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n\n</urlset>\n';
  cache.set('sitemap:project-a', empty);
  assert.equal((await request('new.test', '/sitemap.xml')).body, empty);
  assert.equal(pageReads(), before, 'valid empty XML needs no rebuild for another host');
  for (const bad of ['invalid XML', empty.replace('</urlset>', '<url><loc>https://new.test/about</url>'),
    first.body.replace('https://new.test/about', 'https://new.test.evil.test/about'),
    first.body.replace('https://new.test/about', 'http://new.test/about')]) {
    cache.set('sitemap:project-a', bad);
    assert.equal((await request('new.test', '/sitemap.xml')).body, first.body);
  }
});


test('persistent cache read/write errors still rebuild on the selected host', async () => {
  process.env.RENDERER_CANONICAL_DOMAIN_MODE = 'primary-configured'; failCache = true;
  const robots = await request('new.test', '/robots.txt'); const sitemap = await request('new.test', '/sitemap.xml');
  assert.equal(robots.status, 200); assert.match(robots.body, /Sitemap: https:\/\/new\.test\/sitemap\.xml/);
  assert.equal(sitemap.status, 200); assert.match(sitemap.body, /<loc>https:\/\/new\.test\/about<\/loc>/);
});
