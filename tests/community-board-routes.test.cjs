const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// Boards, topics and replies over HTTP (getAlloro/alloro plans/12032026-members-community-boards, T7):
// the same-origin /_members/community/* routes against a stand-in for the Alloro app. The app decides
// everything (the Boards switch, the session, the member's groups, which website owns a board, the
// edit window, every limit). These routes check the shape of the address and of each field, forward
// the session cookie's token with the secret and ONLY the named text fields, and pass the answer
// through, private, uncached and kept out of search. Nothing here connects to a real database,
// Redis or app.

const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const SECRET = 'test-renderer-secret';
const SITE = 'www.members.test';
const BOARD = '11111111-1111-4111-8111-111111111111';
const TOPIC = '22222222-2222-4222-8222-222222222222';
const POST = '33333333-3333-4333-8333-333333333333';
const KIB = 1024;

const upstreamCalls = [];
let upstreamAnswer;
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
      res.writeHead(answer.status, { 'content-type': 'application/json', ...(answer.headers || {}) });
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
  upstreamAnswer = () => ({ status: 200, body: { success: true, data: { ok: true }, error: null } });
  process.env.SITE_MEMBERS_RENDERER_SECRET = SECRET;
});

const COOKIE = { cookie: `alloro_member=${TOKEN}` };
const SAME_SITE = { ...COOKIE, origin: `https://${SITE}`, 'content-type': 'application/json' };

function request(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const all = { host: SITE, ...headers };
    if (payload !== null) all['content-length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, headers: all }, (res) => {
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
    if (payload !== null) req.write(payload);
    req.end();
  });
}

const get = (path, headers = COOKIE) => request('GET', path, { headers });
const write = (method, path, body = {}, headers = SAME_SITE) => request(method, path, { headers, body });

function assertPrivate(res, where) {
  assert.equal(res.headers['cache-control'], 'private, no-store', where);
  assert.match(String(res.headers.vary || ''), /Cookie/i, where);
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow', where);
}

/** The one call the app got, checked for the secret, the site host and the session token. */
function theCall(where) {
  assert.equal(upstreamCalls.length, 1, `${where}: the app is asked once`);
  const call = upstreamCalls[0];
  assert.equal(call.method, 'POST', where);
  assert.equal(call.headers['x-alloro-renderer-secret'], SECRET, where);
  assert.equal(call.headers['x-alloro-site-host'], SITE, where);
  assert.equal(call.headers['x-alloro-member-token'], TOKEN, where);
  return call;
}

// Every route once, with what it sends the app. `extra` is noise the route must not forward.
const ROUTES = [
  { name: 'boards list', method: 'GET', path: '/_members/community', upstream: '/community/boards', sent: {} },
  { name: 'one board', method: 'GET', path: `/_members/community/boards/${BOARD}`, upstream: '/community/board', sent: { boardId: BOARD } },
  { name: 'one board, page 3', method: 'GET', path: `/_members/community/boards/${BOARD}?page=3`, upstream: '/community/board', sent: { boardId: BOARD, page: '3' } },
  { name: 'one topic', method: 'GET', path: `/_members/community/topics/${TOPIC}`, upstream: '/community/topic', sent: { topicId: TOPIC } },
  { name: 'one topic, page 2', method: 'GET', path: `/_members/community/topics/${TOPIC}?page=2`, upstream: '/community/topic', sent: { topicId: TOPIC, page: '2' } },
  { name: 'like', method: 'POST', path: '/_members/camp/reaction', body: { postId: POST, active: false }, upstream: '/camp/reaction', sent: { postId: POST, active: false } },
  { name: 'first profile', method: 'POST', path: '/_members/community/profile', body: { displayName: 'Avery K.', agree: 'yes' }, upstream: '/community/profile', sent: { displayName: 'Avery K.', agree: 'yes' } },
  { name: 'rename', method: 'POST', path: '/_members/community/profile', body: { displayName: 'Avery Kay' }, upstream: '/community/profile', sent: { displayName: 'Avery Kay' } },
  { name: 'new topic', method: 'POST', path: `/_members/community/boards/${BOARD}/topics`, body: { title: 'Hello', body: 'First post.' }, upstream: '/community/topics/create', sent: { boardId: BOARD, title: 'Hello', body: 'First post.' } },
  { name: 'reply', method: 'POST', path: `/_members/community/topics/${TOPIC}/replies`, body: { body: 'A reply.' }, upstream: '/community/replies/create', sent: { topicId: TOPIC, body: 'A reply.' } },
  { name: 'edit a reply', method: 'POST', path: `/_members/community/posts/${POST}`, body: { body: 'Changed.' }, upstream: '/community/posts/edit', sent: { postId: POST, body: 'Changed.' } },
  { name: 'edit an opening post', method: 'POST', path: `/_members/community/posts/${POST}`, body: { body: 'Changed.', title: 'New title' }, upstream: '/community/posts/edit', sent: { postId: POST, body: 'Changed.', title: 'New title' } },
  { name: 'delete', method: 'DELETE', path: `/_members/community/posts/${POST}`, body: {}, upstream: '/community/posts/delete', sent: { postId: POST } },
  // Slice 3 (getAlloro/alloro plans/12032026-members-community-safety, T7).
  { name: 'report', method: 'POST', path: `/_members/community/posts/${POST}/report`, body: { reason: 'spam' }, upstream: '/community/posts/report', sent: { postId: POST, reason: 'spam' } },
];

