const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { before, beforeEach, after, test, mock } = require('node:test');
const express = require('express');

// Execute the real renderer router against a harmless OS-port app stub. No DB, mail or payment calls.
const TOKEN = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG0';
const SECRET = 'synthetic-renderer-secret';
const HOST = 'members.example.test';
const UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const calls = [];
let answer;
let upstream;
let server;
const HEADERS = { cookie: `alloro_member=${TOKEN}`, 'content-type': 'application/json', origin: `https://${HOST}` };
const signup = { lines: [{ ticketTypeId: UUID, quantity: 2 }], answers: { q: 'answer' }, formToken: 'issued-token', website: '' };
const booking = { attemptId: UUID, serviceId: 23, locationId: null, staffId: 7, startsAt: '2026-12-20T14:00:00.000Z', phone: '123', note: 'Hello', formToken: 'issued-token', website: '' };
const routes = [
  ['GET', '/_members/events/workshop', '/events/read', undefined, { slug: 'workshop' }],
  ['POST', '/_members/events/workshop/reserve', '/events/reserve', signup, { slug: 'workshop', ...signup }],
  ['POST', '/_members/events/workshop/checkout', '/events/checkout', signup, { slug: 'workshop', ...signup }],
  ['POST', '/_members/events/workshop/waitlist', '/events/waitlist', { ticketTypeId: UUID, quantity: 1, formToken: 'token' }, { slug: 'workshop', ticketTypeId: UUID, quantity: 1, formToken: 'token' }],
  ['GET', '/_members/events?memberId=ignored', '/events/list', undefined, {}],
  ['GET', '/_members/bookings/config?organizationId=ignored', '/bookings/config', undefined, {}],
  ['GET', '/_members/bookings/slots?serviceId=23&locationId=5&staffId=7&from=2026-12-20&to=2026-12-21', '/bookings/slots', undefined, { serviceId: 23, locationId: 5, staffId: 7, from: '2026-12-20', to: '2026-12-21' }],
  ['POST', '/_members/bookings/requests', '/bookings/requests', booking, booking],
];

before(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
      res.end(answer.raw === undefined ? JSON.stringify(answer.body) : answer.raw);
    });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  process.env.API_BASE_URL = `http://127.0.0.1:${upstream.address().port}`;
  const { membersRouter } = require('../dist/routes/members');
  const app = express(); app.use(membersRouter);
  app.use((_req, res) => res.status(599).send('must not fall through'));
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
});
beforeEach(() => {
  calls.length = 0; process.env.SITE_MEMBERS_RENDERER_SECRET = SECRET;
  answer = { status: 200, body: { success: true, data: { marker: 'stub' }, error: null }, headers: {} };
});
after(async () => {
  mock.restoreAll(); server.closeAllConnections(); upstream.closeAllConnections();
  await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
});

