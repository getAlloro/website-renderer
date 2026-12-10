/** The one named dev fixture. No caller-supplied host, database, process name or target path. */
export const DEV = Object.freeze({
  host: 'audit-dev.getalloro.com', appOrigin: 'https://dev.getalloro.com', publicIp: '3.210.41.226',
  dbHost: 'alloro-dev-pgsql.c2n64q8usxnp.us-east-1.rds.amazonaws.com', dbName: 'appdb',
  root: '/var/www/alloro-dev-renderer', appRoot: '/var/www/signals/current',
  appEnv: '/etc/alloro/dev.env', runtimeEnv: '/etc/alloro/dev-renderer.env',
  vhost: '/etc/apache2/sites-available/zz-audit-dev.getalloro.com-acme.conf',
  process: 'website-builder-dev', port: 7777, bindHost: '127.0.0.1',
});

const DB_KEYS = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
const SYSTEM_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'TZ', 'PM2_HOME'];

function refuse(condition, message) { if (!condition) throw new Error(message); }

export function validateDevEnv(env) {
  refuse(env.DB_HOST === DEV.dbHost && env.DB_NAME === DEV.dbName, 'Refused: database is not the named dev target.');
  refuse(String(env.DB_PORT || '5432') === '5432', 'Refused: unexpected dev database port.');
  for (const key of ['API_BASE_URL', 'APP_URL']) {
    refuse(env[key]?.replace(/\/$/, '') === DEV.appOrigin, `Refused: ${key} is not the dev app.`);
  }
  for (const key of ['DB_USER', 'DB_PASSWORD', 'SITE_MEMBERS_RENDERER_SECRET']) {
    refuse(typeof env[key] === 'string' && env[key].length > 0, `Refused: required ${key} is missing.`);
  }
}

/** JSON preserves arbitrary passwords without shell interpolation or dotenv re-quoting. */
export function runtimeEnvironment(env) {
  validateDevEnv(env);
  const selected = Object.fromEntries(DB_KEYS.map(key => [key, env[key] || '5432']));
  return { ...selected, NODE_ENV: 'production', DB_SSL: 'true', DATABASE_SCHEMA: 'website_builder', DB_POOL_MAX: '2',
    API_BASE_URL: DEV.appOrigin, SITE_MEMBERS_RENDERER_SECRET: env.SITE_MEMBERS_RENDERER_SECRET,
    ...(env.AWS_S3_IMPORTS_BUCKET ? { AWS_S3_IMPORTS_BUCKET: env.AWS_S3_IMPORTS_BUCKET } : {}),
    ...(env.AWS_S3_IMPORTS_REGION ? { AWS_S3_IMPORTS_REGION: env.AWS_S3_IMPORTS_REGION } : {}),
    INTEGRATIONS_SCRIPT_INJECTION: 'false', RENDERER_CANONICAL_DOMAIN_MODE: 'primary-configured',
    REDIS_HOST: '127.0.0.1', REDIS_PORT: '6379', REDIS_TLS: 'false',
    PORT: String(DEV.port), RENDERER_BIND_HOST: DEV.bindHost };
}

/** Only the managed assignment changes. A rollback preserves unrelated concurrent environment edits. */
export function envAssignment(text, value) {
  const expression = /^[ \t]*(?:export[ \t]+)?SITE_RENDERER_IP[ \t]*=.*$/gm;
  const lines = text.match(expression) || [];
  refuse(lines.length <= 1, 'Refused: duplicate SITE_RENDERER_IP assignments.');
  const before = lines[0] ?? null;
  if (value === undefined) return { before, text };
  const line = value === null ? null : `SITE_RENDERER_IP=${value}`;
  if (before !== null) return { before, text: text.replace(expression, line ?? '') };
  return { before, text: line === null ? text : `${text}${text.endsWith('\n') ? '' : '\n'}${line}\n` };
}

export function restoreAssignment(current, before) {
  const read = envAssignment(current);
  refuse(read.before === `SITE_RENDERER_IP=${DEV.publicIp}`, 'Refused: SITE_RENDERER_IP was changed by another operator.');
  return current.replace(/^[ \t]*(?:export[ \t]+)?SITE_RENDERER_IP[ \t]*=.*$/m, before ?? '');
}

export function releaseDirectory(commit) {
  refuse(/^[a-f0-9]{40}$/.test(commit), 'Refused: an exact 40-character commit is required.');
  return `${DEV.root}/releases/${commit}`;
}

export function assertOwnedProcess(process) {
  if (!process) return;
  const cwd = process.pm2_env?.pm_cwd;
  refuse(process.name === DEV.process && typeof cwd === 'string' && cwd.startsWith(`${DEV.root}/releases/`)
    && /^[a-f0-9]{40}$/.test(cwd.split('/').pop())
    && process.pm2_env?.pm_exec_path === `${cwd}/dev-runtime.cjs`, 'Refused: process is not owned by this adapter.');
}

export function apacheConfiguration() {
  return `# Managed by website-renderer ops/dev-renderer; only ${DEV.host}.
<Directory "/var/www/audit-dev-acme">
    AllowOverride None
    Options None
    Require all denied
</Directory>
<VirtualHost *:80>
    ServerName ${DEV.host}
    DocumentRoot /var/www/audit-dev-acme
    ProxyPassInherit Off
    RewriteEngine Off
    <LocationMatch "^/\\.well-known/acme-challenge/[A-Za-z0-9_-]+$">
        Require method GET
    </LocationMatch>
</VirtualHost>
<VirtualHost *:443>
    ServerName ${DEV.host}
    DocumentRoot /var/www/audit-dev-acme
    SSLEngine on
    SSLCertificateFile /etc/letsencrypt/live/${DEV.host}/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/${DEV.host}/privkey.pem
    ProxyPassInherit Off
    ProxyPreserveHost On
    ProxyAddHeaders On
    RewriteEngine Off
    RequestHeader unset X-Forwarded-For
    RequestHeader set X-Forwarded-Proto "https"
    Header always set X-Robots-Tag "noindex, nofollow, noarchive"
    <Location "/">
        Require all granted
    </Location>
    ProxyPass "/" "http://${DEV.bindHost}:${DEV.port}/" connectiontimeout=5 timeout=30
    ProxyPassReverse "/" "http://${DEV.bindHost}:${DEV.port}/"
</VirtualHost>
`;
}

export function runtimeBootstrap() {
  return `const fs = require('node:fs');
const allowed = new Set(${JSON.stringify(SYSTEM_KEYS)});
for (const key of Object.keys(process.env)) if (!allowed.has(key)) delete process.env[key];
Object.assign(process.env, JSON.parse(fs.readFileSync(${JSON.stringify(DEV.runtimeEnv)}, 'utf8')));
require('./dist/index.js');
`;
}

export function processConfiguration(release, interpreter) {
  refuse(release.startsWith(`${DEV.root}/releases/`) && /^[a-f0-9]{40}$/.test(release.split('/').pop()), 'Refused: unowned release.');
  return { apps: [{ name: DEV.process, cwd: release, script: `${release}/dev-runtime.cjs`, interpreter,
    instances: 1, exec_mode: 'fork', autorestart: true, watch: false, max_memory_restart: '400M',
    kill_timeout: 10000, env: { NODE_ENV: 'production' } }] };
}
