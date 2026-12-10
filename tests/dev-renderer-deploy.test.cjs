const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const config = import('../ops/dev-renderer/config.mjs');
const deploy = import('../ops/dev-renderer/deploy.mjs');
const SHA = 'a'.repeat(40);
async function fixture() {
  const { DEV } = await config;
  return { DB_HOST: DEV.dbHost, DB_PORT: '5432', DB_NAME: DEV.dbName, DB_USER: 'synthetic-dev',
    DB_PASSWORD: 'spaces $ and "quotes" and \'single\' `ticks`\\\n', SITE_MEMBERS_RENDERER_SECRET: 'synthetic-test-secret',
    API_BASE_URL: DEV.appOrigin, APP_URL: DEV.appOrigin, OPENAI_API_KEY: 'must-not-copy' };
}

test('runtime env uses only dev targets, a tiny pool and loopback, without unrelated app secrets', async () => {
  const { DEV, runtimeEnvironment } = await config; const source = await fixture();
  const env = runtimeEnvironment(source);
  assert.equal(env.RENDERER_BIND_HOST, '127.0.0.1'); assert.equal(env.DB_POOL_MAX, '2');
  assert.equal(env.RENDERER_CANONICAL_DOMAIN_MODE, 'primary-configured');
  assert.equal(env.API_BASE_URL, DEV.appOrigin); assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(JSON.parse(JSON.stringify(env)).DB_PASSWORD, source.DB_PASSWORD);
  assert.equal(env.SITE_MEMBERS_RENDERER_SECRET, source.SITE_MEMBERS_RENDERER_SECRET);
});
test('production and mixed-target envs are refused before any write', async () => {
  const { runtimeEnvironment } = await config; const source = await fixture();
  for (const change of [{ DB_HOST: 'production.example' }, { DB_NAME: 'production' }, { DB_PORT: '5433' },
    { APP_URL: 'https://app.getalloro.com' }, { API_BASE_URL: 'https://dev.getalloro.com.evil.test' },
    { SITE_MEMBERS_RENDERER_SECRET: '' }, { DB_PASSWORD: '' }]) {
    assert.throws(() => runtimeEnvironment({ ...source, ...change }), /Refused/);
  }
});
test('IP edits are idempotent and restore keeps concurrent unrelated env changes', async () => {
  const { DEV, envAssignment, restoreAssignment } = await config;
  const before = '# preserved\nSITE_RENDERER_IP="54.159.199.33"\nOTHER=old\n';
  const patch = envAssignment(before, DEV.publicIp);
  assert.equal(envAssignment(patch.text, DEV.publicIp).text, patch.text);
  const concurrent = patch.text.replace('OTHER=old', 'OTHER=new\nADDED=kept');
  assert.equal(restoreAssignment(concurrent, patch.before), before.replace('OTHER=old', 'OTHER=new\nADDED=kept'));
  assert.throws(() => restoreAssignment('SITE_RENDERER_IP=another-owner\n', patch.before), /another operator/);
  assert.throws(() => envAssignment('SITE_RENDERER_IP=a\nSITE_RENDERER_IP=b\n'), /duplicate/);
});
test('only exact commits and owned renderer processes can be operated on', async () => {
  const { DEV, releaseDirectory, assertOwnedProcess, processConfiguration } = await config;
  assert.throws(() => releaseDirectory('../../escape'), /exact/);
  assert.throws(() => processConfiguration('/var/www/production', '/usr/bin/node'), /unowned/);
  const cwd = releaseDirectory(SHA);
  assert.doesNotThrow(() => assertOwnedProcess({ name: DEV.process, pm2_env: { pm_cwd: cwd, pm_exec_path: `${cwd}/dev-runtime.cjs` } }));
  assert.throws(() => assertOwnedProcess({ name: DEV.process, pm2_env: { pm_cwd: '/var/www/signals/current', pm_exec_path: '/var/www/signals/current/dist/index.js' } }), /not owned/);
});
test('Apache keeps the host/certificate/ACME route and overwrites forwarded-IP input', async () => {
  const { DEV, apacheConfiguration } = await config; const text = apacheConfiguration();
  assert.match(text, /ProxyPassInherit Off/); assert.match(text, /ProxyPreserveHost On/);
  assert.match(text, /RequestHeader unset X-Forwarded-For/); assert.match(text, /RequestHeader set X-Forwarded-Proto "https"/);
  assert.match(text, /acme-challenge/); assert.ok(text.includes(`/etc/letsencrypt/live/${DEV.host}/privkey.pem`));
  assert.match(text, /127\.0\.0\.1:7777/); assert.doesNotMatch(text, /sites\.getalloro\.com|app\.getalloro\.com/);
});
test('the runtime bootstrap drops inherited provider env before loading the app', async () => {
  const { runtimeBootstrap, DEV } = await config; const text = runtimeBootstrap();
  assert.ok(text.includes(DEV.runtimeEnv)); assert.match(text, /delete process.env\[key\]/);
  assert.ok(text.indexOf('Object.assign') < text.indexOf("require('./dist/index.js')"));
});
test('listener check rejects an unowned/wildcard listener and accepts its exact owned loopback PID', async () => {
  const { requireOwnedOrFreePort } = await deploy;
  const own = { pid: 123, pm2_env: { status: 'online' } };
  await assert.rejects(requireOwnedOrFreePort(own, null, () => '0.0.0.0:7777 users:(("node",pid=123,fd=1))'), /Refused/);
  await assert.rejects(requireOwnedOrFreePort(own, null, () => '127.0.0.1:7777 users:(("node",pid=124,fd=1))'), /Refused/);
  await requireOwnedOrFreePort(own, null, () => '127.0.0.1:7777 users:(("node",pid=123,fd=1))');
  let called = 0; await requireOwnedOrFreePort(null, async () => { called += 1; }); assert.equal(called, 1);
});
test('restoration refuses an unrelated Apache edit', async () => {
  const { ensureManagedVhost } = await deploy;
  assert.doesNotThrow(() => ensureManagedVhost('before', 'before', 'after'));
  assert.doesNotThrow(() => ensureManagedVhost('after', 'before', 'after'));
  assert.throws(() => ensureManagedVhost('changed-by-another-owner', 'before', 'after'), /outside/);
});
test('exclusive operation lock blocks another deploy and is removed after errors', async () => {
  const { withOperationLock } = await deploy;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-renderer-lock-')); const lock = path.join(dir, 'lock');
  try {
    await withOperationLock(async () => { await assert.rejects(withOperationLock(async () => {}, lock), /EEXIST/); }, lock);
    assert.equal(fs.existsSync(lock), false);
    await assert.rejects(withOperationLock(async () => { throw new Error('synthetic failure'); }, lock), /synthetic/);
    assert.equal(fs.existsSync(lock), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


test('a failed Apache check restores only the IP and preserves concurrent unrelated env changes', async () => {
  const { DEV } = await config; const { applyManagedConfiguration } = await deploy;
  const before = 'SITE_RENDERER_IP=old-dev-ip\nUNRELATED=before\n';
  const state = { originalIpLine: 'SITE_RENDERER_IP=old-dev-ip', backupDirectory: '/synthetic/backup' };
  const files = new Map([[DEV.appEnv, before], [DEV.vhost, 'original vhost'], ['/synthetic/backup/vhost.before', 'original vhost']]);
  const io = { read: file => files.get(file), write: (text, file) => files.set(file, text), check: async () => {
    files.set(DEV.appEnv, files.get(DEV.appEnv).replace('UNRELATED=before', 'UNRELATED=after\nADDED=retained'));
    throw new Error('synthetic Apache failure');
  } };
  await assert.rejects(applyManagedConfiguration(state, io), /synthetic Apache failure/);
  assert.equal(files.get(DEV.appEnv), 'SITE_RENDERER_IP=old-dev-ip\nUNRELATED=after\nADDED=retained\n');
  assert.equal(files.get(DEV.vhost), 'original vhost');
});

test('repeated managed configuration application is idempotent', async () => {
  const { DEV, apacheConfiguration } = await config; const { applyManagedConfiguration } = await deploy;
  const state = { originalIpLine: null, backupDirectory: '/synthetic/backup' };
  const files = new Map([[DEV.appEnv, 'UNRELATED=retained\n'], [DEV.vhost, 'original vhost'], ['/synthetic/backup/vhost.before', 'original vhost']]);
  let checked = 0;
  const io = { read: file => files.get(file), write: (text, file) => files.set(file, text), check: async () => { checked += 1; } };
  const first = await applyManagedConfiguration(state, io); const snapshot = Array.from(files);
  assert.equal(await applyManagedConfiguration(state, io), first);
  assert.deepEqual(Array.from(files), snapshot); assert.equal(checked, 2);
  assert.equal(files.get(DEV.vhost), apacheConfiguration());
});

test('startup waits for its own listener instead of failing on the first process-online poll', async () => {
  const { waitForOwnedListener } = await deploy;
  let polls = 0; let pauses = 0;
  await waitForOwnedListener(() => ({ pid: 123, pm2_env: { status: 'online' } }), async () => {
    polls += 1; if (polls < 2) throw new Error('not listening yet');
  }, async () => { pauses += 1; });
  assert.equal(polls, 2); assert.equal(pauses, 1);
});


test('baseline comparison allows only the same file, title and assertion diagnostic', async () => {
  const { compareTestFailures, testFailures } = await deploy;
  const tap = (root, message = 'same expected and actual') => `not ok 1 - inherited assertion\n  ---\n  duration_ms: 1.1\n  location: '${root}/tests/old.test.cjs:10:1'\n  failureType: 'testCodeFailure'\n  error: |-\n    ${message}\n  code: ERR_ASSERTION\n  stack: |-\n    at ${root}/tests/old.test.cjs:12:1\n  ...\n# fail 1\n`;
  assert.deepEqual(compareTestFailures(tap('/current'), tap('/parent'), '/current', '/parent'), [{ file: 'tests/old.test.cjs', title: 'inherited assertion' }]);
  assert.throws(() => compareTestFailures(tap('/current', 'new regression'), tap('/parent'), '/current', '/parent'), /differs/);
  assert.throws(() => compareTestFailures(tap('/current').replace('old.test.cjs', 'new.test.cjs'), tap('/parent'), '/current', '/parent'), /differs/);
  assert.throws(() => testFailures(tap('/current').replace('# fail 1', '# fail 2'), '/current'), /incomplete/);
});


test('late service failures retain the original rollback baseline and never claim started', async () => {
  const { startManagedRuntime } = await deploy;
  for (const [failed, step] of [['app', 'app-reload'], ['apache', 'apache-reload'], ['health', 'https-health'], ['activate', 'activation']]) {
    const saved = []; const calls = [];
    const state = { originalIpLine: 'SITE_RENDERER_IP=before', backupDirectory: '/private/baseline', phase: 'installed' };
    const io = { save: value => saved.push(value) };
    for (const name of ['runtime', 'renderer', 'configure', 'app', 'apache', 'health', 'activate']) {
      io[name] = async () => { calls.push(name); if (name === failed) throw new Error('synthetic late failure'); return 'vhost-hash'; };
    }
    await assert.rejects(startManagedRuntime(SHA, '/owned/release', {}, state, io), new RegExp(`failed at ${step}; restore --commit ${SHA}`));
    assert.equal(saved[0].phase, 'starting'); assert.equal(saved.at(-1).phase, 'start-failed');
    assert.equal(saved.at(-1).step, step); assert.equal(saved.at(-1).backupDirectory, state.backupDirectory);
    assert.equal(saved.at(-1).originalIpLine, state.originalIpLine); assert.equal(saved.some(value => value.phase === 'started'), false);
    assert.equal(calls.at(-1), failed);
  }
});

test('start records success only after configuration, reloads, HTTPS and activation succeed', async () => {
  const { startManagedRuntime } = await deploy; const calls = []; const saved = [];
  const io = { save: value => saved.push(value) };
  for (const name of ['runtime', 'renderer', 'configure', 'app', 'apache', 'health', 'activate']) {
    io[name] = async () => { calls.push(name); return 'vhost-hash'; };
  }
  assert.equal((await startManagedRuntime(SHA, '/owned/release', {}, { phase: 'installed' }, io)).phase, 'started');
  assert.deepEqual(calls, ['runtime', 'renderer', 'configure', 'app', 'apache', 'health', 'activate']);
  assert.equal(saved.at(-1).phase, 'started'); assert.equal(saved.at(-1).managedVhostHash, 'vhost-hash');
});


test('infra health permits only an anonymous session or explicit empty unbound-site response', async () => {
  const { verifyMemberRouteHealth } = await deploy;
  const anonymous = { success: true, data: { signedIn: false, firstName: null }, error: null };
  const unbound = { success: false, data: null, error: { code: 'SITE_MEMBERS_NOT_FOUND', message: 'Member sign-in is not available on this website.' } };
  assert.doesNotThrow(() => verifyMemberRouteHealth(200, anonymous));
  assert.doesNotThrow(() => verifyMemberRouteHealth(404, unbound));
  for (const [status, body] of [[500, unbound], [404, anonymous], [404, null], [404, { ...unbound, data: { memberId: 'private' } }],
    [404, { ...unbound, error: { code: 'NOT_FOUND', message: 'Not found.' } }],
    [200, { ...anonymous, data: { signedIn: false, firstName: null, email: 'private' } }]]) {
    assert.throws(() => verifyMemberRouteHealth(status, body), /health failed/);
  }
});


test('test discovery passes explicit test files across Node versions and excludes support files', async () => {
  const { rendererTestFiles } = await deploy;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renderer-test-list-'));
  try {
    fs.mkdirSync(path.join(root, 'tests/nested'), { recursive: true });
    assert.throws(() => rendererTestFiles(root), /no renderer test files/);
    for (const file of ['z.test.cjs', 'support.cjs', 'nested/a.test.cjs', 'nested/data.json']) fs.writeFileSync(path.join(root, 'tests', file), '');
    assert.deepEqual(rendererTestFiles(root), ['tests/nested/a.test.cjs', 'tests/z.test.cjs']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('post-reload health retries the complete check and refuses persistent failure', async () => {
  const { waitForHttpsHealth } = await deploy; let calls = 0; let pauses = 0;
  await waitForHttpsHealth(async signal => {
    assert.ok(signal instanceof AbortSignal); calls += 1; if (calls < 3) throw new Error('connection reset during reload');
  }, async () => { pauses += 1; });
  assert.equal(calls, 3); assert.equal(pauses, 2);
  calls = 0; pauses = 0;
  await assert.rejects(waitForHttpsHealth(async () => { calls += 1; throw new Error('persistent unhealthy TLS/API/proxy'); }, async () => { pauses += 1; }), /persistent unhealthy/);
  assert.equal(calls, 10); assert.equal(pauses, 9);
});


test('release upgrade replaces only the owned old renderer and verifies the new executable after readiness', async () => {
  const { DEV, releaseDirectory } = await config; const { startOwnedRelease } = await deploy;
  const old = releaseDirectory('b'.repeat(40)); const next = releaseDirectory(SHA); const calls = [];
  const item = cwd => ({ name: DEV.process, pm2_env: { pm_cwd: cwd, pm_exec_path: `${cwd}/dev-runtime.cjs` } });
  let active = item(old); let ready = false;
  await startOwnedRelease(next, () => active, (command, args) => {
    calls.push([command, ...args]); if (args[0] === 'delete') active = null; else active = item(next);
  }, async () => { ready = true; });
  assert.equal(ready, true); assert.deepEqual(calls.map(call => call.slice(0, 3)), [['pm2', 'delete', DEV.process], ['pm2', 'startOrRestart', `${next}/dev-process.json`]]);
  assert.equal(active.pm2_env.pm_exec_path, `${next}/dev-runtime.cjs`);
});

test('same-release repetition restarts without deleting or duplicating the owned process', async () => {
  const { DEV, releaseDirectory } = await config; const { startOwnedRelease } = await deploy;
  const release = releaseDirectory(SHA); const active = { name: DEV.process, pm2_env: { pm_cwd: release, pm_exec_path: `${release}/dev-runtime.cjs` } }; const commands = [];
  for (let attempt = 0; attempt < 2; attempt += 1) await startOwnedRelease(release, () => active, (_command, args) => commands.push(args[0]), async () => {});
  assert.deepEqual(commands, ['startOrRestart', 'startOrRestart']);
});

test('an unowned process is refused before any release command', async () => {
  const { releaseDirectory } = await config; const { startOwnedRelease } = await deploy; const commands = [];
  await assert.rejects(startOwnedRelease(releaseDirectory(SHA), () => ({ name: 'other-app', pm2_env: { pm_cwd: '/unowned', pm_exec_path: '/unowned/index.js' } }), (...args) => commands.push(args), async () => {}), /not owned/);
  assert.deepEqual(commands, []);
});

test('retained old PM2 cwd/script refuses success after readiness', async () => {
  const { DEV, releaseDirectory } = await config; const { startOwnedRelease } = await deploy;
  const old = releaseDirectory('b'.repeat(40)); const active = { name: DEV.process, pm2_env: { pm_cwd: old, pm_exec_path: `${old}/dev-runtime.cjs` } }; let ready = false;
  await assert.rejects(startOwnedRelease(releaseDirectory(SHA), () => active, () => {}, async () => { ready = true; }), /exact reviewed release/);
  assert.equal(ready, true);
});
