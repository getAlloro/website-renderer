const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// Member agreements over HTTP (getAlloro/alloro plans/12112026-contracts-agreements-s2, T7): the same-origin
// /_members/agreements routes against a stand-in for the Alloro app. The app decides which agreements are
// hers; these routes check each field, forward only the named fields with the session cookie's token and
// the secret, and pass the answer through, private and uncached.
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

const AGREEMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const HASH = 'a'.repeat(64);
const JSON_WRITE = { cookie: `alloro_member=${TOKEN}`, 'content-type': 'application/json', origin: `https://${SITE}` };

function assertPrivate(res, where) {
  assert.equal(res.headers['cache-control'], 'private, no-store', where);
  assert.match(String(res.headers.vary || ''), /Cookie/i, where);
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow', where);
}

test('the list asks the app once with the secret, the site host and the session token, and no body fields', async () => {
  const res = await request('POST', '/_members/agreements', { headers: JSON_WRITE, body: { memberId: 'someone-else' } });
  assert.equal(res.status, 200);
  assertPrivate(res, 'list');
  assert.equal(upstreamCalls.length, 1);
  const [call] = upstreamCalls;
  assert.equal(call.url, '/api/site-members-public/agreements');
  assert.equal(call.headers['x-alloro-renderer-secret'], SECRET);
  assert.equal(call.headers['x-alloro-site-host'], SITE);
  assert.equal(call.headers['x-alloro-member-token'], TOKEN);
  assert.deepEqual(call.body, {});
  assert.equal(call.headers['x-alloro-visitor-agent'], undefined, 'only the signature carries the browser');
});

test('open forwards only the lower-cased id', async () => {
  const res = await request('POST', '/_members/agreements/open', { headers: JSON_WRITE, body: { id: AGREEMENT_ID.toUpperCase(), projectId: 'x' } });
  assert.equal(res.status, 200);
  assertPrivate(res, 'open');
  assert.equal(upstreamCalls[0].url, '/api/site-members-public/agreements/open');
  assert.deepEqual(upstreamCalls[0].body, { id: AGREEMENT_ID });
});

test('open with an id that is not an id answers 404 without asking the app', async () => {
  const res = await request('POST', '/_members/agreements/open', { headers: JSON_WRITE, body: { id: '../../admin' } });
  assert.equal(res.status, 404);
  assert.equal(res.json.error.code, 'AGREEMENT_NOT_FOUND');
  assertPrivate(res, 'bad id');
  assert.equal(upstreamCalls.length, 0);
});

test('sign forwards exactly id, hash, consent and the trimmed name', async () => {
  const res = await request('POST', '/_members/agreements/sign', {
    headers: { ...JSON_WRITE, 'user-agent': 'Mozilla/5.0 (Member Phone)' },
    body: { id: AGREEMENT_ID, documentSha256: HASH, hasConsented: true, typedName: '  Pat Rivera  ', signerAuth: 'email_link', drawnPng: 'x' },
  });
  assert.equal(upstreamCalls[0].headers['x-alloro-visitor-agent'], 'Mozilla/5.0 (Member Phone)');
  assert.equal(res.status, 200);
  assertPrivate(res, 'sign');
  assert.equal(upstreamCalls[0].url, '/api/site-members-public/agreements/sign');
  assert.deepEqual(upstreamCalls[0].body, { id: AGREEMENT_ID, documentSha256: HASH, hasConsented: true, typedName: 'Pat Rivera' });
});

test('sign without consent, without a name, with a bad hash or a too-long name answers 400 without asking the app', async () => {
  const good = { id: AGREEMENT_ID, documentSha256: HASH, hasConsented: true, typedName: 'Pat' };
  for (const body of [
    { ...good, hasConsented: false },
    { ...good, hasConsented: 'true' },
    { ...good, typedName: '   ' },
    { ...good, typedName: 'x'.repeat(201) },
    { ...good, documentSha256: 'nothex' },
  ]) {
    const res = await request('POST', '/_members/agreements/sign', { headers: JSON_WRITE, body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(upstreamCalls.length, 0);
});

test("the app's 401 and 404 pass through unchanged", async () => {
  upstreamAnswer = () => ({ status: 404, body: { success: false, data: null, error: { code: 'AGREEMENT_NOT_FOUND', message: 'This agreement is not available.' } } });
  const res = await request('POST', '/_members/agreements/open', { headers: JSON_WRITE, body: { id: AGREEMENT_ID } });
  assert.equal(res.status, 404);
  assert.equal(res.json.error.message, 'This agreement is not available.');
  upstreamAnswer = () => ({ status: 401, body: { success: false, data: null, error: { code: 'SITE_MEMBERS_UNAUTHENTICATED', message: 'Sign in.' } } });
  const signedOut = await request('POST', '/_members/agreements', { headers: JSON_WRITE, body: {} });
  assert.equal(signedOut.status, 401);
});

test('another site cannot post to the sign route', async () => {
  const res = await request('POST', '/_members/agreements/sign', {
    headers: { ...JSON_WRITE, origin: 'https://evil.test' },
    body: { id: AGREEMENT_ID, documentSha256: HASH, hasConsented: true, typedName: 'Pat' },
  });
  assert.equal(res.status, 403);
  assert.equal(upstreamCalls.length, 0);
});
