const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// The member home's content over HTTP (getAlloro/alloro plans/12022026-members-community, T7): the
// same-origin GET /_members/home against a stand-in for the Alloro app. The app decides everything
// (the Community switch, the session, which notes and announcements this member may see); this route
// forwards the session cookie's token with the secret and passes the answer through, private,
// uncached and kept out of search. Nothing here connects to a real database, Redis or app.

const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const SECRET = 'test-renderer-secret';
const SITE = 'www.members.test';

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

function request(method, path, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers: { host: SITE, ...headers } }, (res) => {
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
    req.end();
  });
}

const COOKIE = { cookie: `alloro_member=${TOKEN}` };

function assertPrivate(res, where) {
  assert.equal(res.headers['cache-control'], 'private, no-store', where);
  assert.match(String(res.headers.vary || ''), /Cookie/i, where);
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow', where);
}

test('the home read asks the app once, with the secret, the site host and the session token, and sends no body fields', async () => {
  const home = { firstName: 'Ana', welcomeNotes: [{ body: 'Hello' }], announcements: [], events: null, coursesEnabled: false };
  upstreamAnswer = () => ({ status: 200, body: { success: true, data: home, error: null } });
  const res = await request('GET', '/_members/home?memberId=someone-else&groupId=another-group', { headers: COOKIE });
  assert.equal(res.status, 200);
  assertPrivate(res, 'signed in');
  assert.deepEqual(res.json.data, home);
  assert.equal(upstreamCalls.length, 1);
  const call = upstreamCalls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, '/api/site-members-public/home');
  assert.equal(call.headers['x-alloro-renderer-secret'], SECRET);
  assert.equal(call.headers['x-alloro-site-host'], SITE);
  assert.equal(call.headers['x-alloro-member-token'], TOKEN);
  assert.deepEqual(call.body, {}, 'nothing from the address is forwarded: the app reads the member from the token');
});

test('a signed-out visitor gets the app\'s 401, still private and never cached', async () => {
  upstreamAnswer = () => ({ status: 401, body: { success: false, data: null, error: { code: 'SITE_MEMBERS_SIGN_IN_REQUIRED', message: 'Sign in to open this.' } } });
  const res = await request('GET', '/_members/home');
  assert.equal(res.status, 401);
  assert.equal(res.json.data, null);
  assertPrivate(res, 'signed out');
  assert.equal(upstreamCalls[0].headers['x-alloro-member-token'], undefined);
});

test('Community off answers 404 the same for everyone, and 429 passes through', async () => {
  for (const status of [404, 429]) {
    upstreamAnswer = () => ({ status, body: { success: false, data: null, error: { code: 'X', message: 'Refused.' } } });
    const res = await request('GET', '/_members/home', { headers: COOKIE });
    assert.equal(res.status, status);
    assert.equal(res.json.success, false);
    assertPrivate(res, String(status));
  }
});

test('with no secret configured the app is never asked', async () => {
  delete process.env.SITE_MEMBERS_RENDERER_SECRET;
  const res = await request('GET', '/_members/home', { headers: COOKIE });
  assert.equal(res.status, 503);
  assert.equal(upstreamCalls.length, 0);
  assertPrivate(res, 'unavailable');
});

test('only GET reaches the home read', async () => {
  const res = await request('POST', '/_members/home', { headers: { ...COOKIE, 'content-type': 'application/json', origin: `https://${SITE}` } });
  assert.notEqual(res.status, 200);
  assert.equal(upstreamCalls.length, 0);
});
