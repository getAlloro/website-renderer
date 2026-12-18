const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const express = require('express');

// Not live = hidden from search engines (free-site-preview slice 1): the single-post and
// artifact-page send paths. A richer in-memory DB than site-visibility.test.cjs, so posts
// and artifact pages render (fixture adapted from Ada's review harness for #60).
// No network: artifact files come from an in-memory map.
const database = require('../dist/lib/db');
const redisLib = require('../dist/lib/redis');
const { GenerationRenderModel } = require('../dist/models/GenerationRenderModel');
const originals = { getDb: database.getDb, getRedis: redisLib.getRedis, fetch: globalThis.fetch, publishedRunIds: GenerationRenderModel.publishedRunIds };

const PROJECT = 'project-v';
let verifiedAt = null;
const tables = () => ({
  projects: [{
    id: PROJECT, generated_hostname: 'demo', custom_domain: verifiedAt ? 'new.test' : null, custom_domain_alt: null,
    archived_at: null, domain_verified_at: verifiedAt, status: 'LIVE', organization_id: null, template_id: 'tpl-1',
    members_enabled: false, single_layouts: null, primary_color: '#123456', display_name: 'Demo Practice',
    wrapper: '<html><head><title>T</title><meta name="robots" content="index, follow"></head><body>{{slot}}</body></html>', header: '', footer: '',
  }],
  pages: [
    { id: 'pg-home', project_id: PROJECT, path: '/', version: 1, status: 'published', generation_status: 'ready', page_type: 'sections', artifact_s3_prefix: null, seo_data: null, updated_at: '2026-11-02', sections: [{ name: 'main', content: '<main>HOME</main>' }] },
    { id: 'pg-calc', project_id: PROJECT, path: '/calc', version: 1, status: 'published', generation_status: 'ready', page_type: 'artifact', artifact_s3_prefix: 'art/calc', seo_data: null, updated_at: '2026-11-02', sections: [] },
  ],
  post_types: [{ id: 'pt-blog', template_id: 'tpl-1', slug: 'blog', name: 'Blog', single_template: [{ name: 'post', content: '<h1>{{post.title}}</h1>{{post.content}}' }] }],
  posts: [{ id: 'p1', project_id: PROJECT, post_type_id: 'pt-blog', slug: 'hello', status: 'published', sort_order: 0, title: 'POST_TITLE', content: '<p>POST_BODY</p>', excerpt: '', featured_image: null, custom_fields: {}, seo_data: { robots: 'index, follow' }, created_at: '2026-11-01', updated_at: '2026-11-02', published_at: '2026-11-01' }],
  post_blocks: [], menus: [], menu_items: [], header_footer_code: [], website_integrations: [], redirects: [],
  post_category_assignments: [], post_tag_assignments: [], site_page_access: [], site_page_access_groups: [],
  site_post_access: [], site_post_access_groups: [], site_member_sessions: [], project_domain_redirects: [],
});
function columnOf(table, column) {
  if (/^(post_types|pt)\.slug$/.test(column) && table !== 'post_types') return 'type_slug';
  return column.replace(/^[a-z_]+\./, '');
}
function rowsOf(table) {
  const all = tables();
  const rows = all[table] || [];
  if (table === 'posts') {
    const types = new Map(all.post_types.map((t) => [t.id, t.slug]));
    return rows.map((r) => ({ ...r, type_slug: types.get(r.post_type_id), post_type_slug: types.get(r.post_type_id) }));
  }
  return rows.map((r) => ({ ...r }));
}
function fakeDb(expr) {
  const table = String(expr).replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  let rows = rowsOf(table); let countAs = null; let limit = null;
  const equal = (c, v) => { const k = columnOf(table, c); rows = rows.filter((r) => !(k in r) || r[k] === v); };
  const run = () => (countAs ? [{ [countAs]: String(rows.length) }] : limit === null ? rows : rows.slice(0, limit));
  const chain = {
    where: (c, ...rest) => { if (c && typeof c === 'object') for (const [k, v] of Object.entries(c)) equal(k, v); else if (typeof c === 'string' && rest.length === 1) equal(c, rest[0]); return chain; },
    whereIn: (c, vals) => { const k = columnOf(table, c); rows = rows.filter((r) => !(k in r) || vals.includes(r[k])); return chain; },
    whereNotIn: (c, vals) => { const k = columnOf(table, c); rows = rows.filter((r) => !vals.includes(r[k])); return chain; },
    whereNull: (c) => { const k = columnOf(table, c); rows = rows.filter((r) => r[k] == null); return chain; },
    whereNotNull: (c) => { const k = columnOf(table, c); rows = rows.filter((r) => r[k] != null); return chain; },
    whereExists: () => chain, whereColumn: () => chain, whereRaw: () => chain, join: () => chain, leftJoin: () => chain,
    select: () => chain, distinct: () => chain, orderBy: () => chain, orderByRaw: () => chain, offset: () => chain,
    limit: (v) => { limit = v; return chain; }, count: (e) => { countAs = String(e).split(' as ')[1]; return chain; },
    first: async () => run()[0],
    then: (res, rej) => Promise.resolve().then(run).then(res, rej),
  };
  for (const m of ['insert', 'update', 'del', 'delete', 'truncate']) chain[m] = () => { throw new Error(`no ${m}`); };
  return chain;
}
fakeDb.raw = (s) => s; fakeDb.fn = { now: () => 'now()' };
const store = new Map();
database.getDb = () => fakeDb;
redisLib.getRedis = () => ({
  get: async (k) => store.get(k) ?? null,
  set: async (k, v) => { store.set(k, v); return 'OK'; },
  incr: async (k) => { const n = (parseInt(store.get(k) ?? '0', 10) || 0) + 1; store.set(k, String(n)); return n; },
  del: async (k) => (store.delete(k) ? 1 : 0),
});
GenerationRenderModel.publishedRunIds = async () => [];
const ART = { 'index.html': '<!doctype html><html><head><title>Calc</title></head><body><div id="root"></div></body></html>' };
globalThis.fetch = async (url) => {
  const file = String(url).split('/art/calc/')[1];
  if (file && ART[file] !== undefined) return new Response(ART[file], { status: 200 });
  return new Response('nf', { status: 404 });
};

