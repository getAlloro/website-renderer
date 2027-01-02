const assert = require('node:assert/strict');
const { before, beforeEach, after, test } = require('node:test');
const { once } = require('node:events');
const http = require('node:http');
const express = require('express');
const bindings = require('../dist/services/organization-app.service');
const { APP_CSS, APP_JS } = require('../dist/services/organization-app-assets');
const { organizationAppRoute } = require('../dist/routes/organization-app');
const { membersRouter } = require('../dist/routes/members');

const HOST = 'site.example.test';
const PAGE = '/member-home?app-review=1';
const API = '/_members/app-review/';
const TOKEN = 'private_member_synthetic_token';
const signedIn = { cookie: 'alloro_member=' + TOKEN };
const json = { ...signedIn, origin: 'https://' + HOST, 'content-type': 'application/json' };
const ok = data => ({ success: true, data, error: null });
const refusal = { success: false, data: null, error: { code: 'UNAVAILABLE', message: 'Unavailable' } };
const calls = [];
let server, upstream, binding, answer;

before(async () => {
  bindings.appBindingForHost = async () => binding;
  upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const call = { method: req.method, path: req.url, headers: req.headers, body: body && JSON.parse(body) };
    calls.push(call);
    const [status, payload] = answer(call);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  process.env.API_BASE_URL = 'http://127.0.0.1:' + upstream.address().port;
  process.env.SITE_MEMBERS_RENDERER_SECRET = 'synthetic-renderer-secret';
  const site = express();
  site.use(organizationAppRoute);
  site.use(membersRouter);
  site.use((_req, res) => res.send('ordinary website'));
  server = site.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

after(async () => {
  for (const listener of [server, upstream]) {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
  }
});

beforeEach(() => {
  calls.length = 0;
  binding = { mode: 'website', appHost: false };
  answer = () => [200, ok({ signedIn: true, appReview: true })];
});

function request(path, headers = signedIn, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers: { host: HOST, ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', part => { text += part; });
      res.on('end', () => resolve({ text, headers: res.headers, status: res.statusCode }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

function privateOnly(response) {
  assert.match(response.headers['cache-control'], /private, no-store/);
  assert.match(response.headers.vary, /Cookie/);
  assert.match(response.headers['x-robots-tag'], /noindex/);
}

test('the existing website login keeps the exact local return path and host-only session', async () => {
  const login = await request(PAGE, {});
  privateOnly(login);
  assert.equal(login.status, 302);
  assert.equal(login.headers.location, '/member-login?next=' + encodeURIComponent(PAGE));
  assert.equal(calls.length, 0);
  const next = new URL(login.headers.location, json.origin).searchParams.get('next');
  answer = call => [200, ok({ token: TOKEN, next: call.body.next })];
  const verified = await request('/_members/verify', json, 'POST', { email: 'test@example.test', code: '123456', next });
  assert.equal(verified.status, 200);
  assert.deepEqual(JSON.parse(verified.text).data, { next: PAGE });
  const cookie = verified.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.doesNotMatch(cookie, /Domain=/i);
  answer = () => [401, refusal];
  const expired = await request(PAGE, { cookie: cookie.split(';')[0] });
  assert.equal(expired.headers.location, login.headers.location);
  assert.equal(calls.at(-1).headers['x-alloro-member-token'], TOKEN);
});

test('authorized review uses the V17 document and assets without claiming any website paths', async () => {
  binding = null; // An unlaunched app has no host claim.
  answer = () => [200, ok({ signedIn: true, appReview: true, private: 'do-not-embed' })];
  const result = await request(PAGE, { ...signedIn, 'x-alloro-member-token': 'fake', 'x-alloro-site-host': 'fake.test' });
  privateOnly(result);
  assert.equal(result.status, 200);
  assert.equal(result.headers['referrer-policy'], 'no-referrer');
  assert.equal(result.headers['set-cookie'], undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/site-members-public/app-review/session');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers['x-alloro-renderer-secret'], process.env.SITE_MEMBERS_RENDERER_SECRET);
  assert.equal(calls[0].headers['x-alloro-site-host'], HOST);
  assert.equal(calls[0].headers['x-alloro-member-token'], TOKEN);
  assert.match(result.text, /<html [^>]*data-member-page[^>]*data-alloro-app="base-camp" data-app-review="1"/);
  assert.match(result.text, /<title>Base Camp · Private test<\/title>/);
  assert.match(result.text, /\/api\/imports\/apps\/base-camp\/v17\/alloro-members-v1\.js/);
  const nonce = result.headers['content-security-policy'].match(/script-src 'nonce-([^']+)'/)[1];
  assert.ok(result.text.includes('<script nonce="' + nonce + '">' + APP_JS + '</script>'));
  assert.ok(result.text.includes('<style>' + APP_CSS + '</style>'));
  assert.doesNotMatch(result.text, /do-not-embed|private_member_synthetic_token|\/app-assets\/|data-alloro-(courses|community)=/);
  for (const path of ['/member-home', '/member-login', PAGE + '&other=1', '/app-assets/base-camp/v17/app.js', '/app-assets/base-camp/v17/app.css']) {
    assert.equal((await request(path)).text, 'ordinary website');
  }
  assert.equal((await request(PAGE, signedIn, 'HEAD')).status, 405);
  assert.equal(calls.length, 1);
});

test('no document or private data for unrelated, revoked or malformed sessions', async () => {
  for (const [status, payload] of [
    [404, refusal], [200, ok({ signedIn: true })], [200, ok({ appReview: true })],
    [200, ok({ appReview: 1, signedIn: true })], [200, { success: true, data: { signedIn: true, appReview: true } }],
    [200, refusal], [403, ok({ signedIn: true, appReview: true })],
  ]) {
    answer = () => [status, payload];
    for (const path of [PAGE, API + 'session']) {
      const denied = await request(path);
      privateOnly(denied);
      assert.ok(denied.status >= 400);
      assert.doesNotMatch(denied.text, /app-review="1"|appReview/);
    }
  }
  answer = call => call.headers['x-alloro-member-token'] === TOKEN ? [200, ok({ answers: 'personal' })] : [404, refusal];
  for (const [path, body] of [['dashboard', {}], ['builder', { action: 'interview' }]]) {
    assert.equal((await request(API + path, json, 'POST', body)).status, 200);
    const other = await request(API + path, { ...json, cookie: 'alloro_member=other_synthetic_member_token' }, 'POST', body);
    privateOnly(other);
    assert.equal(other.status, 404);
    assert.doesNotMatch(other.text, /personal/);
  }
});

test('fixed calls keep the website session and permit open, interview and single answers only', async () => {
  const session = await request(API + 'session');
  privateOnly(session);
  assert.equal(session.status, 200);
  for (const [suffix, body] of [['dashboard', {}], ['builder', { action: 'open' }], ['builder', { action: 'interview' }],
    ['builder', { action: 'saveAnswer', revision: 0, payload: { questionId: '28', text: '日'.repeat(4000) } }]]) {
    const result = await request(API + suffix, json, 'POST', body);
    privateOnly(result);
    assert.equal(result.status, 200);
    const call = calls.at(-1);
    assert.equal(call.method, 'POST');
    assert.equal(call.path, '/api/site-members-public/app-review/' + suffix);
    assert.equal(call.headers['x-alloro-member-token'], TOKEN);
    assert.deepEqual(call.body, body);
  }
  answer = () => [409, refusal];
  assert.equal((await request(API + 'builder', json, 'POST', { action: 'interview' })).status, 409);
});

test('malformed and cross-site calls, unauthorized operations and app hosts never reach review', async () => {
  const open = { action: 'open' };
  for (const [suffix, headers, method, body, status] of [
    ['session', {}, 'GET', null, 401], ['session', signedIn, 'HEAD', null, 404],
    ['session', { ...signedIn, origin: 'https://elsewhere.test' }, 'GET', null, 403],
    ['session?member=other', signedIn, 'GET', null, 404], ['builder', signedIn, 'GET', null, 404],
    ['other', json, 'POST', open, 404], ['builder', { ...json, origin: '' }, 'POST', open, 403],
    ['builder', { ...json, origin: 'https://elsewhere.test' }, 'POST', open, 403],
    ['builder', { ...json, 'content-type': 'text/plain' }, 'POST', open, 403],
    ['dashboard', json, 'POST', { memberId: 'other' }, 400],
    ['builder', json, 'POST', { action: 'publish' }, 400],
    ['builder', json, 'POST', { ...open, memberId: 'other' }, 400],
    ['builder', json, 'POST', { action: 'saveAnswer', revision: 1, payload: { questionId: '29', text: 'abc' } }, 400],
    ['builder', json, 'POST', { action: 'saveAnswer', revision: 1, payload: { questionId: '2', text: 'abc', memberId: 'other' } }, 400],
    ['builder', json, 'POST', { text: 'a'.repeat(26000) }, 413],
  ]) {
    const result = await request(API + suffix, headers, method, body);
    privateOnly(result);
    assert.equal(result.status, status);
  }
  binding = { mode: 'app', appHost: true, ready: true, certificate: true, hostname: HOST, appId: 'active', generation: 1, settings: {} };
  assert.equal((await request(API + 'session')).status, 404);
  assert.equal(calls.length, 0);
});

test('signed review negotiates an exact supported package, rejecting mismatched or missing fields', async () => {
  const pin = { key: 'base-camp', version: 17, packageRef: 'base-camp/v17', kind: 'base-camp' };
  const session = release => [200, ok({ signedIn: true, appReview: true, release })];
  answer = () => session(pin);
  const pinned = await request(PAGE);
  assert.equal(pinned.status, 200);
  assert.match(pinned.text, /\/apps\/base-camp\/v17\/alloro-members-v1\.js/);
  for (const release of [null, {}, { ...pin, version: '17' }, { ...pin, version: 18 },
    { ...pin, kind: 'directory' }, { ...pin, packageRef: 'untrusted' }, { ...pin, key: 'other' }]) {
    answer = () => session(release);
    assert.equal((await request(PAGE)).status, 503);
    assert.equal((await request(API + 'session')).status, 503);
  }
});
