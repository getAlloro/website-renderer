const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, beforeEach, after, test } = require('node:test');
const express = require('express');
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HOST = 'profiles.example.test', TOKEN = 'synthetic_native_member_token_1234567890';
const PHOTO = Buffer.from('RIFFsynthetic-reviewed-webp');
const MULTIPART = Buffer.from('--owned\r\nContent-Disposition: form-data; name="expectedProfileRevision"\r\n\r\n2\r\n--owned\r\nContent-Disposition: form-data; name="file"; filename="synthetic.png"\r\nContent-Type: image/png\r\n\r\nsynthetic-png\r\n--owned--\r\n');
const headers = { host: HOST, origin: `https://${HOST}`, cookie: `alloro_member=${TOKEN}`, 'content-type': 'application/json',
  'x-alloro-member-token': 'forged', 'x-alloro-site-host': 'foreign.example.test', 'x-alloro-renderer-secret': 'forged' };
let server, upstream, origin, mode, closed; const calls = [];
before(async () => {
  upstream = http.createServer((req, res) => {
    const call = { path: req.url, headers: req.headers, chunks: [] }; calls.push(call);
    if (mode === 'early') { res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, data: null, error: { code: 'DENIED', message: 'Denied' } })); return; }
    req.on('data', chunk => call.chunks.push(chunk));
    req.on('end', () => {
      call.body = Buffer.concat(call.chunks);
      if (mode === 'redirect') { res.writeHead(302, { location: 'https://foreign.example.test/object' }); res.end(); return; }
      if (mode === 'disconnect') { res.destroy(); return; }
      if (mode === 'denied') { res.writeHead(404, { 'content-type': 'application/json', 'retry-after': '60' }); res.end(JSON.stringify({ success: false, data: null, error: { code: 'NOT_FOUND', message: 'Not found' } })); return; }
      if (mode === 'json' || mode === 'large-json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, data: { observed: mode === 'large-json' ? 'x'.repeat(15000) : true }, error: null })); return; }
      if (mode === 'incomplete') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"success":true}'); return; }
      if (mode === 'stream') {
        res.writeHead(200, { 'content-type': 'image/webp', 'content-length': 8 * 1024 * 1024 });
        res.once('close', () => closed?.()); res.write(Buffer.alloc(64 * 1024)); return;
      }
      res.writeHead(200, { 'content-type': mode === 'bad-type' ? 'image/svg+xml' : 'image/webp',
        'content-length': mode === 'too-large' ? 8 * 1024 * 1024 + 1 : mode === 'zero' ? 0 : PHOTO.length }); res.end(mode === 'zero' || mode === 'too-large' ? undefined : PHOTO);
    });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${upstream.address().port}`; process.env.SITE_MEMBERS_RENDERER_SECRET = 'owned-profile-secret';
  const app = express(); app.use(require('../dist/routes/members').membersRouter);
  app.use((_req, res) => res.status(599).send('unexpected fallthrough'));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); origin = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => { mode = 'json'; calls.length = 0; closed = undefined; });
after(async () => { server.closeAllConnections(); upstream.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]); });
function send(method, path, body, extra = {}) {
  const raw = body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(origin + '/_members' + path, { method, headers: { ...headers,
      ...(raw !== undefined ? { 'content-length': Buffer.byteLength(raw) } : {}), ...extra } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }); req.on('error', reject); req.end(raw);
  });
}
function privacy(res) {
  assert.equal(res.headers['cache-control'], 'private, no-store'); assert.match(res.headers['x-robots-tag'], /noindex/);
  assert.match(res.headers.vary, /Cookie/); assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'no-referrer'); assert.equal(res.headers.location, undefined);
}
const draft = { displayName: 'Synthetic consultant', bio: 'A bio', specialties: ['Fundraising'], experience: '', availability: '', websiteUrl: null, linkedInUrl: null };
for (const [method, path, native, body, expected, anonymous] of [
  ['GET', '/consultant-profile', '/consultant-profile/own/read', undefined, {}],
  ['POST', '/consultant-profile', '/consultant-profile/own/save', { expectedProfileRevision: 0, draft }],
  ['DELETE', '/consultant-profile/photo', '/consultant-profile/own/photo-remove', { expectedProfileRevision: 2 }],
  ['POST', '/consultants/hint', '/consultants/hint', { postId: ID }, undefined, true],
]) test(`fixed ${method} ${path}`, async () => {
  const res = await send(method, path, body, anonymous ? { cookie: '' } : {}); assert.equal(res.status, 200); privacy(res);
  assert.equal(calls.length, 1); assert.equal(calls[0].path, '/api/site-members-public' + native);
  assert.deepEqual(JSON.parse(calls[0].body), expected ?? body);
  assert.equal(calls[0].headers['x-alloro-member-token'], anonymous ? undefined : TOKEN);
  assert.equal(calls[0].headers['x-alloro-site-host'], HOST); assert.equal(calls[0].headers['x-alloro-renderer-secret'], 'owned-profile-secret');
  assert.equal(calls[0].headers.cookie, undefined);
});
test('private own endpoints require cookie before forwarding', async () => {
  for (const [method, path, body] of [['GET', '/consultant-profile'], ['POST', '/consultant-profile', {}], ['DELETE', '/consultant-profile/photo', {}], ['GET', '/consultant-profile/photo'], ['POST', '/consultant-profile/photo', MULTIPART]]) {
    const res = await send(method, path, body, { cookie: '' }); assert.equal(res.status, 401); privacy(res);
  }
  assert.equal(calls.length, 0);
});
test('foreign origin, unknown selectors and actor overrides refuse without upstream', async () => {
  for (const [method, path, body, extra, status] of [
    ['POST', '/consultants/hint', { postId: ID }, { origin: 'https://foreign.example.test' }, 403],
    ['GET', '/consultant-profile?memberId=' + ID, undefined, {}, 400],
    ['POST', '/consultant-profile', { expectedProfileRevision: 0, draft, memberId: ID }, {}, 400],
    ['POST', '/consultant-profile', { expectedProfileRevision: 0, draft: { ...draft, isApproved: true } }, {}, 400],
    ['DELETE', '/consultant-profile/photo', { expectedProfileRevision: 1, key: 'storage-key' }, {}, 400],
    ['POST', '/consultants/hint', { postId: 'invalid' }, {}, 400],
    ['POST', '/consultants/hint', { postId: ID, organizationId: 9 }, {}, 400],
    ['GET', '/consultant-profile', '{}', {}, 400],
    ['HEAD', '/consultant-profile', undefined, {}, 404],
    ['PUT', '/consultant-profile', {}, {}, 404],
    ['GET', '/consultants/' + ID + '/unknown', undefined, {}, 404],
  ]) { const res = await send(method, path, body, extra); assert.equal(res.status, status, path); privacy(res); }
  assert.equal(calls.length, 0);
});
test('8 KiB JSON and malformed body refuse before upstream', async () => {
  for (const [body, status] of [['{', 400], [JSON.stringify({ expectedProfileRevision: 0, draft: { ...draft, bio: 'x'.repeat(8192) } }), 413]]) {
    const res = await send('POST', '/consultant-profile', body); assert.equal(res.status, status); privacy(res);
  }
  assert.equal(calls.length, 0);
});
test('public and private photo reads relay exact bytes through fixed endpoints', async () => {
  mode = 'binary';
  for (const [path, native, body, anonymous] of [
    ['/consultant-profile/photo', '/consultant-profile/own/photo-read', {}, false], ['/consultants/' + ID + '/photo', '/consultants/photo', { postId: ID }, true],
  ]) {
    const res = await send('GET', path, undefined, anonymous ? { cookie: '' } : {}); assert.equal(res.status, 200); privacy(res);
    assert.deepEqual(res.body, PHOTO); assert.equal(res.headers['content-type'], 'image/webp'); assert.match(res.headers['content-disposition'], /^inline;/);
    assert.equal(res.headers['content-security-policy'], "default-src 'none'; sandbox");
    const call = calls.at(-1); assert.equal(call.path, '/api/site-members-public' + native); assert.deepEqual(JSON.parse(call.body), body);
    assert.equal(call.headers['x-alloro-member-token'], anonymous ? undefined : TOKEN);
  }
});
test('native multipart is forwarded byte-for-byte, with enough JSON response room for draft plus approved', async () => {
  mode = 'large-json'; const res = await send('POST', '/consultant-profile/photo', MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned' });
  assert.equal(res.status, 200); privacy(res); assert.equal(JSON.parse(res.body).data.observed.length, 15000);
  assert.equal(calls[0].path, '/api/site-members-public/consultant-profile/own/photo-upload'); assert.deepEqual(calls[0].body, MULTIPART);
  assert.equal(calls[0].headers['x-alloro-member-token'], TOKEN); assert.equal(calls[0].headers['x-alloro-site-host'], HOST);
});
test('multipart origin/type/query/size refusals happen before forwarding', async () => {
  for (const [path, extra, status] of [
    ['/consultant-profile/photo', { origin: '' }, 403], ['/consultant-profile/photo', { origin: 'null' }, 403],
    ['/consultant-profile/photo', { 'content-type': 'text/plain' }, 403], ['/consultant-profile/photo?memberId=' + ID, {}, 400],
    ['/consultant-profile/photo', { 'content-length': 8 * 1024 * 1024 + 16 * 1024 + 1 }, 413],
  ]) { const res = await send('POST', path, MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned', ...extra }); assert.equal(res.status, status); privacy(res); }
  assert.equal(calls.length, 0);
});
test('native refusal retains status/private envelope and sends no photo bytes', async () => {
  mode = 'denied'; const res = await send('GET', '/consultants/' + ID + '/photo', undefined, { cookie: '' });
  assert.equal(res.status, 404); privacy(res); assert.equal(JSON.parse(res.body).data, null); assert.equal(res.headers['retry-after'], '60'); assert.equal(res.body.includes(PHOTO), false);
});
test('redirects, invalid binary media/length and disconnects never expose upstream content', async () => {
  for (const value of ['redirect', 'bad-type', 'too-large', 'zero', 'disconnect']) {
    mode = value; const res = await send('GET', '/consultant-profile/photo'); assert.equal(res.status, 503, value); privacy(res);
  }
  mode = 'incomplete'; const res = await send('GET', '/consultant-profile'); assert.equal(res.status, 503); privacy(res);
});
test('early upload denial returns before buffering the entire request', async () => {
  mode = 'early'; const res = await send('POST', '/consultant-profile/photo', MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned' });
  assert.equal(res.status, 403); privacy(res); assert.equal(JSON.parse(res.body).data, null);
});
test('client cancellation closes native photo stream', { timeout: 5000 }, async () => {
  mode = 'stream'; const observed = new Promise(resolve => { closed = resolve; });
  await new Promise((resolve, reject) => {
    const req = http.request(origin + '/_members/consultant-profile/photo', { method: 'GET', headers }, res => {
      res.once('data', () => { res.destroy(); resolve(); }); res.on('error', () => {});
    }); req.on('error', reject); req.end();
  });
  await observed;
});
