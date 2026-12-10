const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolveListenHost } = require('../dist/lib/listenHost');

test('existing production listener is unchanged when no host is configured', () => {
  assert.equal(resolveListenHost(undefined, false), '0.0.0.0');
  assert.equal(resolveListenHost('0.0.0.0', false), '0.0.0.0');
});
test('a deployed dev renderer may bind only to loopback', () => {
  assert.equal(resolveListenHost('127.0.0.1', false), '127.0.0.1');
});
test('contained mode cannot be opened by a deployment override', () => {
  assert.equal(resolveListenHost(undefined, true), '127.0.0.1');
  assert.equal(resolveListenHost('0.0.0.0', true), '127.0.0.1');
});
for (const raw of ['', 'localhost', '::', 'https://example.com', '127.0.0.1\n', '3.210.41.226']) {
  test(`rejects an invalid host ${JSON.stringify(raw)}`, () => {
    assert.throws(() => resolveListenHost(raw, false), /RENDERER_BIND_HOST/);
  });
}
