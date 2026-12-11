const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, after, beforeEach, test } = require('node:test');
const express = require('express');

// Real same-origin renderer router and real loopback HTTP transport. No DB, provider or real email.
const SITE = 'billing.example.test', SECRET = 'synthetic-renderer-secret';
const TOKEN = 'synthetic_normal_member_token_1234567890', PROOF = 'synthetic_enrollment_proof_1234567890';
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', PRICE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BASE = '/_members/memberships/';
const HEADERS = { host: SITE, origin: `https://${SITE}`, 'content-type': 'application/json',
  cookie: `alloro_member=${TOKEN}; alloro_membership_enrollment=${PROOF}` };
let upstream, server, answer; const calls = [];
const routes = [
  ['plans', {}], ['enroll/code', { purpose: 'join', email: 'prospect@example.invalid', planId: ID, firstName: 'A' }],
  ['enroll/verify', { intentId: ID, purpose: 'join', code: '123456' }],
  ['checkout', { intentId: ID, priceId: PRICE, acceptedTerms: true, termsVersion: 'synthetic-v1', returnPath: '/member-join/plan' }],
  ['status', { intentId: ID }], ['claim', { intentId: ID, next: '/member-home' }], ['mine', {}], ['manage', { subscriptionId: ID }],
];
before(async () => {
  upstream = http.createServer((req, res) => {
    let raw = ''; req.on('data', chunk => { raw += chunk; }); req.on('end', () => {
      const call = { url: req.url, headers: req.headers, body: JSON.parse(raw || '{}') }; calls.push(call);
      const response = answer(call); res.writeHead(response.status, { 'content-type': 'application/json', ...response.headers });
      res.end(response.raw === undefined ? JSON.stringify(response.body) : response.raw);
    });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  const { membersRouter } = require('../dist/routes/members');
  const app = express(); app.use(membersRouter); app.use((_req, res) => res.status(599).send('fell through'));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
});
after(async () => {
  server.closeAllConnections(); upstream.closeAllConnections();
  await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
});
beforeEach(() => {
  calls.length = 0; process.env.SITE_MEMBERS_RENDERER_SECRET = SECRET;
  answer = call => ({ status: 200, body: { success: true, error: null, data:
    call.url.endsWith('/enroll/verify') ? { token: PROOF, expiresAt: new Date(Date.now() + 3500_000).toISOString(), intentId: ID, purpose: 'join', secret: 'must-strip' }
      : call.url.endsWith('/claim') ? { token: TOKEN, expiresAt: new Date(Date.now() + 86400_000).toISOString(), next: '/member-home', customerId: 'must-strip' }
        : { marker: 'native' } } });
});
function send(action, body, headers = HEADERS, method = 'POST') {
  return new Promise((resolve, reject) => {
    const raw = typeof body === 'string' ? body : JSON.stringify(body || {});
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path: BASE + action,
      headers: Object.fromEntries(Object.entries({ ...headers, 'content-length': Buffer.byteLength(raw) }).filter(([, value]) => value !== undefined)) }, res => {
      let text = ''; res.on('data', chunk => { text += chunk; }); res.on('end', () => {
        let json; try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    }); req.on('error', reject); req.end(raw);
  });
}
function privacy(response) {
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow'); assert.match(response.headers.vary, /Cookie/i);
}
for (const [action, body] of routes) {
  test(`${action} forwards only its fixed path, allowed fields and server-read cookies`, async () => {
    const result = await send(action, { ...body, organizationId: 999, projectId: ID, memberId: ID, stripeAccountId: 'forged', token: 'forged', url: 'https://evil.invalid' },
      { ...HEADERS, 'x-alloro-site-host': 'evil.invalid', 'x-alloro-member-token': 'forged', 'x-alloro-membership-enrollment-token': 'forged', authorization: 'Bearer forged' });
    assert.equal(result.status, 200); privacy(result); assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `/api/site-members-public/memberships/${action}`); assert.deepEqual(calls[0].body, body);
    assert.equal(calls[0].headers['x-alloro-renderer-secret'], SECRET); assert.equal(calls[0].headers['x-alloro-site-host'], SITE);
    assert.equal(calls[0].headers['x-alloro-member-token'], TOKEN); assert.equal(calls[0].headers['x-alloro-membership-enrollment-token'], PROOF);
    assert.equal(calls[0].headers.authorization, undefined); assert.equal(calls[0].headers.cookie, undefined);
  });
  test(`${action} rejects cross-site, nonJSON and oversize before forwarding`, async () => {
    for (const headers of [{ ...HEADERS, origin: 'https://evil.invalid' }, { ...HEADERS, 'content-type': 'application/x-www-form-urlencoded' }]) {
      const result = await send(action, body, headers); assert.equal(result.status, 403); privacy(result);
    }
    const large = await send(action, { text: 'x'.repeat(9000) }); assert.equal(large.status, 413); privacy(large); assert.equal(calls.length, 0);
  });
}
test('verify sets only a bounded host-only proof cookie and strips every credential/internal field', async () => {
  const result = await send('enroll/verify', routes[2][1]);
  assert.deepEqual(result.json.data, { verified: true, intentId: ID, purpose: 'join' });
  assert.ok(!result.text.includes(PROOF)); assert.ok(!result.text.includes('expiresAt')); assert.ok(!result.text.includes('must-strip'));
  const cookie = result.headers['set-cookie'][0];
  assert.match(cookie, /^alloro_membership_enrollment=/); assert.match(cookie, /Path=\/_members\/memberships;/);
  assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=3[0-5][0-9]{2}; Secure$/); assert.doesNotMatch(cookie, /Domain=/i);
});
test('claim sets the native session, clears the proof and sends only a safe next path', async () => {
  const result = await send('claim', routes[5][1]); assert.deepEqual(result.json.data, { signedIn: true, next: '/member-home' });
  assert.ok(!result.text.includes(TOKEN)); assert.ok(!result.text.includes('expiresAt')); assert.ok(!result.text.includes('customerId'));
  assert.equal(result.headers['set-cookie'].length, 2); assert.match(result.headers['set-cookie'][0], /^alloro_member=.*Path=\/; HttpOnly; SameSite=Lax;/);
  assert.match(result.headers['set-cookie'][1], /^alloro_membership_enrollment=;.*Max-Age=0/);
});
test('invalid, expired, too-long or wrong-purpose proof responses set no cookie and expose no token', async () => {
  for (const bad of [{ token: 'bad' }, { expiresAt: new Date(0).toISOString() }, { expiresAt: new Date(Date.now() + 7200_000).toISOString() }, { purpose: 'manage' }, { intentId: PRICE }]) {
    answer = () => ({ status: 200, body: { success: true, error: null, data: { token: PROOF, expiresAt: new Date(Date.now() + 3500_000).toISOString(), intentId: ID, purpose: 'join', ...bad } } });
    const result = await send('enroll/verify', routes[2][1]); assert.equal(result.status, 503); assert.equal(result.headers['set-cookie'], undefined); assert.ok(!result.text.includes(PROOF));
  }
});
test('own-cookie proof is required for claim; browser identity headers cannot replace it', async () => {
  const result = await send('claim', routes[5][1], { ...HEADERS, cookie: `alloro_member=${TOKEN}`, 'x-alloro-membership-enrollment-token': PROOF });
  assert.equal(result.status, 401); privacy(result); assert.equal(calls.length, 0);
});
test('duplicate proof cookies fail closed and never forward an ambiguous enrollment credential', async () => {
  const result = await send('claim', routes[5][1], { ...HEADERS, cookie: `alloro_membership_enrollment=${PROOF}; alloro_membership_enrollment=${PROOF}` });
  assert.equal(result.status, 401); assert.equal(calls.length, 0);
});
test('management proof remains separate from content sign-in', async () => {
  const result = await send('enroll/code', { purpose: 'manage', email: 'payer@example.invalid' }, { ...HEADERS, cookie: undefined });
  assert.equal(result.status, 200); assert.equal(result.headers['set-cookie'], undefined); assert.equal(calls[0].headers['x-alloro-member-token'], undefined);
});
test('malformed JSON, unknown methods/paths and invalid identifiers fail without app work', async () => {
  assert.equal((await send('mine', '{')).status, 400);
  assert.equal((await send('status', { intentId: 'not-an-id' })).status, 400);
  assert.equal((await send('checkout', { ...routes[3][1], acceptedTerms: false })).status, 400);
  assert.equal((await send('checkout', { ...routes[3][1], returnPath: '//evil.invalid' })).status, 400);
  assert.equal((await send('unknown', {})).status, 404); assert.equal((await send('mine', {}, HEADERS, 'GET')).status, 404);
  assert.equal(calls.length, 0);
});
test('upstream refusals retain Retry-After and privacy; credential-shaped failure data is refused', async () => {
  answer = () => ({ status: 429, headers: { 'retry-after': '3600' }, body: { success: false, data: null, error: { code: 'LIMITED', message: 'Wait', secret: 'must-strip' } } });
  const result = await send('mine', {}); assert.equal(result.status, 429); assert.equal(result.headers['retry-after'], '3600'); privacy(result);
  assert.deepEqual(result.json.error, { code: 'LIMITED', message: 'Wait' });
  answer = () => ({ status: 401, body: { success: false, data: { token: PROOF }, error: { code: 'NO', message: 'No' } } });
  const bad = await send('mine', {}); assert.equal(bad.status, 503); assert.ok(!bad.text.includes(PROOF));
});
test('upstream redirect is never followed and cannot set a browser cookie', async () => {
  answer = () => ({ status: 307, headers: { location: 'https://evil.invalid' }, body: { success: true, data: { token: PROOF }, error: null } });
  const result = await send('enroll/verify', routes[2][1]); assert.equal(result.status, 503); assert.equal(calls.length, 1); assert.equal(result.headers['set-cookie'], undefined);
});
