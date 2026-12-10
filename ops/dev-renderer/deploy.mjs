#!/usr/bin/env node
/** Run on the named dev host, as ubuntu, from a reviewed renderer release. Never a production deploy. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import dns from 'node:dns/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  DEV, apacheConfiguration, assertOwnedProcess, envAssignment, processConfiguration,
  releaseDirectory, restoreAssignment, runtimeBootstrap, runtimeEnvironment, validateDevEnv,
} from './config.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const STATE = `${DEV.root}/state.json`;
const CURRENT = `${DEV.root}/current`;
const LOCK = `${DEV.root}/operation.lock`;
const CERT = `/etc/letsencrypt/live/${DEV.host}/fullchain.pem`;

function digest(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function refuse(condition, message) { if (!condition) throw new Error(message); }
function read(file) { return fs.readFileSync(file, 'utf8'); }
function optional(file) { try { return read(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
function json(file, value) { fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); fs.chmodSync(file, 0o600); }

/** Never pass credentials as command arguments or print a child's environment/output. */
function run(command, args, cwd = ROOT) {
  try { return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }); }
  catch (error) {
    const logfile = `${DEV.root}/command-failure.log`;
    if (fs.existsSync(DEV.root)) fs.writeFileSync(logfile, `${error.stdout || ''}${error.stderr || ''}`, { mode: 0o600 });
    throw new Error(`Command failed: ${path.basename(command)}. Protected details: ${logfile}`);
  }
}

function installText(text, target, mode, owner) {
  const temporary = `${DEV.root}/.install-${crypto.randomBytes(8).toString('hex')}`;
  fs.writeFileSync(temporary, text, { mode: 0o600 });
  try { run('sudo', ['-n', 'install', '-m', mode, '-o', owner, '-g', owner, temporary, target]); }
  finally { fs.unlinkSync(temporary); }
}

function environment() {
  refuse(os.userInfo().username === 'ubuntu', 'Refused: run as the dev ubuntu account, not root.');
  refuse(fs.realpathSync(`${DEV.appRoot}/.env`) === DEV.appEnv, 'Refused: app does not use the named dev env.');
  const env = dotenv.parse(read(DEV.appEnv));
  validateDevEnv(env);
  return env;
}

function processes() { return JSON.parse(run('pm2', ['jlist'])); }
function ownedProcess() {
  const matching = processes().filter(item => item.name === DEV.process);
  refuse(matching.length <= 1, 'Refused: duplicate named renderer processes.');
  const own = matching[0]; assertOwnedProcess(own); return own;
}

/** A new listener is probed directly. An existing one must belong to this adapter's exact PID. */
export async function requireOwnedOrFreePort(own, probe = null, inspect = null) {
  if (own?.pm2_env?.status === 'online') {
    const listeners = inspect ? inspect() : run('ss', ['-ltnp', `sport = :${DEV.port}`]);
    refuse(listeners.includes(`${DEV.bindHost}:${DEV.port}`) && listeners.includes(`pid=${own.pid},`)
      && !listeners.includes(`0.0.0.0:${DEV.port}`) && !listeners.includes(`*:${DEV.port}`), 'Refused: unexpected renderer listener or owner.');
    return;
  }
  if (probe) return probe();
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('Refused: dev renderer port is occupied.')));
    server.listen(DEV.port, DEV.bindHost, () => server.close(error => error ? reject(error) : resolve()));
  });
}

export async function waitForOwnedListener(getProcess = ownedProcess, check = requireOwnedOrFreePort,
  pause = () => new Promise(resolve => setTimeout(resolve, 500))) {
  let failure = new Error('Dev renderer did not become ready.');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const own = getProcess();
    try {
      refuse(own?.pm2_env?.status === 'online', 'Dev renderer is not online yet.');
      await check(own); return;
    } catch (error) { failure = error; }
    await pause();
  }
  throw failure;
}

async function health(signal = AbortSignal.timeout(10000)) {
  const response = await fetch(`${DEV.appOrigin}/api/health/db`, { signal, redirect: 'error' });
  refuse(response.ok && (await response.json()).status === 'healthy', 'Refused: dev app health failed.');
  const addresses = await dns.resolve4(DEV.host);
  refuse(addresses.length > 0 && addresses.every(address => address === DEV.publicIp), 'Refused: fixture DNS does not point to the named dev host.');
  run('sudo', ['-n', 'openssl', 'x509', '-in', CERT, '-noout', '-checkend', '0']);
  run('sudo', ['-n', 'openssl', 'x509', '-in', CERT, '-noout', '-checkhost', DEV.host]);
}

