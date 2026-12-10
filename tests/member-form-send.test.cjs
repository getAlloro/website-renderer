const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// Members-only form sends over HTTP (getAlloro/alloro plans/12082026-member-form-group-gate, B6): the
// same-origin /_members/forms/submit route against a stand-in for the Alloro app. The app decides who
// may send; this route checks each field, forwards only the named fields with the session cookie's
// token and the secret, and passes the answer through, private and uncached.
// Nothing here connects to a real database, Redis or app.

const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const SECRET = 'test-renderer-secret';
const SITE = 'www.members.test';
const POST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const upstreamCalls = [];
let upstreamAnswer = () => ({ status: 200, body: { success: true, data: {}, error: null } });
let appServer;
let server;

before(async () => {
  appServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const call = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null };
      upstreamCalls.push(call);
      const answer = upstreamAnswer(call);
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body));
    });
  });
  appServer.listen(0, '127.0.0.1');
  await once(appServer, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${appServer.address().port}`;

  const { extractSubdomain } = require('../dist/middleware/subdomain');
  const { membersRouter } = require('../dist/routes/members');
  const app = express();
  app.use(extractSubdomain);
  app.use(membersRouter);
  app.use((_req, res) => { res.status(599).send('fell through to the site route'); });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

after(() => {
  server.close();
  appServer.closeAllConnections();
  appServer.close();
});

beforeEach(() => {
  upstreamCalls.length = 0;
  upstreamAnswer = () => ({ status: 200, body: { success: true, data: {}, error: null } });
  process.env.SITE_MEMBERS_RENDERER_SECRET = SECRET;
});

function request(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const length = payload === undefined ? {} : { 'content-length': Buffer.byteLength(payload) };
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers: { host: SITE, ...length, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const FORM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VERSION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PATH = '/_members/forms/submit';
const JSON_WRITE = { cookie: `alloro_member=${TOKEN}`, 'content-type': 'application/json', origin: `https://${SITE}` };
const SEND = { formId: FORM_ID, formName: 'Member intake', contents: { Name: 'Ana', Notes: 'Hello' } };

function assertPrivate(res, where) {
  assert.equal(res.headers['cache-control'], 'private, no-store', where);
  assert.match(String(res.headers.vary || ''), /Cookie/i, where);
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow', where);
}

test('a send asks the app once with the secret, the site host and the session token, and only the named fields', async () => {
  const res = await request('POST', PATH, {
    headers: JSON_WRITE,
    body: {
      ...SEND,
      formId: FORM_ID.toUpperCase(),
      formVersionId: VERSION_ID,
      formType: 'contact',
      utm_source: 'google',
      first_touch_referrer: 'https://www.google.com/',
      memberId: 'someone-else',
      projectId: 'another-site',
      _hp: '',
    },
  });
  assert.equal(res.status, 200);
  assertPrivate(res, 'allowed');
  assert.equal(upstreamCalls.length, 1);
  const [call] = upstreamCalls;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, '/api/site-members-public/forms/submit');
  assert.equal(call.headers['x-alloro-renderer-secret'], SECRET);
  assert.equal(call.headers['x-alloro-site-host'], SITE);
  assert.equal(call.headers['x-alloro-member-token'], TOKEN);
  assert.deepEqual(call.body, {
    formId: FORM_ID,
    formName: 'Member intake',
    contents: { Name: 'Ana', Notes: 'Hello' },
    formVersionId: VERSION_ID,
    formType: 'contact',
    utm_source: 'google',
    first_touch_referrer: 'https://www.google.com/',
  });
});

test('signed out, the app is still asked without a token, and its 401 passes through', async () => {
  upstreamAnswer = () => ({ status: 401, body: { success: false, data: null, error: { code: 'SITE_MEMBERS_UNAUTHENTICATED', message: 'Sign in.' } } });
  const { cookie: _cookie, ...noCookie } = JSON_WRITE;
  const res = await request('POST', PATH, { headers: noCookie, body: SEND });
  assert.equal(res.status, 401);
  assert.equal(upstreamCalls[0].headers['x-alloro-member-token'], undefined);
  assertPrivate(res, '401');
});

test('refusals pass through with their status and code, and a wait time when the app gives one', async () => {
  for (const [status, code] of [[403, 'SITE_MEMBERS_FORM_FORBIDDEN'], [404, 'SITE_MEMBERS_FORM_NOT_FOUND'], [429, 'RATE_LIMITED']]) {
    upstreamAnswer = () => ({ status, body: { success: false, data: null, error: { code, message: 'Refused.' } } });
    const res = await request('POST', PATH, { headers: JSON_WRITE, body: SEND });
    assert.equal(res.status, status);
    assert.equal(res.json.error.code, code);
    assertPrivate(res, String(status));
  }
});

test('a send with a missing or malformed form id, name or answers is refused here and never reaches the app', async () => {
  const bad = [
    { ...SEND, formId: 'not-a-uuid' },
    { ...SEND, formId: undefined },
    { ...SEND, formName: '   ' },
    { ...SEND, formName: 'x'.repeat(201) },
    { ...SEND, contents: ['an', 'array'] },
    { ...SEND, contents: null },
  ];
  for (const body of bad) {
    const res = await request('POST', PATH, { headers: JSON_WRITE, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assertPrivate(res, 'bad');
  }
  assert.equal(upstreamCalls.length, 0);
});

test('out-of-bounds tracking fields are dropped, not refused', async () => {
  await request('POST', PATH, { headers: JSON_WRITE, body: { ...SEND, utm_source: 'u'.repeat(101), first_touch_referrer: 'r'.repeat(2049), formVersionId: 'nope' } });
  assert.deepEqual(Object.keys(upstreamCalls[0].body).sort(), ['contents', 'formId', 'formName']);
});

test('a send from another site, or not as JSON, is refused before the body is read', async () => {
  const cross = await request('POST', PATH, { headers: { ...JSON_WRITE, origin: 'https://elsewhere.test' }, body: SEND });
  assert.equal(cross.status, 403);
  const form = await request('POST', PATH, { headers: { ...JSON_WRITE, 'content-type': 'application/x-www-form-urlencoded' }, body: 'formId=x' });
  assert.equal(form.status, 403);
  assert.equal(upstreamCalls.length, 0);
});

test('a long answer up to the app cap is accepted; past it, 413', async () => {
  const long = { ...SEND, contents: { Notes: 'a'.repeat(200 * 1024) } };
  assert.equal((await request('POST', PATH, { headers: JSON_WRITE, body: long })).status, 200);
  const tooLong = { ...SEND, contents: { Notes: 'a'.repeat(260 * 1024) } };
  const res = await request('POST', PATH, { headers: JSON_WRITE, body: tooLong });
  assert.equal(res.status, 413);
  assert.equal(upstreamCalls.length, 1);
});

test('other member writes keep the 8 KiB cap', async () => {
  const res = await request('POST', '/_members/code', { headers: JSON_WRITE, body: { email: 'a'.repeat(10 * 1024) } });
  assert.equal(res.status, 413);
});

test('without the secret configured, the answer is 503 and nothing is sent', async () => {
  delete process.env.SITE_MEMBERS_RENDERER_SECRET;
  const res = await request('POST', PATH, { headers: JSON_WRITE, body: SEND });
  assert.equal(res.status, 503);
  assert.equal(upstreamCalls.length, 0);
});