function request(method, path, body, headers = HEADERS) {
  return new Promise((resolve, reject) => {
    const raw = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method,
      headers: Object.fromEntries(Object.entries({ host: HOST, ...headers, ...(raw === undefined ? {} : { 'content-length': Buffer.byteLength(raw) }) }).filter(([, value]) => value !== undefined)) }, res => {
      let text = ''; res.on('data', chunk => { text += chunk; }); res.on('end', () => {
        let json; try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject); req.end(raw);
  });
}
function privateAnswer(res) {
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.match(res.headers.vary || '', /Cookie/i);
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
}

for (const [method, browserPath, appPath, body, expected] of routes) {
  test(`${method} ${browserPath} forwards only the fixed ${appPath} call`, async () => {
    const poisoned = body ? { ...body, memberId: OTHER, organizationId: 999, name: 'forged', email: 'forged@example.test', price: 1, status: 'paid', target: '/evil' } : undefined;
    if (poisoned?.lines) poisoned.lines = poisoned.lines.map(line => ({ ...line, price: 1, memberId: OTHER }));
    const res = await request(method, browserPath, poisoned, { ...HEADERS, 'x-forwarded-for': '192.0.2.1, 198.51.100.9', 'x-alloro-site-host': 'evil.test', authorization: 'Bearer do-not-forward', 'x-alloro-member-token': 'forged' });
    assert.equal(res.status, 200); privateAnswer(res); assert.equal(calls.length, 1);
    const call = calls[0]; assert.equal(call.method, 'POST'); assert.equal(call.url, `/api/site-members-public${appPath}`);
    assert.deepEqual(call.body, expected); assert.equal(call.headers['x-alloro-renderer-secret'], SECRET);
    assert.equal(call.headers['x-alloro-site-host'], HOST); assert.equal(call.headers['x-alloro-member-token'], TOKEN);
    assert.equal(call.headers['x-alloro-visitor-ip'], '198.51.100.9');
    assert.equal(call.headers.cookie, undefined); assert.equal(call.headers.authorization, undefined); assert.equal(call.headers['x-alloro-visitor-agent'], undefined);
  });
  test(`${method} ${browserPath} rejects absent or malformed cookies without any app call`, async () => {
    for (const cookie of [undefined, 'alloro_member=bad', 'other_cookie=value']) {
      const { cookie: ignored, ...headers } = HEADERS;
      const res = await request(method, browserPath, body, { ...headers, ...(cookie ? { cookie } : {}) });
      assert.equal(res.status, 401); privateAnswer(res);
    }
    assert.equal(calls.length, 0);
  });
}

test('cross-site and non-JSON requests fail before forwarding, with private headers', async () => {
  for (const [method, path, , body] of routes) {
    const cross = await request(method, path, body, { ...HEADERS, origin: 'https://evil.example.test' });
    assert.equal(cross.status, 403); privateAnswer(cross);
    const text = await request(method, path, body, { ...HEADERS, 'content-type': 'text/plain' });
    assert.equal(text.status, 403); privateAnswer(text);
  }
  const { 'content-type': ignored, ...untyped } = HEADERS;
  const untypedRead = await request('GET', '/_members/events', 'not JSON', untyped);
  assert.equal(untypedRead.status, 403); privateAnswer(untypedRead);
  assert.equal(calls.length, 0);
});

test('malformed JSON, invalid host and unsupported feature paths cannot escape to the app or page renderer', async () => {
  const malformed = await request('POST', '/_members/events/workshop/reserve', '{');
  assert.equal(malformed.status, 400); privateAnswer(malformed);
  const invalidHost = await request('GET', '/_members/events', undefined, { ...HEADERS, host: 'bad host', origin: undefined });
  assert.equal(invalidHost.status, 400); privateAnswer(invalidHost);
  for (const [method, path] of [['GET', '/_members/events/read/extra'], ['POST', '/_members/events'], ['GET', '/_members/bookings/requests'], ['DELETE', '/_members/events/workshop/reserve'], ['HEAD', '/_members/events'], ['HEAD', '/_members/bookings/config'], ['GET', '/_members/events/orders/cs_test']]) {
    const res = await request(method, path); assert.equal(res.status, 404); privateAnswer(res);
  }
  assert.equal(calls.length, 0);
});

test('event writes have exactly 16 KiB while bookings and reads retain 8 KiB', async () => {
  const padded = (base, bytes) => {
    const value = { ...base, padding: '' }; const initial = Buffer.byteLength(JSON.stringify(value));
    value.padding = 'x'.repeat(bytes - initial); const encoded = JSON.stringify(value);
    assert.equal(Buffer.byteLength(encoded), bytes); return encoded;
  };
  const cases = ['reserve', 'checkout', 'waitlist'].map(action => ['POST', `/_members/events/workshop/${action}`,
    action === 'waitlist' ? { ticketTypeId: UUID, quantity: 1, formToken: 'token' } : signup, 16 * 1024]);
  cases.push(['POST', '/_members/bookings/requests', booking, 8 * 1024], ['GET', '/_members/events', {}, 8 * 1024]);
  for (const [method, path, body, limit] of cases) {
    const accepted = await request(method, path, padded(body, limit)); assert.equal(accepted.status, 200); privateAnswer(accepted);
    const refused = await request(method, path, padded(body, limit + 1)); assert.equal(refused.status, 413); privateAnswer(refused);
  }
  assert.equal(calls.length, cases.length);
});

test('typed nested event and booking input validation prevents upstream amplification', async () => {
  const badEvents = [{ ...signup, lines: [] }, { ...signup, lines: [{ ticketTypeId: 'bad', quantity: 1 }] },
    { ...signup, lines: [{ ticketTypeId: UUID, quantity: 1.5 }] }, { ...signup, lines: [{ ticketTypeId: UUID, quantity: 51 }] },
    { ...signup, lines: [signup.lines[0], signup.lines[0]] }, { ...signup, answers: { q: 42 } },
    { ...signup, answers: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`q${i}`, 'x'])) }, { ...signup, formToken: '' }];
  for (const body of badEvents) assert.equal((await request('POST', '/_members/events/workshop/reserve', body)).status, 400);
  const badBookings = [{ ...booking, serviceId: '23' }, { ...booking, serviceId: 2147483648 }, { ...booking, locationId: 0 },
    { ...booking, attemptId: 'bad' }, { ...booking, startsAt: '2026-02-31T10:00:00Z' }, { ...booking, phone: 123 }, { ...booking, note: 'x'.repeat(2001) }];
  for (const body of badBookings) assert.equal((await request('POST', '/_members/bookings/requests', body)).status, 400);
  for (const query of ['serviceId=bad&from=2026-12-20&to=2026-12-21', 'serviceId=23&from=2026-02-31&to=2026-12-21', 'serviceId=23&serviceId=24&from=2026-12-20&to=2026-12-21']) {
    assert.equal((await request('GET', `/_members/bookings/slots?${query}`)).status, 400);
  }
  assert.equal(calls.length, 0);
});