async function verifyDatabase(env) {
  const { Client } = createRequire(`${DEV.appRoot}/package.json`)('pg');
  const client = new Client({ host: env.DB_HOST, port: 5432, database: env.DB_NAME,
    user: env.DB_USER, password: env.DB_PASSWORD, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000, statement_timeout: 10000 });
  try {
    await client.connect(); await client.query('BEGIN READ ONLY');
    const mode = await client.query('SHOW transaction_read_only');
    const database = await client.query('SELECT current_database() AS name');
    refuse(mode.rows[0].transaction_read_only === 'on' && database.rows[0].name === DEV.dbName, 'Refused: dev database verification failed.');
    await client.query('ROLLBACK');
  } catch { throw new Error('Refused: dev database read-only verification failed.'); }
  finally { await client.end(); }
}

function checkRelease(commit) {
  const release = releaseDirectory(commit);
  refuse(fs.realpathSync(ROOT) === release, 'Refused: run the adapter from its exact owned release directory.');
  refuse(!fs.existsSync(`${release}/.env`), 'Refused: release must not carry a separate dotenv file.');
  refuse(run('git', ['rev-parse', 'HEAD']).trim() === commit, 'Refused: checkout differs from the reviewed commit.');
  refuse(run('git', ['status', '--porcelain', '--untracked-files=no']).trim() === '', 'Refused: tracked release files were modified.');
  return release;
}

function stateFor(commit) {
  const state = JSON.parse(read(STATE));
  refuse(state.version === 1 && state.commit === commit && state.release === releaseDirectory(commit), 'Refused: state is not this reviewed release.');
  refuse(state.backupDirectory.startsWith(`${DEV.root}/backups/`), 'Refused: unowned backup directory.');
  return state;
}

