const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, beforeEach, after, test } = require('node:test');
const express = require('express');
const E = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', V = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HOST = 'private-work.example.test', TOKEN = 'synthetic_native_member_token_1234567890';
const BYTES = Buffer.from('%PDF-synthetic-private-bytes\n');
const HEADERS = { host: HOST, origin: `https://${HOST}`, cookie: `alloro_member=${TOKEN}`, 'content-type': 'application/json' };
const MULTIPART = Buffer.from('--owned\r\nContent-Disposition: form-data; name="title"\r\n\r\nSynthetic\r\n--owned\r\nContent-Disposition: form-data; name="file"; filename="synthetic.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-owned\r\n--owned--\r\n');
let upstream, server, origin, mode, closeObserved; const calls = [];
before(async () => {
  upstream = http.createServer((req, res) => {
    const call = { path: req.url, headers: req.headers, bytes: Buffer.alloc(0) }; calls.push(call);
    if (mode === 'early') { res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, data: null, error: { code: 'DENIED', message: 'Denied' } })); return; }
    req.on('data', chunk => { call.bytes = Buffer.concat([call.bytes, chunk]); });
    req.on('end', () => {
      if (mode === 'hang') return;
      if (mode === 'disconnect') { res.destroy(); return; }
      if (mode === 'redirect') { res.writeHead(302, { location: 'https://foreign.example.test/object' }); res.end(); return; }
      if (mode === 'json') { res.writeHead(201, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, data: { id: V }, error: null })); return; }
      if (mode === 'denied') { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, data: null, error: { code: 'NOT_FOUND', message: 'Not found' } })); return; }
      if (mode === 'invalid') { res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': 50 * 1024 * 1024 + 1 }); res.end(); return; }
      if (mode === 'stream') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 50 * 1024 * 1024, 'content-disposition': 'attachment; filename="owned.bin"' });
        res.once('close', () => closeObserved?.()); res.write(Buffer.alloc(64 * 1024, 1)); return;
      }
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': BYTES.length, 'content-disposition': 'attachment; filename="synthetic.pdf"' });
      res.end(BYTES);
    });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${upstream.address().port}`; process.env.SITE_MEMBERS_RENDERER_SECRET = 'owned-renderer-secret';
  const app = express(); app.use(require('../dist/routes/members').membersRouter);
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); origin = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => { mode = 'binary'; calls.length = 0; closeObserved = undefined; });
after(async () => { server.closeAllConnections(); upstream.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]); });
function send(path, body = '{}', extra = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(origin + '/_members/workspaces' + path, { method: 'POST', headers: {
      ...HEADERS, 'content-length': Buffer.byteLength(body), ...extra } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }); req.on('error', reject); req.end(body);
  });
}
function privacy(res) {
  assert.equal(res.headers['cache-control'], 'private, no-store'); assert.match(res.headers['x-robots-tag'], /noindex/);
  assert.match(res.headers.vary, /Cookie/); assert.equal(res.headers['x-content-type-options'], 'nosniff'); assert.equal(res.headers.location, undefined);
}
test('download relays exact authenticated bytes with attachment and no object link', async () => {
  const res = await send(`/${E}/versions/${V}/download`); assert.equal(res.status, 200); privacy(res);
  assert.deepEqual(res.body, BYTES); assert.match(res.headers['content-disposition'], /^attachment;/);
  assert.equal(calls[0].path, '/api/site-members-public/workspaces/files/download');
  assert.deepEqual(JSON.parse(calls[0].bytes.toString()), { engagementId: E, versionId: V });
  assert.equal(calls[0].headers['x-alloro-member-token'], TOKEN); assert.equal(calls[0].headers['x-alloro-site-host'], HOST);
  assert.equal(calls[0].headers['x-alloro-renderer-secret'], 'owned-renderer-secret');
});
test('new and appended multipart bodies arrive byte-for-byte only at their fixed native endpoint', async () => {
  mode = 'json';
  for (const [path, native] of [[`/${E}/documents`, '/documents/upload'], [`/${E}/documents/${V}/versions`, '/documents/version-upload']]) {
    const res = await send(path, MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned', 'x-alloro-site-host': 'forged', 'x-alloro-member-token': 'forged' });
    assert.equal(res.status, 201); privacy(res); const call = calls.at(-1);
    const parsed = new URL(call.path, 'http://local.invalid'); assert.equal(parsed.pathname, '/api/site-members-public/workspaces' + native);
    assert.equal(parsed.searchParams.get('engagementId'), E); assert.equal(parsed.searchParams.get('documentId'), native.endsWith('version-upload') ? V : null);
    assert.deepEqual(call.bytes, MULTIPART); assert.equal(call.headers['x-alloro-member-token'], TOKEN); assert.equal(call.headers['x-alloro-site-host'], HOST);
  }
});
test('cookie, explicit same-site multipart Origin, type and selectors are checked before any upstream request', async () => {
  mode = 'json';
  for (const extra of [{ cookie: '' }, { origin: '' }, { origin: 'https://foreign.example.test' }, { 'content-type': 'text/plain' }]) {
    const res = await send(`/${E}/documents`, MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned', ...extra });
    assert.equal(res.status, extra.cookie === '' ? 401 : 403); privacy(res);
  }
  for (const path of ['/invalid/documents', `/${E}/documents?actor=forged`]) {
    const res = await send(path, MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned' }); assert.equal(res.status, 400); privacy(res);
  }
  assert.equal(calls.length, 0);
});
test('oversized multipart Content-Length is refused before forwarding or buffering', async () => {
  const res = await send(`/${E}/documents`, '', { 'content-type': 'multipart/form-data; boundary=owned', 'content-length': 50 * 1024 * 1024 + 16 * 1024 + 1 });
  assert.equal(res.status, 413); privacy(res); assert.equal(calls.length, 0);
});
test('download body cannot select another record or storage target and retains its 8 KiB ceiling', async () => {
  for (const body of [JSON.stringify({ versionId: E }), JSON.stringify({ url: 'https://foreign.example.test' }), '{']) {
    const res = await send(`/${E}/versions/${V}/download`, body); assert.equal(res.status, 400); privacy(res);
  }
  const res = await send(`/${E}/versions/${V}/download`, JSON.stringify({ pad: 'x'.repeat(8192) })); assert.equal(res.status, 413); privacy(res);
  assert.equal(calls.length, 0);
});
test('denied opens return the native private error and no file bytes', async () => {
  mode = 'denied'; const res = await send(`/${E}/versions/${V}/download`); assert.equal(res.status, 404); privacy(res);
  assert.equal(JSON.parse(res.body).data, null); assert.equal(res.body.includes(BYTES), false);
});
test('upstream redirects, disconnects and invalid byte lengths fail closed', async () => {
  for (const value of ['redirect', 'disconnect', 'invalid']) { mode = value; const res = await send(`/${E}/versions/${V}/download`); assert.equal(res.status, 503); privacy(res); }
});
test('an early upload authorization refusal returns privately without buffering the rest', async () => {
  mode = 'early'; const res = await send(`/${E}/documents`, MULTIPART, { 'content-type': 'multipart/form-data; boundary=owned' });
  assert.equal(res.status, 403); privacy(res); assert.equal(JSON.parse(res.body).data, null);
});
test('client cancellation closes the native upstream stream', { timeout: 5000 }, async () => {
  mode = 'stream';
  const closed = new Promise(resolve => { closeObserved = resolve; });
  await new Promise((resolve, reject) => {
    const req = http.request(origin + `/_members/workspaces/${E}/versions/${V}/download`, { method: 'POST', headers: { ...HEADERS, 'content-length': 2 } }, res => {
      res.once('data', () => { res.destroy(); resolve(); }); res.on('error', () => {});
    }); req.on('error', reject); req.end('{}');
  });
  await closed;
});
test('a hung native upstream is bounded by the actual transfer deadline', { timeout: 130000 }, async () => {
  mode = 'hang'; const start = Date.now(); const res = await send(`/${E}/versions/${V}/download`);
  assert.equal(res.status, 503); privacy(res); assert.ok(Date.now() - start >= 119000); assert.ok(Date.now() - start < 129000);
});
