const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, beforeEach, after, test } = require('node:test');
const express = require('express');
const HOST = 'workspace.example.test', TOKEN = 'synthetic_native_member_token_1234567890';
const E = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', C = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let upstream, server, origin, answer; const calls = [];
const headers = { host: HOST, origin: `https://${HOST}`, cookie: `alloro_member=${TOKEN}`, 'content-type': 'application/json',
  'x-alloro-member-token': 'forged', 'x-alloro-site-host': 'foreign.example.test', 'x-alloro-renderer-secret': 'forged' };
before(async () => {
  upstream = http.createServer((req, res) => {
    let raw = ''; req.on('data', chunk => { raw += chunk; }); req.on('end', () => {
      calls.push({ path: req.url, method: req.method, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
      res.end(answer.raw ?? JSON.stringify(answer.body));
    });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  process.env.SITE_MEMBERS_RENDERER_SECRET = 'owned-synthetic-renderer-secret';
  const app = express(); app.use(require('../dist/routes/members').membersRouter);
  app.use((_req, res) => res.status(599).send('unexpected fallthrough'));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); origin = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => { calls.length = 0; answer = { status: 200, body: { success: true, data: { observed: true }, error: null }, headers: {} }; });
after(async () => { server.closeAllConnections(); upstream.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]); });
async function request(method, path, body, extra = {}) {
  const raw = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(origin + '/_members/workspaces' + path, { method,
      headers: { ...headers, ...extra, ...(raw !== undefined ? { 'content-length': Buffer.byteLength(raw) } : {}) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: { get: key => res.headers[key.toLowerCase()] ?? null },
        json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    }); req.on('error', reject); req.end(raw);
  });
}
function privateAnswer(res) {
  assert.equal(res.headers.get('cache-control'), 'private, no-store'); assert.match(res.headers.get('x-robots-tag'), /noindex/);
  assert.match(res.headers.get('vary'), /Cookie/i); assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
}
const goal = { expectedRevision: 0, targetMinor: '9007199254740993', raisedMinor: '1', currency: 'kwd', periodStart: '2026-12-01', periodEnd: '2026-12-31' };
const cases = [
  ['GET', '?page=2&limit=10', '/list', undefined, { page: '2', limit: '10' }],
  ['GET', `/${E}`, '/read', undefined, { engagementId: E }],
  ...['tasks', 'milestones', 'requests', 'documents'].map(kind => ['GET', `/${E}/${kind}?page=1`, `/${kind}/list`, undefined, { engagementId: E, page: '1' }]),
  ['GET', `/${E}/documents/${C}/versions`, '/documents/versions/list', undefined, { engagementId: E, documentId: C }],
  ['POST', `/${E}/tasks`, '/tasks/create', { title: 'Synthetic', description: null, dueDate: null, milestoneId: null, owner: { kind: 'contact', memberId: C } }],
  ['POST', `/${E}/tasks/${C}`, '/tasks/update', { expectedRevision: 3, state: 'done' }, { engagementId: E, taskId: C, expectedRevision: 3, state: 'done' }],
  ['POST', `/${E}/milestones`, '/milestones/create', { title: 'Synthetic', dueDate: null }],
  ['POST', `/${E}/milestones/${C}`, '/milestones/update', { expectedRevision: 2, state: 'done' }, { engagementId: E, milestoneId: C, expectedRevision: 2, state: 'done' }],
  ['POST', `/${E}/requests`, '/requests/create', { title: 'Synthetic', instructions: null, dueDate: null, taskId: null, milestoneId: null }],
  ['POST', `/${E}/requests/${C}`, '/requests/update', { expectedRevision: 2, state: 'accepted' }, { engagementId: E, requestId: C, expectedRevision: 2, state: 'accepted' }],
  ['POST', `/${E}/versions/${C}/review`, '/documents/review', { expectedRevision: 4, state: 'needs_revision' }, { engagementId: E, versionId: C, expectedRevision: 4, state: 'needs_revision' }],
  ['GET', `/${E}/goal`, '/goals/read', undefined, { engagementId: E }],
  ['POST', `/${E}/goal`, '/goals/update', { goal }],
];
for (const [method, path, native, body, expected] of cases) test(`fixed ${method} ${native}`, async () => {
  const res = await request(method, path, body); assert.equal(res.status, 200); privateAnswer(res); assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST'); assert.equal(calls[0].path, '/api/site-members-public/workspaces' + native);
  assert.deepEqual(calls[0].body, expected ?? { ...body, engagementId: E });
  assert.equal(calls[0].headers['x-alloro-member-token'], TOKEN); assert.equal(calls[0].headers['x-alloro-site-host'], HOST);
  assert.equal(calls[0].headers['x-alloro-renderer-secret'], 'owned-synthetic-renderer-secret'); assert.equal(calls[0].headers.cookie, undefined);
});
test('missing cookie, foreign Origin and non-JSON refuse before forwarding', async () => {
  for (const [extra, status] of [[{ cookie: '' }, 401], [{ origin: 'https://foreign.example.test' }, 403], [{ origin: 'null' }, 403], [{ 'content-type': 'text/plain' }, 403]]) {
    const res = await request('POST', `/${E}/tasks`, {}, extra); assert.equal(res.status, status); privateAnswer(res);
  }
  assert.equal(calls.length, 0);
});
test('strict transport keys and unsupported methods/paths never become a generic proxy', async () => {
  for (const [method, path, body, status] of [
    ['POST', `/${E}/tasks`, { engagementId: C, title: 'bad selector' }, 400],
    ['POST', `/${E}/tasks`, { organizationId: 9 }, 400], ['POST', `/${E}/goal`, { goal: { ...goal, actor: C } }, 400],
    ['POST', `/${E}/versions/${C}/review`, { expectedRevision: 2, state: 'released' }, 400],
    ['GET', `/${E}?siteId=${C}`, undefined, 400], ['GET', '?memberId=foreign', undefined, 400],
    ['GET', `/${E}/unknown`, undefined, 404], ['POST', '', {}, 404], ['DELETE', `/${E}/tasks/${C}`, undefined, 404],
    ['HEAD', `/${E}`, undefined, 404], ['GET', `/${E}/audit`, undefined, 404], ['POST', `/${E}/file-link`, {}, 404],
  ]) { const res = await request(method, path, body); assert.equal(res.status, status, path); privateAnswer(res); }
  assert.equal(calls.length, 0);
});
test('8 KiB parser and malformed JSON fail privately without forwarding', async () => {
  for (const [body, status] of [['{', 400], [JSON.stringify({ title: 'x'.repeat(8192) }), 413]]) {
    const res = await request('POST', `/${E}/tasks`, body); assert.equal(res.status, status); privateAnswer(res);
  }
  assert.equal(calls.length, 0);
});
test('native denial/conflict/rate status and complete envelope retain privacy', async () => {
  for (const status of [401, 403, 404, 409, 429, 503]) {
    answer = { status, headers: { 'retry-after': '60' }, body: { success: false, data: null, error: { code: 'NATIVE_REFUSAL', message: 'Synthetic refusal' } } };
    const res = await request('GET', `/${E}`); assert.equal(res.status, status); privateAnswer(res);
    assert.equal(res.headers.get('retry-after'), '60'); assert.equal((await res.json()).data, null);
  }
});
test('incomplete and redirected upstream answers fail closed', async () => {
  for (const value of [{ status: 200, body: { success: true } }, { status: 302, body: { success: true, data: {}, error: null }, headers: { location: 'https://foreign.example.test' } }]) {
    answer = { headers: {}, ...value }; const res = await request('GET', `/${E}`); assert.equal(res.status, 503); privateAnswer(res);
    assert.equal(res.headers.get('location'), null);
  }
});