function currentTarget() {
  try {
    refuse(fs.lstatSync(CURRENT).isSymbolicLink(), 'Refused: current is not an owned symlink.');
    const target = fs.readlinkSync(CURRENT);
    refuse(target.startsWith(`${DEV.root}/releases/`), 'Refused: unowned current link.');
    return target;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function activateLink(release) {
  const temporary = `${CURRENT}.${crypto.randomBytes(8).toString('hex')}`;
  fs.symlinkSync(release, temporary); fs.renameSync(temporary, CURRENT);
}

function baseline(commit, release) {
  const existing = optional(STATE);
  if (existing) {
    const state = JSON.parse(existing);
    refuse(state.version === 1 && state.backupDirectory.startsWith(`${DEV.root}/backups/`), 'Refused: unowned baseline.');
    return { ...state, commit, release };
  }
  refuse(!ownedProcess() && !fs.existsSync(DEV.runtimeEnv), 'Refused: existing dev runtime has no adapter ownership record.');
  const backupDirectory = `${DEV.root}/backups/${Date.now()}-${commit.slice(0, 12)}`;
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  for (const [name, file] of [['dev.env.before', DEV.appEnv], ['vhost.before', DEV.vhost]]) {
    fs.writeFileSync(`${backupDirectory}/${name}`, read(file), { mode: 0o600 });
  }
  return { version: 1, commit, release, backupDirectory, originalLink: currentTarget(),
    originalIpLine: envAssignment(read(DEV.appEnv)).before, phase: 'prepared' };
}

async function inspect() {
  const env = environment(); const own = ownedProcess();
  await requireOwnedOrFreePort(own); await health(); await verifyDatabase(env);
  return { host: DEV.host, api: DEV.appOrigin, database: 'verified-dev-read-only', bindHost: DEV.bindHost,
    port: DEV.port, process: DEV.process, pid: own?.pid || null, status: own?.pm2_env?.status || 'not-installed',
    runningRelease: own?.pm2_env?.pm_cwd || null, current: currentTarget() };
}

/** No waiver list: every failing file/title/assertion must reproduce on the exact direct parent. */
export function testFailures(tap, root) {
  const failures = [];
  for (const match of tap.matchAll(/^not ok \d+ - (.+)\n([\s\S]*?)(?=^  \.\.\.)/gm)) {
    const file = match[2].match(/location: ['"](?:[^'"\n]*\/)?(tests\/[a-zA-Z0-9_.-]+\.test\.cjs):\d+:\d+['"]/);
    const errorStart = match[2].indexOf('  error:'); const stackStart = match[2].indexOf('  stack:');
    refuse(file && errorStart >= 0, 'Refused: failure lacks a comparable test file/assertion.');
    const diagnostic = match[2].slice(errorStart, stackStart < 0 ? undefined : stackStart).replaceAll(root, '<root>').trim();
    failures.push({ file: file[1], title: match[1], diagnostic });
  }
  const total = tap.match(/^# fail (\d+)$/m);
  refuse(total && Number(total[1]) === failures.length, 'Refused: test results are incomplete or have unmatched failures.');
  return failures.sort((a, b) => `${a.file}:${a.title}`.localeCompare(`${b.file}:${b.title}`));
}

export function compareTestFailures(current, base, currentRoot, baseRoot) {
  const a = testFailures(current, currentRoot); const b = testFailures(base, baseRoot);
  refuse(a.length > 0 && JSON.stringify(a) === JSON.stringify(b), 'Refused: test failure differs from the exact parent baseline.');
  return a.map(({ file, title }) => ({ file, title }));
}

function testRun(cwd, files) {
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...files], {
    cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  refuse(!result.error && [0, 1].includes(result.status), 'Refused: test runner could not complete.');
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

/** Explicit files work across the supported Node 20/22 runners; a directory argument does not. */
export function rendererTestFiles(root) {
  const walk = directory => fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`;
    return entry.isDirectory() ? walk(file) : entry.isFile() && entry.name.endsWith('.test.cjs') ? [file] : [];
  });
  const files = walk('tests').sort();
  refuse(files.length > 0, 'Refused: no renderer test files were found.');
  return files;
}

function checkedTests(commit, release) {
  const current = testRun(release, rendererTestFiles(release));
  fs.writeFileSync(`${DEV.root}/tests-${commit}.tap`, current.output, { mode: 0o600 });
  if (current.status === 0) return { status: 'passed', inherited: [] };
  const failures = testFailures(current.output, release);
  const parent = run('git', ['rev-parse', `${commit}^`]).trim(); releaseDirectory(parent);
  const base = `${DEV.root}/baselines/${parent}`;
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  refuse(failures.every(failure => !run('git', ['diff', '--name-only', parent, commit, '--', failure.file]).trim()),
    'Refused: a failing test file was changed by this release.');
  const archive = execFileSync('git', ['archive', '--format=tar', parent], { cwd: release, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', base], { input: archive });
  if (!fs.existsSync(`${base}/node_modules`)) fs.symlinkSync(`${release}/node_modules`, `${base}/node_modules`);
  run('npm', ['run', 'build'], base);
  const previous = testRun(base, [...new Set(failures.map(failure => failure.file))]);
  fs.writeFileSync(`${DEV.root}/baseline-${parent}.tap`, previous.output, { mode: 0o600 });
  refuse(previous.status === 1, 'Refused: failing tests pass on the exact parent baseline.');
  const inherited = compareTestFailures(current.output, previous.output, release, base);
  const proof = { status: 'exact-parent-failures-only', commit, parent, inherited };
  json(`${DEV.root}/test-proof-${commit}.json`, proof);
  return proof;
}

async function install(commit) {
  const release = checkRelease(commit); const env = environment();
  await requireOwnedOrFreePort(ownedProcess()); await health(); await verifyDatabase(env);
  run('npm', ['ci', '--no-audit', '--no-fund']);
  run('npm', ['run', 'build']);
  const tests = checkedTests(commit, release);
  const state = baseline(commit, release);
  json(STATE, state); // Ownership/rollback exist before the first managed config is changed.
  installText(`${JSON.stringify(runtimeEnvironment(env), null, 2)}\n`, DEV.runtimeEnv, '600', 'ubuntu');
  fs.writeFileSync(`${release}/dev-runtime.cjs`, runtimeBootstrap(), { mode: 0o600 });
  json(`${release}/dev-process.json`, processConfiguration(release, process.execPath));
  json(STATE, { ...state, phase: 'installed', checks: ['npm ci', 'npm run build', 'node --test <all .test.cjs files>'], tests });
  return { commit, phase: 'installed', rollback: `node ${release}/ops/dev-renderer/deploy.mjs restore --commit ${commit}` };
}

export function ensureManagedVhost(current, original, desired) {
  refuse(current === original || current === desired, 'Refused: Apache vhost changed outside this adapter.');
}

/** Both the failure path and restore touch one env assignment, never an old whole-file snapshot. */
export async function applyManagedConfiguration(state, io = {
  read, write: installText, check: () => run('sudo', ['-n', 'apache2ctl', 'configtest']),
}) {
  const desired = apacheConfiguration(); const priorVhost = io.read(DEV.vhost);
  ensureManagedVhost(priorVhost, io.read(`${state.backupDirectory}/vhost.before`), desired);
  const beforeEnv = io.read(DEV.appEnv); const beforeLine = envAssignment(beforeEnv).before;
  refuse(beforeLine === state.originalIpLine || beforeLine === `SITE_RENDERER_IP=${DEV.publicIp}`,
    'Refused: renderer IP changed outside this adapter.');
  try {
    io.write(envAssignment(beforeEnv, DEV.publicIp).text, DEV.appEnv, '600', 'ubuntu');
    io.write(desired, DEV.vhost, '644', 'root');
    await io.check();
  } catch (error) {
    const nowVhost = io.read(DEV.vhost);
    ensureManagedVhost(nowVhost, priorVhost, desired);
    if (nowVhost === desired) io.write(priorVhost, DEV.vhost, '644', 'root');
    const nowEnv = io.read(DEV.appEnv); const nowLine = envAssignment(nowEnv).before;
    if (nowLine === `SITE_RENDERER_IP=${DEV.publicIp}`) io.write(restoreAssignment(nowEnv, beforeLine), DEV.appEnv, '600', 'ubuntu');
    else refuse(nowLine === beforeLine, 'Refused: another operator changed the renderer IP during rollback.');
    throw error;
  }
  return digest(desired);
}

async function start(commit) {
  const release = checkRelease(commit); const env = environment(); const state = stateFor(commit);
  refuse(state.phase === 'installed' || state.phase === 'started', 'Refused: install and checks must finish first.');
  await requireOwnedOrFreePort(ownedProcess()); await health(); await verifyDatabase(env);
  return startManagedRuntime(commit, release, env, state);
}

/** Infrastructure may be ready before the supported admin domain binding exists. */
export function verifyMemberRouteHealth(status, answer) {
  const signedOut = status === 200 && answer?.success === true && answer.error === null
    && JSON.stringify(answer.data) === JSON.stringify({ signedIn: false, firstName: null });
  const unbound = status === 404 && answer?.success === false && answer.data === null
    && answer.error?.code === 'SITE_MEMBERS_NOT_FOUND'
    && answer.error?.message === 'Member sign-in is not available on this website.';
  refuse(signedOut || unbound, 'Dev HTTPS member route health failed.');
}

/** Graceful reload can close a pooled connection; require a complete fresh check within 20 seconds. */
export async function waitForHttpsHealth(check, pause = () => new Promise(resolve => setTimeout(resolve, 500))) {
  const signal = AbortSignal.timeout(20000);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try { return await check(signal); }
    catch (error) { if (attempt === 9 || signal.aborted) throw error; }
    await pause();
  }
}

/** PM2 restart retains an old absolute script; replace only this owned process when upgrading. */
export async function startOwnedRelease(release, inspect = ownedProcess, execute = run, ready = waitForOwnedListener) {
  const exact = item => item?.pm2_env?.pm_cwd === release && item?.pm2_env?.pm_exec_path === `${release}/dev-runtime.cjs`;
  const previous = inspect(); assertOwnedProcess(previous);
  if (previous && !exact(previous)) execute('pm2', ['delete', DEV.process]);
  execute('pm2', ['startOrRestart', `${release}/dev-process.json`, '--only', DEV.process, '--update-env']);
  await ready();
  const active = inspect(); assertOwnedProcess(active);
  refuse(exact(active), 'Dev renderer did not select the exact reviewed release.');
}

/** Injectable service boundaries let regressions exercise every late failure without touching a server. */
export async function startManagedRuntime(commit, release, env, state, io = {
  save: value => json(STATE, value),
  runtime: () => installText(`${JSON.stringify(runtimeEnvironment(env), null, 2)}\n`, DEV.runtimeEnv, '600', 'ubuntu'),
  renderer: () => startOwnedRelease(release),
  configure: () => applyManagedConfiguration(state),
  app: () => run('pm2', ['reload', 'signals-backend', '--update-env']),
  apache: () => run('sudo', ['-n', 'systemctl', 'reload', 'apache2']),
  health: () => waitForHttpsHealth(async signal => {
    await health(signal);
    const response = await fetch(`https://${DEV.host}/_members/session`, { signal, redirect: 'error' });
    verifyMemberRouteHealth(response.status, await response.json());
  }),
  activate: () => { activateLink(release); run('pm2', ['save']); },
}) {
  let step = 'runtime-configuration';
  io.save({ ...state, phase: 'starting', step });
  try {
    await io.runtime();
    step = 'renderer-start'; await io.renderer();
    step = 'apache-configuration'; const managedVhostHash = await io.configure();
    step = 'app-reload'; await io.app();
    step = 'apache-reload'; await io.apache();
    step = 'https-health'; await io.health();
    step = 'activation'; await io.activate();
    io.save({ ...state, phase: 'started', managedVhostHash });
    return { commit, phase: 'started', url: `https://${DEV.host}`, requiresNativeDomainBinding: true };
  } catch (error) {
    io.save({ ...state, phase: 'start-failed', step });
    throw new Error(`Dev start failed at ${step}; restore --commit ${commit} remains available. ${error.message}`);
  }
}

async function restore(commit) {
  checkRelease(commit); environment(); const state = stateFor(commit);
  const own = ownedProcess();
  const currentVhost = read(DEV.vhost); const originalVhost = read(`${state.backupDirectory}/vhost.before`);
  ensureManagedVhost(currentVhost, originalVhost, apacheConfiguration());
  const currentEnv = read(DEV.appEnv); const line = envAssignment(currentEnv).before;
  refuse(line === state.originalIpLine || line === `SITE_RENDERER_IP=${DEV.publicIp}`, 'Refused: renderer IP changed outside this adapter.');
  // A saved full env is evidence only. Restore this one assignment and keep all other current values.
  const restoredEnv = line === state.originalIpLine ? currentEnv : restoreAssignment(currentEnv, state.originalIpLine);
  installText(originalVhost, DEV.vhost, '644', 'root');
  try { run('sudo', ['-n', 'apache2ctl', 'configtest']); }
  catch (error) { installText(currentVhost, DEV.vhost, '644', 'root'); throw error; }
  installText(restoredEnv, DEV.appEnv, '600', 'ubuntu');
  run('pm2', ['reload', 'signals-backend', '--update-env']);
  run('sudo', ['-n', 'systemctl', 'reload', 'apache2']);
  if (own) run('pm2', ['delete', DEV.process]);
  if (state.originalLink) activateLink(state.originalLink);
  else if (fs.existsSync(CURRENT)) fs.unlinkSync(CURRENT);
  if (fs.existsSync(DEV.runtimeEnv)) run('sudo', ['-n', 'rm', '--', DEV.runtimeEnv]);
  run('pm2', ['save']);
  json(STATE, { ...state, phase: 'restored' });
  return { phase: 'restored', host: DEV.host, appEnvOtherKeysPreserved: true };
}

export async function withOperationLock(work, lock = LOCK) {
  const fd = fs.openSync(lock, 'wx', 0o600);
  try { fs.writeFileSync(fd, `${process.pid}\n`); return await work(); }
  finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}

async function main() {
  const [action, flag, commit, ...extra] = process.argv.slice(2);
  refuse(['inspect', 'install', 'start', 'restore'].includes(action) && !extra.length, 'Use inspect, or install/start/restore --commit <exact SHA>.');
  if (action === 'inspect') { refuse(flag === undefined, 'Inspect takes no arguments.'); console.log(JSON.stringify(await inspect())); return; }
  refuse(flag === '--commit', 'An exact reviewed --commit is required.'); releaseDirectory(commit);
  const outcome = await withOperationLock(() => ({ install, start, restore })[action](commit));
  console.log(JSON.stringify(outcome));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