const { extractSubdomain } = require('../dist/middleware/subdomain');
const { siteRoute } = require('../dist/routes/site');
let server;

before(async () => {
  const app = express();
  app.use(extractSubdomain);
  app.get('*', (req, res, next) => { siteRoute(req, res).catch(next); });
  app.use((_error, _req, res, _next) => { res.status(500).send('Renderer failure'); });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  database.getDb = originals.getDb;
  redisLib.getRedis = originals.getRedis;
  globalThis.fetch = originals.fetch;
  GenerationRenderModel.publishedRunIds = originals.publishedRunIds;
});

function request(host, path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path, headers: { host } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject);
  });
}
const robotsMetas = (html) => html.match(/<meta\s+[^>]*name=["']?robots["']?[^>]*>/gi) || [];

test('3. a not-live single post and artifact page each carry exactly one noindex robots meta and the header', async () => {
  verifiedAt = null;
  store.clear();
  for (const [path, marker] of [['/blog/hello', 'POST_BODY'], ['/calc', 'id="root"']]) {
    const response = await request('demo.sites.getalloro.com', path);
    assert.equal(response.status, 200, path);
    assert.ok(response.body.includes(marker), path);
    assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow', path);
    assert.deepEqual(robotsMetas(response.body), ['<meta name="robots" content="noindex, nofollow">'], path);
  }
});

test('6. the same single post and artifact page on a live site keep their own robots meta and get no header', async () => {
  verifiedAt = '2026-12-01';
  store.clear();
  for (const path of ['/blog/hello', '/calc']) {
    const response = await request('new.test', path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers['x-robots-tag'], undefined, path);
    assert.ok(robotsMetas(response.body).every((tag) => !/noindex/i.test(tag)), path);
  }
});
