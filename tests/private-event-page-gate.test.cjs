const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, after, beforeEach, test } = require('node:test');
const express = require('express');
const knex = require('knex');
const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const projects = require('../dist/services/project.service');
const pages = require('../dist/services/page.service');
const redirects = require('../dist/services/redirect.service');
const artifacts = require('../dist/services/artifact.service');
const access = require('../dist/services/member-access.service');

const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const HOST = 'www.synthetic.test';
const PATH = '/events/private-sentinel';
const SENTINELS = ['PRIVATE_EVENT_TITLE', '2040-03-04', 'PRIVATE_EVENT_JSON_LD'];
let project, rules, groups, sessions, failure, cache, reads, artifactReads, server, pageType, assetMissing, currentPagePath;
const columnName = (column) => column.split('.').pop();
const rawPages = () => ['/', currentPagePath || PATH].map(path => ({
  id: path, project_id: project.id, path, status: 'published', page_type: pageType,
  artifact_s3_prefix: 'synthetic-bundle', seo_data: null, sections: [{ name: 'main', content: SENTINELS.join(' ') }],
}));

// Read-only provider seam: actual siteRoute and gate run; filters and scoped joins
// operate on synthetic rows. The independent SQL test below verifies real Knex SQL.
function query(expression) {
  const name = expression.replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  const source = { site_page_access: rules, site_page_access_groups: groups,
    site_member_sessions: sessions, pages: rawPages() };
  let result = [...(source[name] || [])];
  const touched = [name];
  const filter = (column, operator, value) => {
    const key = columnName(column);
    result = result.filter(row => operator === '>' ? row[key] > value : row[key] === value);
  };
  const settle = () => {
    reads.push([...touched]);
    if (failure && touched.includes(failure.table)) throw Object.assign(new Error('synthetic schema unavailable'), { code: failure.code });
    return result;
  };
  const chain = {
    where(column, ...values) {
      if (typeof column === 'object') for (const [key, value] of Object.entries(column)) filter(key, '=', value);
      else filter(column, values.length === 1 ? '=' : values[0], values.length === 1 ? values[0] : values[1]);
      return chain;
    },
    whereIn(column, values) { result = result.filter(row => values.includes(row[columnName(column)])); return chain; },
    whereNull(column) { result = result.filter(row => row[columnName(column)] == null); return chain; },
    whereNotNull(column) { result = result.filter(row => row[columnName(column)] != null); return chain; },
    join: () => chain,
    leftJoin(table) {
      if (name === 'site_page_access') {
        touched.push('site_page_access_groups');
        assert.equal(table, 'website_builder.site_page_access_groups as g');
        result = result.flatMap(row => {
          const links = groups.filter(link => link.page_access_id === row.id && link.project_id === row.project_id);
          return links.length ? links.map(link => ({ ...row, group_id: link.group_id })) : [{ ...row, group_id: null }];
        });
      }
      return chain;
    },
    select: () => chain, orderBy: () => chain,
    first: async () => settle()[0],
    then: (resolve, reject) => { try { return Promise.resolve(settle()).then(resolve, reject); } catch (error) { return Promise.reject(error).then(resolve, reject); } },
  };
  for (const method of ['insert', 'update', 'del', 'delete', 'truncate']) chain[method] = () => { throw new Error('renderer mutation refused'); };
  return chain;
}
query.fn = { now: () => '2026-12-10' };
query.raw = () => '1';
database.getDb = () => query;
redis.getRedis = () => ({ get: async key => cache.get(key) ?? null, set: async (key, value) => cache.set(key, value) });
projects.getProjectByCustomDomain = async host => host === HOST ? project : null;
pages.hasPublishedPages = async () => true;
pages.getPageToRender = async (_id, path) => rawPages().find(row => row.path === path) || null;
pages.isArtifactPath = async () => true;
pages.getArtifactPageByPrefix = async (_id, path) => path.startsWith(PATH + '/') ? { page: rawPages()[1], subPath: path.slice(PATH.length + 1) } : null;
redirects.resolveRedirect = async () => null;
artifacts.fetchArtifactIndexHtml = async () => {
  artifactReads.push('html');
  return `<html><head><title>${SENTINELS[0]}</title><script type="application/ld+json">{"name":"${SENTINELS[2]}"}</script></head><body>${SENTINELS[1]}</body></html>`;
};
artifacts.fetchArtifactAsset = async () => { artifactReads.push('asset'); if (assetMissing) return null; return { buffer: Buffer.from(SENTINELS.join(' ')), contentType: 'text/plain' }; };
const { siteRoute } = require('../dist/routes/site');

