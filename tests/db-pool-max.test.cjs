const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');

// The renderer's production pool size (getAlloro/alloro features renderer-pool-cap): DB_POOL_MAX is read
// digits-only, 1-50, and anything else falls back to the smaller, safe size 30. buildConfig() only builds
// the knex config; nothing here opens a database connection.

const { buildConfig, poolMaxFromEnv, DEFAULT_POOL_MAX, POOL_MAX_LIMIT } = require('../dist/lib/db');

const savedEnv = { NODE_ENV: process.env.NODE_ENV, DB_POOL_MAX: process.env.DB_POOL_MAX };

function setEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  setEnv('NODE_ENV', savedEnv.NODE_ENV);
  setEnv('DB_POOL_MAX', savedEnv.DB_POOL_MAX);
});

test('default is 30 and the ceiling is 50', () => {
  assert.equal(DEFAULT_POOL_MAX, 30);
  assert.equal(POOL_MAX_LIMIT, 50);
});

for (const [raw, expected] of [
  ['30', 30],
  [' 25 ', 25],
  ['1', 1],
  ['50', 50],
]) {
  test(`poolMaxFromEnv(${JSON.stringify(raw)}) is ${expected}`, () => {
    assert.equal(poolMaxFromEnv(raw), expected);
  });
}

for (const raw of [undefined, '', '0', '51', '-5', '30abc', '1e2', '3.5', ' ']) {
  test(`poolMaxFromEnv(${JSON.stringify(raw)}) falls back to 30`, () => {
    assert.equal(poolMaxFromEnv(raw), 30);
  });
}

for (const [raw, expected] of [
  [undefined, 30],
  ['30', 30],
  ['20', 20],
  ['500', 30],
]) {
  test(`production pool.max is ${expected} with DB_POOL_MAX ${JSON.stringify(raw)}`, () => {
    setEnv('NODE_ENV', 'production');
    setEnv('DB_POOL_MAX', raw);
    assert.equal(buildConfig().pool.max, expected);
  });
}

test('the other production pool settings are unchanged', () => {
  setEnv('NODE_ENV', 'production');
  setEnv('DB_POOL_MAX', undefined);
  const { pool } = buildConfig();
  assert.equal(pool.min, 0);
  assert.equal(pool.acquireTimeoutMillis, 90000);
  assert.equal(pool.createTimeoutMillis, 30000);
  assert.equal(pool.destroyTimeoutMillis, 5000);
  assert.equal(pool.idleTimeoutMillis, 30000);
  assert.equal(pool.reapIntervalMillis, 1000);
  assert.equal(pool.createRetryIntervalMillis, 200);
  assert.equal(pool.propagateCreateError, false);
  assert.equal(typeof pool.afterCreate, 'function');
});

test('development keeps pool.max 10 and ignores DB_POOL_MAX', () => {
  setEnv('NODE_ENV', undefined);
  setEnv('DB_POOL_MAX', '20');
  assert.equal(buildConfig().pool.max, 10);
});
