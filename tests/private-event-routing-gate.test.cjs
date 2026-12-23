const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, after, beforeEach, test } = require('node:test');
const express = require('express');
const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const projects = require('../dist/services/project.service');
const pages = require('../dist/services/page.service');
const redirects = require('../dist/services/redirect.service');
const misses = require('../dist/services/page-miss.service');
const access = require('../dist/services/member-access.service');

const HOST = 'canonical.synthetic.test', ALT = 'alternate.synthetic.test', OLD = 'former.synthetic.test';
const PATH = '/events/private-sentinel';
const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const SENTINELS = ['PRIVATE_EVENT_TITLE', '2040-03-04', 'PRIVATE_EVENT_JSON_LD'];
const SCENARIOS = ['canonical', 'trailing', 'configured', 'not-ready', 'tombstone', 'old-domain'];
let project, rules, sessions, failure, isPublished, configuredRedirect, reads, pageReads, oldDomain, server;

// The real gate runs through a read-only synthetic provider. No live database,
// provider or application service is started by this actual-route HTTP harness.
function query(expression) {
  const table = expression.replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  assert.ok(['site_page_access', 'site_member_sessions'].includes(table), `Unexpected database read: ${table}`);
  let result = [...(table === 'site_page_access' ? rules : sessions)];
  const filter = (column, operator, value) => {
    const key = column.split('.').pop();
    result = result.filter(row => operator === '>' ? row[key] > value : row[key] === value);
  };
  const settle = () => {
    reads.push(table);
    if (failure) throw Object.assign(new Error('synthetic query failure'), { code: failure });
    return result;
  };
  const chain = {
    where(column, ...values) {
      if (typeof column === 'object') for (const [key, value] of Object.entries(column)) filter(key, '=', value);
      else filter(column, values.length === 1 ? '=' : values[0], values.length === 1 ? values[0] : values[1]);
      return chain;
    },
    whereNull(column) { result = result.filter(row => row[column.split('.').pop()] == null); return chain; },
    join: () => chain, leftJoin: () => chain, select: () => chain,
    then: (resolve, reject) => { try { return Promise.resolve(settle()).then(resolve, reject); } catch (error) { return Promise.reject(error).then(resolve, reject); } },
  };
  for (const method of ['insert', 'update', 'delete', 'del', 'truncate']) chain[method] = () => { throw new Error('Renderer mutation refused'); };
  return chain;
}
query.raw = sql => sql;
query.fn = { now: () => '2026-12-10' };
database.getDb = () => query;
redis.getRedis = () => ({ get: async () => null, set: async () => undefined });
projects.getProjectByCustomDomain = async host => host === HOST || host === ALT ? project : null;
projects.getProjectByPendingDomain = async () => null;
projects.getDomainRedirectTarget = async host => oldDomain && host === OLD ? project : null;
projects.getArchivedProjectByCustomDomain = async () => null;
pages.hasPublishedPages = async () => isPublished;
pages.getPageToRender = async () => { pageReads += 1; return null; };
pages.getArtifactPageByPrefix = async () => null;
pages.isArtifactPath = async () => false;
redirects.resolveRedirect = async () => configuredRedirect;
misses.recordPageMiss = () => undefined;
const { siteRoute } = require('../dist/routes/site');