before(async () => {
  const app = express();
  app.use((_req, res, next) => { res.locals.customDomain = HOST; next(); });
  app.get('*', (req, res, next) => { siteRoute(req, res).catch(next); });
  // Deliberately no privacy headers: production siteRoute must supply them.
  app.use((_error, _req, res, _next) => res.status(500).type('text/plain').send('Renderer failure'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(() => server.close());
beforeEach(() => {
  project = { id: 'site-a', members_enabled: true, custom_domain: 'synthetic.test', custom_domain_alt: HOST, domain_verified_at: '2026-01-01',
    template_id: null, header: '', footer: '', wrapper: '<html><head></head><body>{{slot}}</body></html>' };
  rules = [{ id: 'rule-a', project_id: project.id, path: PATH, require_groups: true }];
  groups = [{ page_access_id: 'rule-a', project_id: project.id, group_id: 'group-a' }];
  pageType = 'artifact'; assetMissing = false; currentPagePath = PATH;
  sessions = []; failure = null; cache = new Map(); reads = []; artifactReads = [];
  access.resetMemberAccessMemo();
});
function member(group = 'group-a', overrides = {}) {
  sessions = [{ member_id: 'member-a', group_id: group, project_id: project.id,
    token_hash: access.hashSessionToken(TOKEN), revoked_at: null, expires_at: '2040-01-01', status: 'active', ...overrides }];
}
function request(path = PATH, cookie = TOKEN) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port: server.address().port, path,
      headers: { host: HOST, ...(cookie ? { cookie: `alloro_member=${cookie}` } : {}) } }, res => {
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
  assert.match(response.headers.vary, /Cookie/);
}
function noEvent(response) {
  for (const marker of SENTINELS) assert.equal(response.body.includes(marker), false, marker);
  assert.deepEqual(artifactReads, [], 'refusal occurs before artifact HTML/file fetch');
}

test('strict empty rule denies every active member while legacy empty rule allows', async () => {
  groups = []; member(null);
  const denied = await request(); privateResponse(denied, 403); noEvent(denied);
  const xml = await request('/sitemap.xml', null);
  assert.equal(xml.status, 200); assert.doesNotMatch(xml.body, /private-sentinel/);
  rules[0].require_groups = false;
  const allowed = await request(); privateResponse(allowed, 200);
  for (const marker of SENTINELS) assert.match(allowed.body, new RegExp(marker));
  assert.match(allowed.body, /<meta name="robots" content="noindex, nofollow">/);
});
test('anonymous and wrong-group refusals are private before assembly', async () => {
  const signedOut = await request(PATH + '?tab=2', null); privateResponse(signedOut, 302); noEvent(signedOut);
  assert.equal(signedOut.headers.location, '/member-login?next=%2Fevents%2Fprivate-sentinel%3Ftab%3D2');
  member('other'); const wrong = await request(); privateResponse(wrong, 403); noEvent(wrong);
});
for (const [label, override] of [['foreign site', { project_id: 'site-b' }], ['revoked', { revoked_at: '2026-12-09' }], ['expired', { expires_at: '2026-01-01' }], ['inactive', { status: 'inactive' }]]) {
  test(`${label} session never opens private HTML`, async () => {
    member('group-a', override); const response = await request(); privateResponse(response, 302); noEvent(response);
  });
}
test('same-site group links cannot be replaced by another tenant using the same rule id', async () => {
  groups = [{ page_access_id: 'rule-a', project_id: 'site-b', group_id: 'group-a' }]; member();
  const response = await request(); privateResponse(response, 403); noEvent(response);
});
test('allowed group receives private HTML and assets; wrong group cannot fetch assets', async () => {
  member(); privateResponse(await request(), 200); privateResponse(await request(PATH + '/assets/file.js'), 200);
  artifactReads = []; member('other'); const denied = await request(PATH + '/assets/file.js'); privateResponse(denied, 403); noEvent(denied);
});
test('normal saved HTML uses the same strict gate before assembly', async () => {
  pageType = 'sections'; member(); groups = [];
  const denied = await request(); privateResponse(denied, 403); noEvent(denied);
  groups = [{ page_access_id: 'rule-a', project_id: project.id, group_id: 'group-a' }];
  const allowed = await request(); privateResponse(allowed, 200);
  for (const marker of SENTINELS) assert.match(allowed.body, new RegExp(marker));
});
test('authorized private asset miss remains a private 404', async () => {
  member(); assetMissing = true;
  const response = await request(PATH + '/assets/missing/file.js'); privateResponse(response, 404);
  assert.deepEqual(artifactReads, ['asset']);
});
test('off negative lookup then on/publication/off cannot reopen HTML or warmed sitemap', async () => {
  rules = []; project.members_enabled = false;
  assert.equal((await request()).status, 200);
  const warm = await request('/sitemap.xml', null); assert.equal(warm.status, 200); assert.match(warm.body, /private-sentinel/);
  const cached = cache.get('sitemap:site-a'); assert.ok(cached);
  project.members_enabled = true;
  rules = [{ id: 'rule-a', project_id: project.id, path: PATH, require_groups: true }];
  member(); privateResponse(await request(), 200);
  project.members_enabled = false; artifactReads = [];
  const hidden = await request(); privateResponse(hidden, 404); noEvent(hidden);
  const xml = await request('/sitemap.xml', null); assert.equal(xml.status, 200); assert.doesNotMatch(xml.body, /private-sentinel/);
  assert.equal(cache.get('sitemap:site-a'), cached, 'fresh ACL filter removes an entry from unchanged warm XML');
});
for (const [table, code] of [['site_page_access', '42P01'], ['site_page_access_groups', '42P01'], ['site_page_access', '42703']]) {
  test(`${table} ${code} fails closed with private generic error`, async () => {
    failure = { table, code }; member();
    const response = await request(); privateResponse(response, 500); noEvent(response);
    assert.equal(response.body, 'Renderer failure');
    assert.doesNotMatch(response.body, /schema|SQL|website_builder/);
  });
}
test('sitemap still excludes a protected path when group schema is unavailable', async () => {
  failure = { table: 'site_page_access_groups', code: '42P01' };
  const response = await request('/sitemap.xml', null);
  assert.equal(response.status, 200); assert.doesNotMatch(response.body, /private-sentinel/);
});
test('warm sitemap cannot escape an ACL table failure or missing required column', async () => {
  rules = []; await request('/sitemap.xml', null);
  for (const code of ['42P01', '42703']) {
    failure = { table: 'site_page_access', code };
    const response = await request('/sitemap.xml', null); privateResponse(response, 500); assert.doesNotMatch(response.body, /private-sentinel|<urlset/);
  }
});
test('page rule and its groups use one real scoped LEFT JOIN statement', async () => {
  const sqlReads = []; const db = knex({ client: 'pg' });
  let joined = [{ id: 'rule-a', path: PATH, require_groups: true, group_id: null }];
  db.client.runner = builder => ({ run: async () => {
    sqlReads.push(builder.toSQL());
    return joined;
  } });
  database.getDb = () => db;
  try {
    assert.deepEqual(await access.getPageAccess('site-a', PATH), { gatedPath: PATH, groupIds: [], requireGroups: true });
    assert.equal(sqlReads.length, 1);
    assert.match(sqlReads[0].sql, /left join "website_builder"\."site_page_access_groups" as "g" on "g"\."page_access_id" = "a"\."id" and "g"\."project_id" = "a"\."project_id"/);
    assert.match(sqlReads[0].sql, /"a"\."require_groups"/);
    assert.match(sqlReads[0].sql, /where "a"\."project_id" = \?/);
    assert.deepEqual(sqlReads[0].bindings, ['site-a']);
    joined = [
      { id: 'parent', path: '/events', require_groups: false, group_id: null },
      { id: 'rule-a', path: PATH, require_groups: true, group_id: 'group-a' },
      { id: 'rule-a', path: PATH, require_groups: true, group_id: 'group-a' },
    ];
    assert.deepEqual(await access.getPageAccess('site-a', PATH + '/assets/file.js'), {
      gatedPath: PATH, groupIds: ['group-a'], requireGroups: true,
    });
    assert.equal(sqlReads.length, 2, 'one complete ACL statement per read, never a second groups query');
  } finally { database.getDb = () => query; await db.destroy(); }
});

for (const path of ['/member-billing', '/member-join/synthetic-plan']) {
  test(`neutral membership utility ${path} stays private with Members off, while explicit owner ACLs still win`, async () => {
    currentPagePath = path; rules = []; project.members_enabled = false;
    const open = await request(path, null); privateResponse(open, 200);
    assert.match(open.body, /<meta name="robots" content="noindex, nofollow">/);
    assert.deepEqual(artifactReads, ['html']);
    artifactReads = []; rules = [{ id: 'owner-rule', project_id: project.id, path, require_groups: true }];
    groups = [{ page_access_id: 'owner-rule', project_id: project.id, group_id: 'group-a' }];
    const denied = await request(path, null); privateResponse(denied, 404); noEvent(denied);
    if (path.startsWith('/member-join/')) {
      rules[0].path = '/member-join';
      const parentDenied = await request(path, null); privateResponse(parentDenied, 404); noEvent(parentDenied);
    }
    project.members_enabled = true;
    const signedOut = await request(path, null); privateResponse(signedOut, 302); noEvent(signedOut);
    member('other'); const wrong = await request(path); privateResponse(wrong, 403); noEvent(wrong);
  });
}