test('app status/envelope and numeric Retry-After pass through without a public fallback', async () => {
  for (const status of [200, 401, 403, 404, 429, 503]) {
    answer = { status, body: status === 200 ? { success: true, data: [], error: null } : { success: false, data: null, error: { code: 'REFUSED', message: 'Private refusal' } }, headers: { 'retry-after': '17' } };
    const res = await request('GET', '/_members/events'); assert.equal(res.status, status);
    assert.deepEqual(res.json, answer.body); assert.equal(res.headers['retry-after'], '17'); privateAnswer(res);
  }
  answer.headers['retry-after'] = 'not-a-number';
  assert.equal((await request('GET', '/_members/events')).headers['retry-after'], undefined);
  assert.equal(calls.length, 7);
});

test('upstream malformed/incomplete JSON, redirects, network failure and missing secret sanitize to 503', async () => {
  for (const body of ['{', JSON.stringify({ success: true }), JSON.stringify({ success: false, data: null, error: { message: 'internal secret' } })]) {
    answer = { status: 500, raw: body, headers: {} };
    const res = await request('GET', '/_members/events'); assert.equal(res.status, 503); privateAnswer(res);
    assert.doesNotMatch(res.text, /internal secret|SyntaxError|http:\/\//);
  }
  answer = { status: 302, raw: '', headers: { location: `${process.env.API_BASE_URL}/should-never-be-followed` } };
  assert.equal((await request('GET', '/_members/events')).status, 503); assert.equal(calls.length, 4);
  delete process.env.SITE_MEMBERS_RENDERER_SECRET;
  assert.equal((await request('GET', '/_members/events')).status, 503); assert.equal(calls.length, 4);
  process.env.SITE_MEMBERS_RENDERER_SECRET = SECRET;
  const saved = process.env.API_BASE_URL; process.env.API_BASE_URL = 'http://127.0.0.1:1';
  try { assert.equal((await request('GET', '/_members/events')).status, 503); } finally { process.env.API_BASE_URL = saved; }
});

test('the shared transport deadline aborts an unresponsive upstream and clears its timer', async () => {
  const forwarding = require('../dist/routes/member-forwarding');
  let scheduled; let cleared = false; let seenSignal;
  const timeout = mock.method(global, 'setTimeout', (callback, delay) => { assert.equal(delay, 10000); scheduled = callback; return 71; });
  const clear = mock.method(global, 'clearTimeout', id => { assert.equal(id, 71); cleared = true; });
  const fetch = mock.method(global, 'fetch', async (_url, options) => {
    seenSignal = options.signal;
    return await new Promise((_resolve, reject) => { options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
  });
  try {
    const pending = forwarding.callApp({ method: 'POST', path: '/events/list', host: HOST, visitorIp: null, token: TOKEN, body: {} });
    scheduled(); assert.equal(await pending, null); assert.equal(seenSignal.aborted, true); assert.equal(cleared, true);
  } finally { timeout.mock.restore(); clear.mock.restore(); fetch.mock.restore(); }
});


test('route case and trailing slash do not change fixed targets or private headers', async () => {
  for (const [method, path, body, expected] of [
    ['GET', '/_MEMBERS/EVENTS/', undefined, '/events/list'],
    ['POST', '/_MEMBERS/EVENTS/workshop/RESERVE/', signup, '/events/reserve'],
    ['GET', '/_MEMBERS/BOOKINGS/CONFIG/', undefined, '/bookings/config'],
  ]) {
    const res = await request(method, path, body); assert.equal(res.status, 200); privateAnswer(res);
    assert.equal(calls[calls.length - 1].url, `/api/site-members-public${expected}`);
  }
});

test('legacy Everyone forms and module-off courses still reach the app without a member cookie', async () => {
  const { cookie: ignored, ...headers } = HEADERS;
  const res = await request('POST', '/_members/forms/submit', { formId: UUID, formName: 'Everyone', contents: { Name: 'Allowed anonymous' } }, headers);
  assert.equal(res.status, 200); assert.equal(calls.length, 1); assert.equal(calls[0].url, '/api/site-members-public/forms/submit');
  assert.equal(calls[0].headers['x-alloro-member-token'], undefined);
  answer = { status: 404, body: { success: false, data: null, error: { code: 'MODULE_OFF', message: 'Not found.' } }, headers: {} };
  const course = await request('GET', '/_members/courses', undefined, headers);
  assert.equal(course.status, 404); assert.equal(course.json.error.code, 'MODULE_OFF'); assert.equal(calls.length, 2);
});


test('implicit HEAD requests are unknown paths rather than additional cookie-gated routes', async () => {
  const { cookie: ignored, ...headers } = HEADERS;
  const res = await request('HEAD', '/_members/events/workshop', undefined, headers);
  assert.equal(res.status, 404); privateAnswer(res); assert.equal(calls.length, 0);
});


test('member booking intake uses the fixed private path and validated actual Origin with its renderer port', async () => {
  const localHost = 'audience.localhost:49123';
  const body = { serviceId: 23, returnPath: '/members/book?step=time', formToken: 'issued-token', website: '' };
  const res = await request('POST', '/_members/bookings/intake-link', { ...body, email: 'forged@example.test', offer: { kind: 'store_product', id: UUID }, origin: 'https://evil.test' },
    { ...HEADERS, host: localHost, origin: `http://${localHost}` });
  assert.equal(res.status, 200); privateAnswer(res); assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/site-members-public/bookings/intake-link');
  assert.deepEqual(calls[0].body, body); assert.equal(calls[0].headers.origin, `http://${localHost}`);
  assert.equal(calls[0].headers['x-alloro-site-host'], 'audience.localhost');
});

test('member booking intake refuses absent Origin, wrong method, malformed input and oversized bodies without an app call', async () => {
  const body = { serviceId: 23, formToken: 'issued-token' };
  const missing = await request('POST', '/_members/bookings/intake-link', body, { ...HEADERS, origin: undefined });
  assert.equal(missing.status, 403); privateAnswer(missing);
  for (const bad of [{ ...body, serviceId: '23' }, { ...body, returnPath: '//evil.test' }, { ...body, returnPath: '/bad#fragment' }, { ...body, formToken: '' }, { ...body, website: 'x'.repeat(201) }]) {
    const res = await request('POST', '/_members/bookings/intake-link', bad); assert.equal(res.status, 400); privateAnswer(res);
  }
  for (const method of ['GET', 'HEAD', 'PUT']) {
    const res = await request(method, '/_members/bookings/intake-link'); assert.equal(res.status, 404); privateAnswer(res);
  }
  const huge = await request('POST', '/_members/bookings/intake-link', { ...body, padding: 'x'.repeat(8192) });
  assert.equal(huge.status, 413); privateAnswer(huge); assert.equal(calls.length, 0);
});

test('member booking request retains only a bounded named native intake pass', async () => {
  for (const pass of ['signed.native-pass', 'p'.repeat(600)]) {
    const res = await request('POST', '/_members/bookings/requests', { ...booking, intakePass: pass });
    assert.equal(res.status, 200); assert.equal(calls.at(-1).body.intakePass, pass);
  }
  const count = calls.length;
  for (const pass of ['', 'p'.repeat(601), 17, null, ['token']]) {
    const res = await request('POST', '/_members/bookings/requests', { ...booking, intakePass: pass });
    assert.equal(res.status, 400); privateAnswer(res);
  }
  assert.equal(calls.length, count);
  const legacy = await request('POST', '/_members/bookings/requests', booking);
  assert.equal(legacy.status, 200); assert.equal(calls.at(-1).body.intakePass, undefined);
  assert.equal(calls.at(-1).headers.origin, undefined);
});

const privateReservation = '/_members/events/workshop/reserve';
const agreement = { documentSha256: 'ab'.repeat(32), preview: 'header.payload.proof', hasConsented: true, typedName: 'Alex Example' };
const browser = { ...HEADERS, 'user-agent': 'T'.repeat(550), 'x-alloro-visitor-agent': 'forged' };

test('private event reservation carries only the signed preview, consent and trusted browser context', async () => {
  for (const signed of [agreement, { ...agreement, preview: 'a.b.' + 'c'.repeat(1796), typedName: 'X'.repeat(200) }]) {
    const res = await request('POST', privateReservation, {
      ...signup, signature: { ...signed, typedName: ' ' + signed.typedName + ' ' }, visitorAgent: 'forged', memberId: OTHER,
    }, browser);
    assert.equal(res.status, 200); privateAnswer(res);
    const call = calls.at(-1);
    assert.equal(call.url, '/api/site-members-public/events/reserve');
    assert.deepEqual(call.body, { slug: 'workshop', ...signup, signature: signed });
    assert.equal(call.headers['x-alloro-visitor-agent'], 'T'.repeat(512));
    assert.equal(call.headers['x-alloro-member-token'], TOKEN);
  }
});

test('partial signatures and untrusted signature fields never reach reservation', async () => {
  for (const signature of [null, false, [], {}, { ...agreement, hasConsented: 'true' }, { ...agreement, hasConsented: false },
    { ...agreement, typedName: '  ' }, { ...agreement, typedName: 'x'.repeat(201) }, { ...agreement, typedName: 1 },
    { ...agreement, documentSha256: 'x'.repeat(64) }, { ...agreement, documentSha256: 'a'.repeat(63) },
    { ...agreement, preview: 'a.b.' + 'c'.repeat(1797) }, { ...agreement, preview: 'invalid' }, { ...agreement, preview: null },
    { ...agreement, memberId: OTHER }, { ...agreement, documentHtml: 'untrusted' }]) {
    const res = await request('POST', privateReservation, { ...signup, signature });
    assert.equal(res.status, 400); privateAnswer(res);
  }
  assert.equal(calls.length, 0);
});

test('unsigned reservations, checkout and waitlist never pass a visitor agent or signature', async () => {
  for (const [method, path, , body, expected] of routes.slice(1, 4)) {
    const payload = path === privateReservation ? body : { ...body, signature: agreement };
    const res = await request(method, path, payload, browser);
    assert.equal(res.status, 200); privateAnswer(res);
    assert.deepEqual(calls.at(-1).body, expected);
    assert.equal(calls.at(-1).headers['x-alloro-visitor-agent'], undefined);
  }
});

test('signed intake forwards bounded multiple picks and rejects malformed answers', async () => {
  for (const picks of [[null], [['nested']], Array(13).fill('One'), ['x'.repeat(121)]]) {
    const bad = await request('POST', privateReservation, { ...signup, answers: { picks }, signature: agreement });
    assert.equal(bad.status, 400);
  }
  assert.equal(calls.length, 0);
  const answers = { sector: 'Photography', services: ['Portraits', 'Events'] };
  const result = await request('POST', privateReservation, { ...signup, answers, signature: agreement });
  assert.equal(result.status, 200);
  assert.deepEqual(calls.at(-1).body.answers, answers);
  privateAnswer(result);
});