// What a request might carry to try to act as someone else or somewhere else. None of it may reach the app.
const NOISE = { reporterMemberId: 'someone-else', note: 'free text is never forwarded', memberId: 'someone-else', organizationId: 1, projectId: 'another-site', authorMemberId: 'x', groupIds: ['all'], isMine: true, postId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', boardId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', topicId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' };

for (const route of ROUTES) {
  test(`${route.name}: asks the app once with the secret, the site host, the session token and only the named fields`, async () => {
    const data = { answered: route.name };
    upstreamAnswer = () => ({ status: route.method === 'POST' && /create/.test(route.upstream) ? 201 : 200, body: { success: true, data, error: null } });
    const res = route.method === 'GET'
      ? await get(`${route.path}${route.path.includes('?') ? '&' : '?'}memberId=someone-else&boardId=other`)
      : await write(route.method, route.path, { ...NOISE, ...route.body });
    assert.ok(res.status === 200 || res.status === 201, `${route.name}: ${res.status} ${res.text}`);
    assert.deepEqual(res.json, { success: true, data, error: null }, 'the answer is passed through as the app gave it');
    assertPrivate(res, route.name);
    const call = theCall(route.name);
    assert.equal(call.url, `/api/site-members-public${route.upstream}`);
    assert.deepEqual(call.body, route.sent, 'nothing else from the address or the body is forwarded');
  });
}

test('a created topic or reply keeps the app\'s 201', async () => {
  upstreamAnswer = () => ({ status: 201, body: { success: true, data: { topicId: TOPIC }, error: null } });
  const res = await write('POST', `/_members/community/boards/${BOARD}/topics`, { title: 'Hello', body: 'First post.' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.json.data, { topicId: TOPIC });
});

test('an id that is not shaped like an id answers the same 404 as an address that does not exist, and the app is never asked', async () => {
  const unknown = await get('/_members/community/nothing-here');
  assert.equal(unknown.status, 404);
  assertPrivate(unknown, 'an address that does not exist');
  const bad = ['1', 'not-an-id', `${BOARD}x`, BOARD.replace(/-/g, ''), '..%2F..%2Fadmin', `${BOARD}%00`, '%3Cscript%3E'];
  for (const id of bad) {
    const attempts = [
      await get(`/_members/community/boards/${id}`),
      await get(`/_members/community/topics/${id}`),
      await write('POST', `/_members/community/boards/${id}/topics`, { title: 'Hello', body: 'First post.' }),
      await write('POST', `/_members/community/topics/${id}/replies`, { body: 'A reply.' }),
      await write('POST', `/_members/community/posts/${id}`, { body: 'Changed.' }),
      await write('DELETE', `/_members/community/posts/${id}`),
    ];
    for (const res of attempts) {
      assert.equal(res.status, 404, id);
      assert.deepEqual(res.json, unknown.json, `${id}: the same body as any address that does not exist`);
      assertPrivate(res, id);
    }
  }
  assert.equal(upstreamCalls.length, 0);
});

test('feed only accepts the selected space, thread or page and ignores identity claims', async () => {
  const res = await write('POST', '/_members/camp/feed', { boardId: BOARD, page: 2, memberId: POST, organizationId: 2 });
  assertPrivate(res, 'feed');
  const call = theCall('feed');
  assert.equal(call.url, '/api/site-members-public/camp/feed');
  assert.deepEqual(call.body, { boardId: BOARD, page: 2 });
});

test('an id in upper case is the same id', async () => {
  await get(`/_members/community/boards/${BOARD.toUpperCase()}`);
  assert.deepEqual(theCall('upper case').body, { boardId: BOARD });
});

test('page is digits only: anything else is left out, never forwarded', async () => {
  for (const page of ['0', '-1', '1e3', '2.5', 'abc', '1;drop', '%20' + '2', '100000', '01']) {
    upstreamCalls.length = 0;
    const res = await get(`/_members/community/topics/${TOPIC}?page=${page}`);
    assert.equal(res.status, 200, page);
    assert.deepEqual(theCall(page).body, { topicId: TOPIC }, page);
  }
  upstreamCalls.length = 0;
  await get(`/_members/community/boards/${BOARD}?page=2&page=3`);
  assert.deepEqual(theCall('repeated page').body, { boardId: BOARD }, 'a repeated page is not a page');
});

test('a write with a missing, empty or wrongly typed field is refused here, and the app is never asked', async () => {
  const cases = [
    ['POST', '/_members/camp/feed', { page: 0 }],
    ['POST', '/_members/camp/reaction', { postId: POST, active: 'no' }],
    ['POST', '/_members/community/profile', {}],
    ['POST', '/_members/community/profile', { displayName: '' }],
    ['POST', '/_members/community/profile', { displayName: ['Avery'] }],
    ['POST', `/_members/community/boards/${BOARD}/topics`, { title: 'Hello' }],
    ['POST', `/_members/community/boards/${BOARD}/topics`, { body: 'First post.' }],
    ['POST', `/_members/community/boards/${BOARD}/topics`, { title: { $ne: '' }, body: 'First post.' }],
    ['POST', `/_members/community/topics/${TOPIC}/replies`, {}],
    ['POST', `/_members/community/topics/${TOPIC}/replies`, { body: 42 }],
    ['POST', `/_members/community/posts/${POST}`, { title: 'Only a title' }],
  ];
  for (const [method, path, body] of cases) {
    const res = await write(method, path, body);
    assert.equal(res.status, 400, `${path} ${JSON.stringify(body)}`);
    assert.equal(res.json.success, false);
    assertPrivate(res, path);
  }
  assert.equal(upstreamCalls.length, 0);
});

test('agree is forwarded only as the one value that means yes', async () => {
  for (const agree of ['true', 'YES', true, 1, ['yes'], { yes: true }]) {
    upstreamCalls.length = 0;
    await write('POST', '/_members/community/profile', { displayName: 'Avery K.', agree });
    assert.deepEqual(theCall(JSON.stringify(agree)).body, { displayName: 'Avery K.' });
  }
});

test('the three routes that carry a post take a body past 8 KiB, up to 24 KiB', async () => {
  // 4,000 characters of three bytes each: the largest post, well past 8 KiB once encoded.
  const post = '字'.repeat(4000);
  assert.ok(Buffer.byteLength(JSON.stringify({ body: post })) > 8 * KIB);
  const large = [
    [`/_members/community/boards/${BOARD}/topics`, { title: 'Hello', body: post }, { boardId: BOARD, title: 'Hello', body: post }],
    [`/_members/community/topics/${TOPIC}/replies`, { body: post }, { topicId: TOPIC, body: post }],
    [`/_members/community/posts/${POST}`, { body: post }, { postId: POST, body: post }],
  ];
  for (const [path, body, sent] of large) {
    upstreamCalls.length = 0;
    const res = await write('POST', path, body);
    assert.equal(res.status, 200, path);
    assert.deepEqual(theCall(path).body, sent, path);
  }
  upstreamCalls.length = 0;
  for (const [path] of large) {
    const res = await write('POST', path, { title: 'Hello', body: 'x'.repeat(25 * KIB) });
    assert.equal(res.status, 413, `${path}: past 24 KiB is refused before it is read`);
    assertPrivate(res, `${path}: too large`);
  }
  assert.equal(upstreamCalls.length, 0);
});

test('every other write keeps the 8 KiB cap, the profile and the delete included', async () => {
  const padding = 'x'.repeat(9 * KIB);
  const small = [
    ['POST', '/_members/community/profile', { displayName: 'Avery K.', padding }],
    ['DELETE', `/_members/community/posts/${POST}`, { padding }],
    ['POST', '/_members/code', { email: 'member@example.test', padding }],
    ['POST', '/_members/signout', { padding }],
  ];
  for (const [method, path, body] of small) {
    const res = await write(method, path, body);
    assert.equal(res.status, 413, `${method} ${path}`);
  }
  assert.equal(upstreamCalls.length, 0);
});

test('a text field past the raw cap is refused here even inside a body that fits', async () => {
  const res = await write('POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'x'.repeat(8001) });
  assert.equal(res.status, 400);
  assert.equal(upstreamCalls.length, 0);
  const atCap = await write('POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'x'.repeat(8000) });
  assert.equal(atCap.status, 200, 'the app measures the cleaned text; this route only bounds the raw one');
});

test('a write from another site, or one not sent as JSON, is refused before the body is read (POST and DELETE)', async () => {
  const writes = [
    ['POST', '/_members/community/profile', { displayName: 'Avery K.' }],
    ['POST', `/_members/community/boards/${BOARD}/topics`, { title: 'Hello', body: 'First post.' }],
    ['POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'A reply.' }],
    ['POST', `/_members/community/posts/${POST}`, { body: 'Changed.' }],
    ['DELETE', `/_members/community/posts/${POST}`, {}],
    ['POST', `/_members/community/posts/${POST}/report`, { reason: 'spam' }],
  ];
  const refusedHeaders = [
    ['another site', { ...COOKIE, origin: 'https://elsewhere.example', 'content-type': 'application/json' }],
    ['a look-alike host', { ...COOKIE, origin: `https://${SITE}.elsewhere.example`, 'content-type': 'application/json' }],
    ['an opaque origin', { ...COOKIE, origin: 'null', 'content-type': 'application/json' }],
    ['this host over plain http', { ...COOKIE, origin: `http://${SITE}`, 'content-type': 'application/json' }],
    ['a form post', { ...COOKIE, origin: `https://${SITE}`, 'content-type': 'application/x-www-form-urlencoded' }],
    ['plain text', { ...COOKIE, origin: `https://${SITE}`, 'content-type': 'text/plain' }],
    // The kinds of body a page on another site can send without asking first, with no Origin at all.
    ['a form post with no origin', { ...COOKIE, 'content-type': 'application/x-www-form-urlencoded' }],
    ['plain text with no origin', { ...COOKIE, 'content-type': 'text/plain' }],
    ['no content type', { ...COOKIE, origin: `https://${SITE}` }],
  ];
  for (const [method, path, body] of writes) {
    for (const [why, headers] of refusedHeaders) {
      const res = await write(method, path, body, headers);
      assert.equal(res.status, 403, `${method} ${path}: ${why}`);
      assertPrivate(res, `${method} ${path}: ${why}`);
    }
  }
  assert.equal(upstreamCalls.length, 0);
});

test('the app\'s refusals pass through with their status and body: 401, 404, 409, 429, 503', async () => {
  const refusals = [
    [401, 'SITE_MEMBERS_SIGN_IN_REQUIRED'],
    [404, 'SITE_MEMBERS_BOARDS_NOT_FOUND'],
    [409, 'SITE_MEMBERS_COMMUNITY_PROFILE_NEEDED'],
    [409, 'SITE_MEMBERS_COMMUNITY_EDIT_WINDOW_PASSED'],
    [409, 'SITE_MEMBERS_COMMUNITY_FULL'],
    [429, 'SITE_MEMBERS_RATE_LIMITED'],
    [503, 'SITE_MEMBERS_UNAVAILABLE'],
  ];
  for (const [status, code] of refusals) {
    const body = { success: false, data: null, error: { code, message: 'Refused.', details: null } };
    upstreamAnswer = () => ({ status, body });
    const read = await get(`/_members/community/topics/${TOPIC}`);
    const reply = await write('POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'A reply.' });
    const remove = await write('DELETE', `/_members/community/posts/${POST}`);
    for (const res of [read, reply, remove]) {
      assert.equal(res.status, status, code);
      assert.deepEqual(res.json, body, code);
      assertPrivate(res, code);
    }
  }
});

test('how long to wait is passed on when the app says it in whole seconds, and never otherwise', async () => {
  const limited = { success: false, data: null, error: { code: 'SITE_MEMBERS_RATE_LIMITED', message: 'Wait.', details: null } };
  upstreamAnswer = () => ({ status: 429, body: limited, headers: { 'retry-after': '1800' } });
  const reply = await write('POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'A reply.' });
  assert.equal(reply.status, 429);
  assert.equal(reply.headers['retry-after'], '1800');
  const read = await get('/_members/community');
  assert.equal(read.headers['retry-after'], '1800');

  upstreamAnswer = () => ({ status: 429, body: limited, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } });
  assert.equal((await get('/_members/community')).headers['retry-after'], undefined, 'only plain seconds are passed on');
  upstreamAnswer = () => ({ status: 200, body: { success: true, data: {}, error: null } });
  assert.equal((await get('/_members/community')).headers['retry-after'], undefined);
});

test('a visitor with no session is still forwarded, with no token, and gets the app\'s answer', async () => {
  upstreamAnswer = () => ({ status: 401, body: { success: false, data: null, error: { code: 'SITE_MEMBERS_SIGN_IN_REQUIRED', message: 'Sign in to open this.', details: null } } });
  const res = await get('/_members/community', {});
  assert.equal(res.status, 401);
  assertPrivate(res, 'signed out');
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].headers['x-alloro-member-token'], undefined);
});

test('with no secret configured the app is never asked, on a read or a write', async () => {
  delete process.env.SITE_MEMBERS_RENDERER_SECRET;
  const read = await get('/_members/community');
  const reply = await write('POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'A reply.' });
  const remove = await write('DELETE', `/_members/community/posts/${POST}`);
  for (const res of [read, reply, remove]) {
    assert.equal(res.status, 503);
    assert.equal(res.json.success, false);
    assertPrivate(res, 'unavailable');
  }
  assert.equal(upstreamCalls.length, 0);
});

test('no other method reaches a community route', async () => {
  const attempts = [
    ['POST', '/_members/community'],
    ['POST', `/_members/community/boards/${BOARD}`],
    ['POST', `/_members/community/topics/${TOPIC}`],
    ['DELETE', `/_members/community/topics/${TOPIC}`],
    ['DELETE', `/_members/community/boards/${BOARD}`],
    ['PUT', `/_members/community/posts/${POST}`],
    ['PATCH', `/_members/community/posts/${POST}`],
    ['GET', `/_members/community/posts/${POST}`],
    ['GET', '/_members/community/profile'],
    ['GET', `/_members/community/posts/${POST}/report`],
    ['DELETE', `/_members/community/posts/${POST}/report`],
    ['PUT', `/_members/community/posts/${POST}/report`],
  ];
  for (const [method, path] of attempts) {
    const res = method === 'GET' ? await get(path) : await write(method, path, { body: 'x', displayName: 'x', title: 'x' });
    assert.ok(res.status >= 400, `${method} ${path} answered ${res.status}`);
  }
  assert.equal(upstreamCalls.length, 0);
});

test('the other member routes keep the headers they had: the community headers are not added to them', async () => {
  const res = await request('POST', '/_members/signout', { headers: SAME_SITE, body: {} });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-robots-tag'], undefined);
  // An address that only starts like the community's is not the community's.
  const near = await get('/_members/communityx');
  assert.equal(near.headers['cache-control'], 'no-store');
});

// ---------------------------------------------------------------------------
// Reporting a post (getAlloro/alloro plans/12032026-members-community-safety, T7)
// ---------------------------------------------------------------------------

test('a report with no reason, or one that cannot be a reason, is refused here, and the app is never asked', async () => {
  const bodies = [{}, { reason: '' }, { reason: 5 }, { reason: ['spam'] }, { reason: 'Spam' }, { reason: 'spam now' }, { reason: 'x'.repeat(25) }, { reason: '<b>' }];
  for (const body of bodies) {
    const res = await write('POST', `/_members/community/posts/${POST}/report`, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assertPrivate(res, JSON.stringify(body));
  }
  const badId = await write('POST', '/_members/community/posts/not-an-id/report', { reason: 'spam' });
  assert.equal(badId.status, 404);
  assertPrivate(badId, 'bad id');
  assert.equal(upstreamCalls.length, 0);
});

test('a report keeps the 8 KiB cap: it carries a reason, never a post', async () => {
  const res = await write('POST', `/_members/community/posts/${POST}/report`, { reason: 'spam', padding: 'x'.repeat(9 * KIB) });
  assert.equal(res.status, 413);
  assert.equal(upstreamCalls.length, 0);
});

test('the app\'s answers to a report pass through as given: 201, the own-post 409, 404 and 429 with how long to wait', async () => {
  const answers = [
    [201, { success: true, data: { reported: true }, error: null }, {}],
    [409, { success: false, data: null, error: { code: 'SITE_MEMBERS_COMMUNITY_OWN_POST', message: "You can't report your own post.", details: null } }, {}],
    [404, { success: false, data: null, error: { code: 'SITE_MEMBERS_BOARDS_NOT_FOUND', message: 'Not found.', details: null } }, {}],
    [429, { success: false, data: null, error: { code: 'SITE_MEMBERS_RATE_LIMITED', message: 'Too many.', details: null } }, { 'retry-after': '120' }],
  ];
  for (const [status, body, headers] of answers) {
    upstreamCalls.length = 0;
    upstreamAnswer = () => ({ status, body, headers });
    const res = await write('POST', `/_members/community/posts/${POST}/report`, { reason: 'unkind' });
    assert.equal(res.status, status);
    assert.deepEqual(res.json, body);
    assertPrivate(res, String(status));
    if (headers['retry-after']) assert.equal(res.headers['retry-after'], '120');
    assert.deepEqual(theCall(String(status)).body, { postId: POST, reason: 'unkind' });
  }
});

test('a refused write keeps the details the app sent: the word a member typed and its field reach the page', async () => {
  const body = {
    success: false,
    data: null,
    error: { code: 'SITE_MEMBERS_COMMUNITY_WORD_BLOCKED', message: 'This community doesn\'t allow the word "zzblocked". Change it and post again.', details: { word: 'zzblocked', field: 'body' } },
  };
  upstreamAnswer = () => ({ status: 400, body });
  for (const [path, sent] of [
    [`/_members/community/topics/${TOPIC}/replies`, { body: 'A reply with zzblocked.' }],
    [`/_members/community/boards/${BOARD}/topics`, { title: 'Hello', body: 'zzblocked' }],
    [`/_members/community/posts/${POST}`, { body: 'zzblocked' }],
    ['/_members/community/profile', { displayName: 'zzblocked' }],
  ]) {
    const res = await write('POST', path, sent);
    assert.equal(res.status, 400, path);
    assert.deepEqual(res.json, body, path);
    assertPrivate(res, path);
  }
});

test('closed and paused pass through as the app\'s own 409', async () => {
  for (const code of ['SITE_MEMBERS_COMMUNITY_TOPIC_CLOSED', 'SITE_MEMBERS_COMMUNITY_POSTING_PAUSED']) {
    const body = { success: false, data: null, error: { code, message: 'Refused.', details: null } };
    upstreamAnswer = () => ({ status: 409, body });
    const res = await write('POST', `/_members/community/topics/${TOPIC}/replies`, { body: 'A reply.' });
    assert.equal(res.status, 409, code);
    assert.deepEqual(res.json, body, code);
  }
});
