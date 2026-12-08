const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  countablePath,
  cameFromGoogle,
  createPageMissCounter,
  isPageMissSensorEnabled,
  recordPageMiss,
  MAX_PATH_LENGTH,
} = require('../dist/services/page-miss.service');

const PERSON = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';

test('the switch is on only for exactly "true"', () => {
  assert.equal(isPageMissSensorEnabled({}), false);
  assert.equal(isPageMissSensorEnabled({ PAGE_MISS_SENSOR_ENABLED: '1' }), false);
  assert.equal(isPageMissSensorEnabled({ PAGE_MISS_SENSOR_ENABLED: 'true' }), true);
});

test('counts a person on a dead page, strips the query string, caps the length', () => {
  assert.equal(countablePath({ path: '/post/old-article?utm_source=x&email=a@b.c', userAgent: PERSON }), '/post/old-article');
  assert.equal(countablePath({ path: '/' + 'a'.repeat(500), userAgent: PERSON }).length, MAX_PATH_LENGTH);
});

test('skips bots, missing user agents, assets and probe paths', () => {
  assert.equal(countablePath({ path: '/old', userAgent: 'Googlebot/2.1' }), null);
  assert.equal(countablePath({ path: '/old', userAgent: undefined }), null);
  assert.equal(countablePath({ path: '/img/logo.png', userAgent: PERSON }), null);
  assert.equal(countablePath({ path: '/wp-login.php', userAgent: PERSON }), null);
  assert.equal(countablePath({ path: '/.env', userAgent: PERSON }), null);
});

test('marks a visit from Google by the Referer host only', () => {
  assert.equal(cameFromGoogle('https://www.google.com/'), true);
  assert.equal(cameFromGoogle('https://www.google.co.uk/search'), true);
  assert.equal(cameFromGoogle('https://google.evil.example/'), false);
  assert.equal(cameFromGoogle('https://example.com/?q=google.com'), false);
  assert.equal(cameFromGoogle('not a url'), false);
  assert.equal(cameFromGoogle(undefined), false);
});

test('adds repeat visits into one row per site, path, day and source, written in one call', async () => {
  const writes = [];
  const at = new Date('2026-12-08T10:00:00Z');
  const counter = createPageMissCounter({ write: async (rows) => { writes.push(rows); }, now: () => at });
  counter.record('p1', { path: '/old', userAgent: PERSON });
  counter.record('p1', { path: '/old?x=1', userAgent: PERSON });
  counter.record('p1', { path: '/old', userAgent: PERSON, referer: 'https://www.google.com/' });
  counter.record('p1', { path: '/old', userAgent: 'bingbot' });
  await counter.flush();
  assert.equal(writes.length, 1);
  const rows = writes[0].sort((a, b) => Number(a.from_google) - Number(b.from_google));
  assert.deepEqual(rows.map((r) => [r.path, r.day, r.from_google, r.hits]), [
    ['/old', '2026-12-08', false, 2],
    ['/old', '2026-12-08', true, 1],
  ]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['day', 'first_seen_at', 'from_google', 'hits', 'last_seen_at', 'path', 'project_id']);
  await counter.flush();
  assert.equal(writes.length, 1, 'an empty flush writes nothing');
});

test('a failed write is dropped and never throws', async () => {
  const counter = createPageMissCounter({ write: async () => { throw new Error('db down'); } });
  counter.record('p1', { path: '/old', userAgent: PERSON });
  await counter.flush();
  assert.equal(counter.pendingKeys(), 0);
});

test('holds at most the key cap between flushes, but still adds to keys it holds', () => {
  const counter = createPageMissCounter({ write: async () => {}, maxPendingKeys: 2 });
  counter.record('p1', { path: '/a', userAgent: PERSON });
  counter.record('p1', { path: '/b', userAgent: PERSON });
  counter.record('p1', { path: '/c', userAgent: PERSON });
  counter.record('p1', { path: '/a', userAgent: PERSON });
  assert.equal(counter.pendingKeys(), 2);
});

test('recordPageMiss does nothing while the switch is off', () => {
  delete process.env.PAGE_MISS_SENSOR_ENABLED;
  assert.doesNotThrow(() => recordPageMiss('p1', { path: '/old', userAgent: PERSON }));
});
