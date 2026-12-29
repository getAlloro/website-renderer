#!/usr/bin/env bash
# Invoked from the staged release only. The system Node and the PM2 daemon stay untouched.
set -euo pipefail
refuse() { echo "Renderer deployment refused: $1" >&2; exit 1; }
release=$(pwd -P)
root=$(cd ../.. && pwd -P)
[[ "$release" == "$root"/.releases/* && $(uname -m) == aarch64 ]] || refuse "unexpected release path or server architecture"
[[ -s renderer.env && ! -e .env && -s dist/index.js && -s ecosystem.config.js ]] || refuse "incomplete or reused release"
chmod 600 renderer.env
mv renderer.env .env

# Pinned npm node-linux-arm64@22.23.1. Authenticate the archive before extracting any files.
expected='LTaZTbayG/OnIFgQWURMVfYp4G2PAuiODSp4mAOLK8kC391aUrqmuNiH0m0peTM40JaqbWVMZH3rkAL5fDHF5A=='
[[ $(openssl dgst -sha512 -binary node-arm64.tgz | openssl base64 -A) == "$expected" ]] || refuse "Node archive failed verification"
mkdir runtime
tar -xzf node-arm64.tgz -C runtime --strip-components=1 package/bin/node
runtime="$release/runtime/bin/node"
[[ $("$runtime" --version) == v22.23.1 ]] || refuse "Node version mismatch"
PATH="$release/runtime/bin:$PATH" npm ci --omit=dev --no-audit --no-fund

# Every public request now needs the app tables. Test the actual read before changing PM2.
NODE_ENV=production "$runtime" -r dotenv/config <<'NODE'
const { getDb } = require('./dist/lib/db');
const { appBindingForHost } = require('./dist/services/organization-app.service');
require('./dist/routes/organization-app');
for (const key of ['DB_HOST', 'DB_NAME', 'DB_USER', 'SITE_MEMBERS_RENDERER_SECRET']) {
  if (!process.env[key]?.trim()) throw new Error('Missing renderer setting ' + key);
}
appBindingForHost('preflight.invalid')
  .catch(() => { console.error('Renderer database preflight failed'); process.exitCode = 1; })
  .finally(() => getDb().destroy());
NODE

# Resolve the running release, including the original in-place cluster, for exact rollback.
previous=$(pm2 jlist | "$runtime" -e '
  const rows = JSON.parse(require("node:fs").readFileSync(0, "utf8")).filter(p => p.name === "website-builder");
  const app = rows[0]?.pm2_env;
  if (rows.length !== 1 || app.status !== "online" || app.pm_exec_path !== app.pm_cwd + "/dist/index.js") process.exit(1);
  process.stdout.write(app.pm_cwd);
')
[[ "$previous" == "$root" || "$previous" == "$root"/.releases/* ]] || refuse "unexpected PM2 working directory"
[[ "$previous" != "$release" && -s "$previous/ecosystem.config.js" && -s "$previous/.env" ]] || refuse "previous release unavailable for rollback"

rollback() {
  echo 'Renderer failed to start. Restoring the prior release.' >&2
  pm2 delete website-builder >/dev/null 2>&1 || true
  cd "$previous"
  pm2 start ecosystem.config.js --only website-builder
  pm2 save
  exit 1
}
pm2 delete website-builder
trap rollback EXIT
pm2 start ecosystem.config.js --only website-builder
for attempt in {1..15}; do
  sleep 1
  pid=$(pm2 pid website-builder)
  if [[ "$pid" =~ ^[1-9][0-9]*$ && "$(readlink "/proc/$pid/exe")" == "$runtime" ]] &&
    [[ $(curl --max-time 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7777/favicon.ico) == 204 ]]; then
    pm2 save
    trap - EXIT
    exit 0
  fi
done
exit 1
