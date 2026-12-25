const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { after, before, test } = require('node:test');
const express = require('express');

// Made-up values only. The app API is a local stub; no database, mail or payment calls.
const CLEAR = 'auth_token=; Domain=.getalloro.com; Path=/; Max-Age=0; Secure; SameSite=Lax';
const SHARED = 'auth_token=made-up-value';
const MEMBER_TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const PAGE = `<!doctype html><html><body>${'<p>Synthetic page.</p>'.repeat(200)}</body></html>`;

let server;
let upstream;

function request(port, { path = '/page', host, method = 'GET', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1', port, path, method,
        headers: { host, ...headers, ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}) },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.on('error', reject);
    req.end(raw);
  });
}
const send = (options) => request(server.address().port, options);

before(async () => {
  upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ success: true, data: { token: MEMBER_TOKEN, next: '/members' }, error: null }));
    });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  process.env.SITE_MEMBERS_RENDERER_SECRET = 'synthetic-renderer-secret';

  const { sharedCookieCleanup } = require('../dist/middleware/sharedCookieCleanup');
  const { responseCompression } = require('../dist/middleware/responseCompression');
  const { membersRouter } = require('../dist/routes/members');

  const app = express();
  app.use(sharedCookieCleanup);
  app.use(responseCompression);
  app.get('/page', (_req, res) => res.type('html').send(PAGE));
  app.get('/cached-page', (_req, res) => res.set('Cache-Control', 'public, max-age=60').type('html').send(PAGE));
  app.get('/data', (_req, res) => res.json({ ok: true }));
  app.get('/page-with-cookies', (_req, res) => {
    res.append('Set-Cookie', 'first=1; Path=/');
    res.append('Set-Cookie', 'second=2; Path=/');
    res.type('html').send(PAGE);
  });
  app.use(membersRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

after(async () => {
  for (const item of [server, upstream]) {
    item.closeAllConnections();
    await new Promise((resolve) => item.close(resolve));
  }
});

for (const host of ['getalloro.com', 'www.getalloro.com', 'practice.sites.getalloro.com', 'WWW.GetAlloro.com', 'www.getalloro.com:7777']) {
  test(`${host}: the cookie is cleared and the page is not stored`, async () => {
    const res = await send({ host, headers: { cookie: SHARED } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.headers['set-cookie'], [CLEAR]);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.body, PAGE);
  });
}

for (const host of ['practice.example.com', 'getalloro.com.example.com', 'www.getalloro.com.example.com', 'notgetalloro.com', 'getalloro.co']) {
  test(`${host}: the response is the same with and without the cookie`, async () => {
    const [withCookie, without] = await Promise.all([send({ host, headers: { cookie: SHARED } }), send({ host })]);
    assert.equal(withCookie.headers['set-cookie'], undefined);
    assert.equal(withCookie.headers['cache-control'], undefined);
    delete withCookie.headers.date;
    delete without.headers.date;
    assert.deepEqual(withCookie, without);
  });
}

test('a visitor without the cookie, or with only similar names, gets no added header', async () => {
  const cookies = [undefined, 'theme=dark', 'xauth_token=1', 'auth_token_old=1', 'AUTH_TOKEN=1', 'auth-token=1', 'auth_token', 'note=auth_token', 'a=auth_token=1'];
  for (const cookie of cookies) {
    const res = await send({ host: 'www.getalloro.com', headers: cookie ? { cookie } : {} });
    assert.equal(res.headers['set-cookie'], undefined, `Cookie: ${cookie}`);
    assert.equal(res.headers['cache-control'], undefined, `Cookie: ${cookie}`);
  }
});

test('the cookie is found anywhere in the header, with or without spaces', async () => {
  for (const cookie of [`theme=dark; ${SHARED}`, `${SHARED};theme=dark`, `a=1;${SHARED};b=2`, 'auth_token=']) {
    const res = await send({ host: 'www.getalloro.com', headers: { cookie } });
    assert.deepEqual(res.headers['set-cookie'], [CLEAR], `Cookie: ${cookie}`);
  }
});

test('a page keeps its own Cache-Control, and a non-page response gets none', async () => {
  const page = await send({ host: 'www.getalloro.com', path: '/cached-page', headers: { cookie: SHARED } });
  assert.equal(page.headers['cache-control'], 'public, max-age=60');
  assert.deepEqual(page.headers['set-cookie'], [CLEAR]);
  const data = await send({ host: 'www.getalloro.com', path: '/data', headers: { cookie: SHARED } });
  assert.equal(data.headers['cache-control'], undefined);
  assert.deepEqual(data.headers['set-cookie'], [CLEAR]);
});

test('compressed pages get the same headers', async () => {
  const res = await send({ host: 'www.getalloro.com', headers: { cookie: SHARED, 'accept-encoding': 'gzip' } });
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.deepEqual(res.headers['set-cookie'], [CLEAR]);
});

test('cookies set by a page are still sent', async () => {
  const res = await send({ host: 'www.getalloro.com', path: '/page-with-cookies', headers: { cookie: SHARED } });
  assert.deepEqual(res.headers['set-cookie'], [CLEAR, 'first=1; Path=/', 'second=2; Path=/']);
});

test('site member sign-in and sign-out cookies are still sent', async () => {
  const host = 'www.getalloro.com';
  const origin = `https://${host}`;
  const signIn = (cookie) => send({ host, path: '/_members/verify', method: 'POST', headers: { origin, ...(cookie ? { cookie } : {}) }, body: { email: 'visitor@example.test', code: '123456' } });
  const signOut = (cookie) => send({ host, path: '/_members/signout', method: 'POST', headers: { origin, cookie }, body: {} });

  for (const [withShared, alone] of [
    [await signIn(SHARED), await signIn()],
    [await signOut(`${SHARED}; alloro_member=${MEMBER_TOKEN}`), await signOut(`alloro_member=${MEMBER_TOKEN}`)],
  ]) {
    assert.equal(alone.status, 200);
    assert.equal(alone.headers['set-cookie'].length, 1);
    assert.match(alone.headers['set-cookie'][0], /^alloro_member=/);
    assert.equal(withShared.status, 200);
    assert.deepEqual(withShared.headers['set-cookie'], [CLEAR, ...alone.headers['set-cookie']]);
    assert.equal(withShared.body, alone.body);
  }
});

test('the real server runs it before its first route', async () => {
  // Port 1 refuses connections, so the started server can reach no database or Redis.
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: `${__dirname}/..`,
    env: { PATH: process.env.PATH, PORT: '0', RENDERER_BIND_HOST: '127.0.0.1', DB_HOST: '127.0.0.1', DB_PORT: '1', REDIS_PORT: '1' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    let output = '';
    const port = await new Promise((resolve, reject) => {
      child.once('exit', () => reject(new Error('server exited early')));
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/listening on port (\d+)/);
        if (match) resolve(Number(match[1]));
      });
    });
    const cleared = await request(port, { host: 'www.getalloro.com', path: '/favicon.ico', headers: { cookie: SHARED } });
    assert.equal(cleared.status, 204);
    assert.deepEqual(cleared.headers['set-cookie'], [CLEAR]);
    const ordinary = await request(port, { host: 'www.getalloro.com', path: '/favicon.ico' });
    assert.equal(ordinary.headers['set-cookie'], undefined);
  } finally {
    child.kill('SIGKILL');
  }
});
