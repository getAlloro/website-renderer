const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../ops/deploy-renderer.sh');
const config = path.resolve(__dirname, '../ecosystem.config.js');

// Exercise the release script with local stand-ins only. No real PM2, network or database calls.
function fixture(t, failure, legacy = false) {
  const root = fs.mkdtempSync(path.resolve(__dirname, '../dist/release-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previous = legacy ? root : path.join(root, '.releases/previous');
  const staged = path.join(root, '.releases/new');
  for (const directory of [previous, staged]) {
    fs.mkdirSync(path.join(directory, 'dist'), { recursive: true });
    fs.copyFileSync(config, path.join(directory, 'ecosystem.config.js'));
    fs.writeFileSync(path.join(directory, 'dist/index.js'), 'test');
  }
  fs.writeFileSync(path.join(previous, '.env'), 'before');
  if (failure !== 'env') fs.writeFileSync(path.join(staged, 'renderer.env'), 'test');
  const hash = fs.readFileSync(script, 'utf8').match(/^expected='(.+)'$/m)[1];
  fs.writeFileSync(path.join(root, 'node'), `#!/bin/bash
case "$1" in
  --version) echo v22.23.1 ;;
  -r) cat >/dev/null; [[ "$FAILURE" != db ]] ;;
  -e) exec "$LOCAL_NODE" "$@" ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 });
  const run = spawnSync('bash', ['-c', `
    uname() { echo aarch64; }
    openssl() { [[ "$1" == dgst ]] || echo "$HASH"; }
    tar() { mkdir runtime/bin && cp "$ROOT/node" runtime/bin/node; }
    npm() { [[ "$FAILURE" != install ]]; }
    curl() { echo 204; }
    sleep() { :; }
    readlink() { echo "$PWD/runtime/bin/node"; }
    pm2() {
      case "$1" in
        jlist) echo "$PROCESSES" ;;
        pid) echo 42 ;;
        *) echo "$PWD $*" >> "$ROOT/actions"; [[ "$1" != start || "$FAILURE" != start || "$PWD" == "$PREVIOUS" ]] ;;
      esac
    }
    source "$SCRIPT"
  `], { cwd: staged, encoding: 'utf8', env: {
    PATH: '/usr/bin:/bin', SCRIPT: script, ROOT: root, PREVIOUS: previous, LOCAL_NODE: process.execPath,
    FAILURE: failure, HASH: failure === 'archive' ? 'invalid' : hash,
    PROCESSES: JSON.stringify([{ name: 'website-builder', pm2_env: {
      status: 'online', pm_cwd: previous, pm_exec_path: previous + '/dist/index.js',
    } }]),
  } });
  const log = path.join(root, 'actions');
  assert.equal(fs.readFileSync(path.join(previous, '.env'), 'utf8'), 'before');
  return { run, previous, staged, actions: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
}

test('existing in-place renderer transitions to its own Node interpreter and keeps the service name', t => {
  const { run, staged, actions } = fixture(t, '', true);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(actions, [staged + ' delete website-builder', staged + ' start ecosystem.config.js --only website-builder', staged + ' save']);
  const app = require(path.join(staged, 'ecosystem.config.js')).apps[0];
  assert.equal(app.exec_mode, 'fork');
  assert.equal(app.interpreter, staged + '/runtime/bin/node');
  assert.equal(app.name, 'website-builder');
  assert.equal(require(config).apps[0].interpreter, undefined);
});
for (const failure of ['env', 'archive', 'install', 'db']) {
  test('failed ' + failure + ' preflight leaves live PM2 untouched', t => {
    const { run, actions } = fixture(t, failure);
    assert.notEqual(run.status, 0);
    assert.deepEqual(actions, []);
  });
}
test('startup failure restores the actual previous PM2 release', t => {
  const { run, previous, actions } = fixture(t, 'start');
  assert.notEqual(run.status, 0);
  assert.deepEqual(actions.slice(-2), [previous + ' start ecosystem.config.js --only website-builder', previous + ' save']);
});

test('only the staged SSH step writes private settings and it refuses an empty or reused file', t => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '../.github/workflows/deploy.yml'), 'utf8');
  const [upload, remote] = workflow.split('uses: appleboy/ssh-action@');
  assert.doesNotMatch(upload, /ENV_FILE|renderer\.env/);
  assert.match(remote, /envs: RENDERER_ENV/);
  const script = remote.split('script: |')[1]
    .replace('${{ github.run_id }}', '427')
    .replace('${{ github.run_attempt }}', '2');
  const home = fs.mkdtempSync(path.resolve(__dirname, '../dist/config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'website-renderer', '.releases', '427-2');
  fs.mkdirSync(cwd, { recursive: true });
  const file = path.join(cwd, 'renderer.env');
  fs.writeFileSync(path.join(cwd, 'deploy-renderer.sh'), 'test -z "${RENDERER_ENV+x}"');
  const run = value => spawnSync('bash', ['-c', script], {
    cwd: home, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, RENDERER_ENV: value },
  });
  assert.notEqual(run('').status, 0);
  assert.equal(fs.existsSync(file), false);
  const value = "TEST='first line'\nSECOND=with $literal and spaces";
  const result = run(value);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout + result.stderr, '');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.notEqual(run('replace').status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), value + '\n');
});
