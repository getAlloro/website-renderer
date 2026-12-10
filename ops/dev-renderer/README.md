# Named dev renderer

This adapter restores `https://audit-dev.getalloro.com` on the **dev server only**. It never deploys
production, changes DNS, or writes database rows. It preserves the existing production listener default.
Canonical intent: Alloro `plans/12102026-members-only-events-and-booking/spec.html`, Rev 4 (P0) and Revs 6–7 (P0-C) and Rev 8 (P0-U).

The only mutable targets are `/var/www/alloro-dev-renderer/`, `/etc/alloro/dev-renderer.env`, the
`SITE_RENDERER_IP` assignment in `/etc/alloro/dev.env`, and the existing Apache file
`/etc/apache2/sites-available/zz-audit-dev.getalloro.com-acme.conf`. The process is `website-builder-dev`.
The app's `signals-backend` is gracefully reloaded for the host-only environment correction; no worker
or production process is restarted. The renderer uses two database connections at most.

## Prepare the exact reviewed commit

After local build/tests and review, use a dedicated renderer checkout at
`/var/www/alloro-dev-renderer/releases/<full-reviewed-sha>` on `alloro-dev`, owned by `ubuntu`.
Keep Git metadata: the adapter checks HEAD, tracked-file cleanliness and the exact owned directory.
Do not reuse `/var/www/signals`, a production checkout, or a stale local members fixture.
Install this release's dependencies once with `npm ci` so the adapter can load the existing dotenv dependency.
Use the server's existing Node/PM2 PATH (currently `/home/ubuntu/.nvm/versions/node/v22.18.0/bin`).

Run as `ubuntu`, without wrapping the whole command in sudo:

```sh
node ops/dev-renderer/deploy.mjs inspect
node ops/dev-renderer/deploy.mjs install --commit <full-reviewed-sha>
node ops/dev-renderer/deploy.mjs start --commit <full-reviewed-sha>
```

`install` verifies dev-only API/DB settings, a read-only DB transaction, DNS, certificate, port/process
ownership, then runs npm ci, the TypeScript build and all discovered `.test.cjs` renderer files (two workers, explicit paths for Node 20/22 compatibility). Before writing managed
configuration it saves a private baseline. `start` checks again, starts only the named owned process,
changes only the dev renderer-IP setting, tests Apache configuration before a graceful reload, and
atomically activates the release link. Repeating the commands never duplicates the process or baseline.
PM2 can retain the old executable when its process name stays the same. An upgrade therefore verifies
ownership, removes only the named renderer when its cwd/script differs, and starts the reviewed process
configuration. Same-release repetition uses restart. After listener readiness, the actual PM2 cwd and
script must both equal the reviewed release before recording success. `inspect` reports `runningRelease`
separately from the current symlink. No option accepts an arbitrary host, database, port or config target.

If the full renderer suite fails, there is no permanent skip list. The adapter extracts/builds the
exact reviewed commit's direct parent under its owned `baselines/` directory and reruns only the
failing files. A test changed by this release, a newly passing baseline, an incomplete runner result,
or any different file/title/assertion diagnostic refuses installation. Identical inherited failures
are recorded with both commit SHAs in a protected test-proof JSON; they are never called a full-suite
pass. Both TAP logs are retained. Every new/changed behavior test must pass.

`dev-renderer.env` is a **mode-600 JSON object**, not a shell script. It carries only the allowlisted
runtime settings copied server-side from the verified dev environment. The generated runtime bootstrap
drops inherited environment keys before loading it; public asset bucket/region settings are retained,
while integration-script injection and opt-in telemetry remain off; values containing quotes or shell syntax round-trip
without interpolation. Credentials are never printed or supplied in command arguments.

## Native fixture binding and acceptance

The page route initially may answer 404 until the test site is connected. Startup accepts only an anonymous member-session response or the explicit empty unbound-site response, and still requires TLS, dev API/DB health and the owned loopback listener. Root owns the existing test
org 91 and uses the supported admin Custom Domain Connect/Verify controls to bind `audit-dev.getalloro.com`.
The app's corrected `SITE_RENDERER_IP=3.210.41.226` lets the normal DNS verification succeed.
The billing-exemption admin control, with a test reason, is available if the test org's go-live gate
requires it. Do not change a customer or activate a paid service. Root keeps all fixture mail in the
authorized QA inbox and performs the forms dev browser walk before any S0 shared-door refactor.

The named dev runtime sets `RENDERER_CANONICAL_DOMAIN_MODE=primary-configured`, so the site's exact
connected `custom_domain` stays canonical even when the app also adds a `www` counterpart without DNS.
The renderer's default remains `www-preferred`; explicit `www-preferred` is also valid. Unknown or blank
modes refuse startup. All redirects, canonical tags, `og:url`, robots and sitemap use the same host
function. The established robots/sitemap cache keys stay unchanged for app invalidation; cached payloads
are reused only when they match the selected host (a valid empty sitemap is host-independent). Generated
site hostnames are unchanged.
This is a deployment setting, with no client hostname special cases and no DNS or database edits.

Check the real HTTPS page, sign-in cookie, same-site form request and dashboard answers. `inspect`
proves infrastructure preconditions, not completed functional acceptance. Apache keeps the existing
HTTP ACME challenge and TLS certificate, preserves the site Host, and resets incoming forwarded-IP
headers before adding the actual visitor address. All fixture responses carry noindex headers.

## Rollback

```sh
node ops/dev-renderer/deploy.mjs restore --commit <full-reviewed-sha>
```

Rollback restores the prior Apache bytes, tests and gracefully reloads Apache, stops only this owned
renderer, restores the former current link and the one renderer-IP assignment. It reads the *current*
dev environment, so unrelated concurrent key changes survive. A conflicting edit to the managed IP
or vhost is refused rather than overwritten. Full original environment bytes stay in the private
backup as evidence and are never blindly copied over current configuration. Keep the native test
site bound only on dev; disconnect it through the admin control when retiring the fixture.

`starting` and `start-failed` phases are saved before/after service changes, including the failing
step. A late app/Apache reload or HTTPS-health failure therefore never records `started`; the
original private baseline and explicit restore command remain usable. Post-reload health retries the complete TLS/API/member response check at most ten times with a shared 20-second fetch deadline, because graceful reload can close a pooled connection; a persistent failure still refuses startup.

If a command is interrupted or fails after starting, inspect its state and use `restore` before
retrying. An exclusive operation lock prevents overlapping adapter operations. A leftover lock after
a process crash requires checking that recorded PID is gone before removing that adapter-owned file.
Protected command failure output is in `/var/www/alloro-dev-renderer/command-failure.log`.