before(async () => {
  const app = express();
  app.use((req, res, next) => { res.locals.customDomain = req.headers.host; next(); });
  app.get('*', (req, res, next) => siteRoute(req, res).catch(next));
  app.use((_error, _req, res, _next) => res.status(500).type('text/plain').send('Renderer failure'));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
});
after(() => new Promise(resolve => server.close(resolve)));
beforeEach(() => {
  project = { id: 'synthetic-site', custom_domain: HOST, custom_domain_alt: ALT, domain_verified_at: '2026-01-01', members_enabled: true, template_id: null, display_name: 'Synthetic' };
  rules = [{ id: 'rule-a', project_id: project.id, path: PATH, require_groups: true, group_id: 'allowed' }];
  sessions = []; failure = null; isPublished = true; configuredRedirect = null; oldDomain = false; reads = []; pageReads = 0;
  access.resetMemberAccessMemo();
});
function member(group = 'allowed') {
  sessions = [{ member_id: 'member-a', group_id: group, project_id: project.id, token_hash: access.hashSessionToken(TOKEN), revoked_at: null, expires_at: '2099-01-01', status: 'active' }];
}
function scenario(name) {
  if (name === 'configured') configuredRedirect = { type: 301, to_path: '/public-destination' };
  if (name === 'not-ready') isPublished = false;
  if (name === 'old-domain') oldDomain = true;
  return { host: name === 'canonical' ? ALT : name === 'old-domain' ? OLD : HOST, path: name === 'trailing' ? PATH + '/' : PATH };
}
function request({ host = HOST, path = PATH } = {}, token = null) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port: server.address().port, path, headers: { host, ...(token ? { cookie: `alloro_member=${token}` } : {}) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    }); req.on('error', reject);
  });
}
function privateResponse(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
  assert.match(response.headers.vary || '', /Cookie/);
  for (const sentinel of SENTINELS) assert.equal(response.body.includes(sentinel), false);
  assert.equal(reads.filter(table => table === 'site_page_access').length, 1, 'one fresh page gate, reused later');
}
function publicResponse(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['x-robots-tag'], undefined);
  assert.doesNotMatch(response.headers.vary || '', /Cookie/);
}

for (const name of SCENARIOS) {
  for (const mode of ['off', 'anonymous', 'wrong-group']) {
    test(`${name}: ${mode} cannot escape the protected page gate`, async () => {
      const target = scenario(name);
      if (mode === 'off') project.members_enabled = false;
      if (mode === 'wrong-group') member('other');
      const response = await request(target, mode === 'wrong-group' ? TOKEN : null);
      privateResponse(response, mode === 'off' ? 404 : mode === 'anonymous' ? 302 : 403);
      if (mode === 'anonymous') assert.equal(response.headers.location, '/member-login?next=' + encodeURIComponent(target.path));
      else assert.equal(response.headers.location, undefined);
      assert.equal(pageReads, 0, 'refusal precedes private page content reads');
    });
  }
}
for (const name of ['canonical', 'trailing', 'configured', 'old-domain']) {
  test(`${name}: an authorized private redirect remains private and reuses its one gate`, async () => {
    member(); const target = scenario(name);
    const response = await request(target, TOKEN); privateResponse(response, 301);
    const location = name === 'trailing' ? PATH : name === 'configured' ? '/public-destination' : `https://${HOST}${PATH}`;
    assert.equal(response.headers.location, location);
  });
}
for (const name of ['not-ready', 'tombstone']) {
  test(`${name}: an authorized missing private target is still a private generic 404`, async () => {
    member(); privateResponse(await request(scenario(name), TOKEN), 404);
  });
}
for (const code of ['42P01', '42703', '57014']) {
  test(`${code}: a failed fresh ACL read cannot return a configured redirect or stale page`, async () => {
    const target = scenario('configured'); failure = code;
    const response = await request(target); privateResponse(response, 500);
    assert.equal(response.headers.location, undefined); assert.equal(response.body, 'Renderer failure'); assert.equal(pageReads, 0);
  });
}
for (const name of SCENARIOS) {
  test(`${name}: ordinary public routing stays unchanged`, async () => {
    rules = []; const target = scenario(name); const response = await request(target);
    publicResponse(response, ['not-ready', 'tombstone'].includes(name) ? 404 : 301);
    if (name === 'old-domain') assert.match(response.headers['cache-control'], /^public, max-age=\d+$/);
    else assert.equal(response.headers['cache-control'], undefined);
    if (['canonical', 'old-domain'].includes(name)) assert.equal(response.headers.location, `https://${HOST}${PATH}`);
    if (name === 'trailing') assert.equal(response.headers.location, PATH);
    if (name === 'configured') assert.equal(response.headers.location, '/public-destination');
    assert.equal(reads.filter(table => table === 'site_member_sessions').length, 0);
  });
}
test('never-gated sign-in, application and robots routes do not acquire a page gate or private headers', async () => {
  for (const path of ['/member-login', '/member-apply', '/robots.txt']) {
    const response = await request({ path }); publicResponse(response, path === '/robots.txt' ? 200 : 404);
  }
  assert.deepEqual(reads, []);
});
