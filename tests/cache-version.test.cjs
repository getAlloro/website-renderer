// Per-site cache version and the Redis client limits
// (plans/12182026-no-ticket-render-hang-nocache-plan.md).
const assert = require('node:assert/strict');
const net = require('node:net');
const { after, test } = require('node:test');

const redisLib = require('../dist/lib/redis');
const cacheVersion = require('../dist/lib/cacheVersion');

const { prepareSiteCache, runInCacheScope, siteCacheKey, templateCacheKey, cacheUnavailable, flushSiteCache, readCacheVersions } = cacheVersion;
const original = redisLib.getRedis;
after(() => { redisLib.getRedis = original; });

function memoryRedis(store = new Map(), ops = []) {
  return {
    store, ops,
    get: async (key) => { ops.push(['get', key]); return store.has(key) ? store.get(key) : null; },
    set: async (key, value, ...options) => {
      ops.push(['set', key, ...options]);
      if (options.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    incr: async (key) => { ops.push(['incr', key]); const next = (parseInt(store.get(key) ?? '0', 10) || 0) + 1; store.set(key, String(next)); return next; },
    del: async (key) => { ops.push(['del', key]); return store.delete(key) ? 1 : 0; },
  };
}

test('outside a request scope, or before the version is read, versioned keys are null (render uncached)', async () => {
  assert.equal(siteCacheKey('menu:p:main'), null);
  assert.equal(templateCacheKey('pb:t:list'), null);
  await runInCacheScope(async () => {
    assert.equal(siteCacheKey('menu:p:main'), null, 'pending');
    assert.equal(cacheUnavailable(), false);
  });
});

test('the version suffix goes at the end, :cv for site keys and :tv for template keys; a missing counter is 0', async () => {
  const redis = memoryRedis(new Map([['cgen:t:t1', '7']]));
  redisLib.getRedis = () => redis;
  await runInCacheScope(async () => {
    assert.equal(await prepareSiteCache('p1', 't1', false), null);
    assert.equal(siteCacheKey('menu:p1:main'), 'menu:p1:main:cv0');
    assert.equal(templateCacheKey('pb:t1:list'), 'pb:t1:list:tv7');
  });
  assert.deepEqual(redis.ops, [['get', 'cgen:p1'], ['get', 'cgen:t:t1']], 'two single-key GETs, no MGET');
});

test('a garbage counter counts as 0', async () => {
  redisLib.getRedis = () => memoryRedis(new Map([['cgen:p1', 'x'], ['cgen:t:t1', '-4']]));
  assert.deepEqual(await readCacheVersions('p1', 't1'), { cv: 0, tv: 0 });
});

test('the flush is single-key commands only: SET NX EX 10, two INCRs, one DEL per fixed key', async () => {
  const redis = memoryRedis();
  redisLib.getRedis = () => redis;
  const result = await flushSiteCache('p1', 't1');
  assert.deepEqual(result, { outcome: 'flushed', versions: { cv: 1, tv: 1 } });
  assert.deepEqual(redis.ops[0], ['set', 'cflush:p1', 'EX', 10, 'NX']);
  assert.deepEqual(redis.ops.slice(1).map(([kind, key]) => `${kind} ${key}`).sort(), [
    'del redir:p1', 'del robots:p1', 'del shopblock:p1', 'del sitemap:p1', 'incr cgen:p1', 'incr cgen:t:t1',
  ]);
  assert.deepEqual(await flushSiteCache('p1', 't1'), { outcome: 'recent' });
  assert.equal(redis.store.get('cgen:p1'), '1');
});

test('a site without a template bumps only its own counter', async () => {
  const redis = memoryRedis();
  redisLib.getRedis = () => redis;
  assert.deepEqual(await flushSiteCache('p2', null), { outcome: 'flushed', versions: { cv: 1, tv: 0 } });
  assert.equal(redis.ops.some(([, key]) => key.startsWith('cgen:t:')), false);
});

test('after a flush the scope uses the INCR replies, with no extra version read', async () => {
  const redis = memoryRedis(new Map([['cgen:p1', '4'], ['cgen:t:t1', '9']]));
  redisLib.getRedis = () => redis;
  await runInCacheScope(async () => {
    assert.equal(await prepareSiteCache('p1', 't1', true), 'flushed');
    assert.equal(siteCacheKey('sp:p1:x:y'), 'sp:p1:x:y:cv5');
    assert.equal(templateCacheKey('mt:t1:nav'), 'mt:t1:nav:tv10');
  });
  assert.equal(redis.ops.filter(([kind]) => kind === 'get').length, 0);
});

test('a failing Redis marks the request unavailable: no versioned or fixed-name key, one wait only', async () => {
  const ops = [];
  redisLib.getRedis = () => ({ get: async (key) => { ops.push(key); throw new Error('Command timed out'); } });
  await runInCacheScope(async () => {
    assert.equal(await prepareSiteCache('p1', 't1', false), null);
    assert.equal(cacheUnavailable(), true);
    assert.equal(siteCacheKey('menu:p1:main'), null);
    assert.equal(templateCacheKey('pb:t1:x'), null);
    assert.equal(cacheVersion.sitemapCacheKey('p1'), null);
    assert.equal(cacheVersion.redirectCacheKey('p1'), null);
  });
  assert.deepEqual(ops, ['cgen:p1', 'cgen:t:t1']);
  assert.equal(cacheVersion.sitemapCacheKey('p1'), 'sitemap:p1', 'fixed names outside a failed request are unchanged');
});

test('each request has its own scope', async () => {
  const redis = memoryRedis(new Map([['cgen:a', '1'], ['cgen:b', '2']]));
  redisLib.getRedis = () => redis;
  const seen = await Promise.all(['a', 'b', 'a', 'b'].map((id) => runInCacheScope(async () => {
    await prepareSiteCache(id, null, false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return siteCacheKey(`menu:${id}:main`);
  })));
  assert.deepEqual(seen, ['menu:a:main:cv1', 'menu:b:main:cv2', 'menu:a:main:cv1', 'menu:b:main:cv2']);
});

test('the Redis client gives up on a command after 2 s and retries at most twice', async () => {
  // A port with nothing listening: the real client must answer null within the timeout, not hang.
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
  });
  process.env.REDIS_HOST = '127.0.0.1';
  process.env.REDIS_PORT = String(port);
  const errorLog = console.error;
  console.error = () => {};
  redisLib.getRedis = original;
  const client = original();
  try {
    assert.equal(client.options.commandTimeout, 2000);
    assert.equal(client.options.maxRetriesPerRequest, 2);
    assert.equal(redisLib.REDIS_COMMAND_TIMEOUT_MS, 2000);
    const started = Date.now();
    assert.equal(await readCacheVersions('p1', 't1'), null);
    assert.equal((await flushSiteCache('p1', 't1')).outcome, 'unavailable');
    assert.ok(Date.now() - started < 5000, `both gave up within the timeout (${Date.now() - started} ms)`);
  } finally {
    client.disconnect();
    console.error = errorLog;
  }
});
