# Per-site cache version for `?nocache=1`

Brief: `Shared/alloro/features/render-hang-nocache/BRIEF.md` (Architect Dan, option A, Rev 2). Engineer: Linus.

## Problem statement

A `?nocache=1` request scans the whole Redis keyspace for 16 patterns, then deletes the matching keys one at a time, over the renderer's one shared connection. It takes about 10 s on production, wipes the cache of every site, and keeps running after the client hangs up. Parallel requests queue behind each other. The Redis client has no command timeout, and its retries are unlimited. The flush also misses three key families the renderer caches (`shopblock:`, `reviews-count:`, `seo-bd:`).

## Context summary

- Every renderer cache read and write lives in a service (`menu`, `postblock`, `review`, `form`, `seo`, `shopblock`, `singlepost`, `sitemap`, `redirect`, `menu-autofill`) or in `routes/api.ts`. Each one is already wrapped in try/catch with an uncached fallback.
- Production Redis is a cluster with CROSSSLOT enforcement. Multi-key commands across slots fail, so every command here is single-key (Rev 2).
- The app clears renderer keys by pattern (`menu:<p>:*`, `sp:<p>:<type>:*`, `posts:<p>:*`, `posts-count:<p>:*`, `api:posts:<p>:*`, `menuposts:<p>:*`). It deletes `sitemap:<p>`, `robots:<p>`, `pb:<t>:<slug>` and `mt:<t>:<slug>` by exact name. The `pb:`/`mt:` case is covered by the app twin (Rev 1, design 7).
- Staff tools, QA walks, docs and `tests/post-gate.test.cjs` expect one `?nocache=1` to refresh the whole site.

## Existing patterns to follow

- Single-key Redis commands with try/catch fallback, as in the current services (Code Constitution §6.1 error handling: a failure is never thrown into a render).
- Small single-purpose helpers in `src/lib/` (`listenHost.ts`, `apiBaseUrl.ts`).
- Tests stay node:test `.cjs` against `dist/`, with fake Redis stores like `post-gate.test.cjs`.

## Proposed approach

1. New `src/lib/cacheVersion.ts`:
   - an AsyncLocalStorage request scope holding the site's versions `{ cv, tv }`, or "unavailable";
   - `siteCacheKey(base)` returns `base:cv<n>`, and `templateCacheKey(base)` returns `base:tv<n>`;
   - both return `null` when the request has no scope or the version read failed, and the caller then skips the cache: the request renders fully uncached;
   - `readCacheVersions` sends two single-key `GET`s (`cgen:<projectId>`, `cgen:t:<templateId>`) together; a missing counter counts as 0;
   - `flushSiteCache` runs `SET cflush:<p> 1 NX EX 10`. Only if that succeeds, it runs `INCR` on both counters and one `DEL` per fixed key (`sitemap:`, `robots:`, `redir:`, `shopblock:`). It returns `flushed`, `recent` or `unavailable`; on `flushed` the new versions come from the INCR results.
2. Key builders:
   - `:cv<n>` on `posts:`, `posts-count:`, `api:posts:`, `api:reviews:`, `sp:`, `menu:`, `menuposts:`, `form:`, `reviews:`, `reviews-count:`, `seo-bd:`;
   - `:tv<n>` on `pb:`, `mt:`, `rb:`;
   - fixed names stay unchanged; `tw:` and `imp:` are never versioned;
   - `tw:` is also skipped while the request's Redis is unavailable, so one outage costs one timeout, not three.
3. `site.ts`:
   - the SCAN loop is deleted;
   - the route runs in a cache scope;
   - after the project resolves: on `?nocache=1`, flush, then set `X-Alloro-Cache: flushed|recent`;
   - then the versions are read (no Redis read again after a flush);
   - an unknown host does nothing.
4. `api.ts` posts and reviews handlers run in a scope with the project's versions.
5. `lib/redis.ts`: `commandTimeout: 2000` and `maxRetriesPerRequest: 2`.
6. App twin, a separate simple task in alloro on `codex/render-hang-nocache-app`: `invalidateMenuTemplateCache` and `invalidatePostBlockCache` keep their exact `DEL` and add `INCR cgen:t:<templateId>`. The INCR never throws and logs ids only.

## Risk analysis

- **Level 2: a route that renders without a scope.** It renders uncached: correct output, slower. The scope is opened in `siteRoute` and the api handlers; the generation preview is local only.
- **Level 2: old-version keys** stay in Redis until their TTL (≤1 h). The memory cost is small.
- **Level 1: a template bump** reaches every site on that template, as cache misses only.
- **Concurrency:** the `SET NX EX 10` key makes Redis decide which request flushes, across processes. 50 parallel requests make exactly 1 bump.
- **Redis down:** the version read fails within 2 s, and the request then skips every cache read and write.

## Security considerations

`?nocache=1` stays public: it costs about 7 single-key commands, at most once per 10 s per site, for one site only. The PR text gives no detail on the old behavior.

## Performance considerations

A normal request adds 2 pipelined GETs (~1–2 ms). A flush is O(1): no SCAN.

## Definition of done (acceptance block, BRIEF Rev 2)

| # | Acceptance | Predicted signal |
|---|---|---|
| 1 | Dev, 130k dummy keys: `/?nocache=1` → 200 < 1.5 s, `X-Alloro-Cache: flushed` | curl `time_total` well under 1 s; header present |
| 2 | Second nocache within 10 s → 200, `recent`, `cgen` unchanged | header `recent`; `redis-cli GET cgen:<p>` same value |
| 3 | MONITOR: no SCAN; only GET cgen ×2, SET NX, INCR, DEL ×4 fixed, GET/SET | MONITOR log shows no `scan` |
| 4 | Site 2 untouched by Site 1 flush | Site 2 `cgen` and sampled key TTL unchanged; its next load hits GET |
| 5 | Whole-site freshness from one URL (menu, post list, single post, form, shop) | all show new text after one nocache + normal loads |
| 6 | Fixed-name keys: new redirect, sitemap and robots after nocache | `curl -I` old path → new redirect; sitemap lists the new page |
| 7 | `tw:`/`imp:` still cached after a flush | MONITOR `GET tw:` hit; no compile |
| 8 | Burst 232 nocache / 5 sites + normal loop on a 6th | all 200 < 3 s; 6th p95 < 0.5 s; each `cgen` +≤ceil(dur/10) |
| 9 | 100 hang-ups, then normal load < 0.5 s; Redis idle within 5 s | `ss -tni` small deltas |
| 10 | Redis down: normal and nocache pages 200 < 5 s; caching resumes after | ~2 s Redis wait max; SET seen after restore |
| 11 | App pattern clears still hit `:cv<n>` keys (menu, single post) | change visible on normal load < 2 s |
| 11b | Admin post-block / menu-template save bumps `cgen:t:<t>` and shows < 2 s | counter +1 per save (needs app twin on dev) |
| 12 | `site-builder verify` passes, nocache step < 1.5 s | verify PASS; per-page timing |
| 13 | `npm run build`, every `tests/*.cjs` (incl. rewritten post-gate nocache and new tests), dev-renderer-deploy test pass | node --test all green |
| 14 | After Dave's "merge": public alicraig nocache < 2 s; Redis idle; no `[Renderer Error]` 30 min | post-deploy check by Linus |

New tests (design 6): counter bump plus new suffix on the next read; zero `scan` on any request; 50 concurrent nocache requests → 1 bump; unrelated site untouched; `tw:`/`imp:` still read after a flush; a Redis timeout still gives a 200.

## Rollback plan

Revert the renderer release. Versioned keys expire within their TTLs, and the unversioned names come back. The app twin's counter INCR does no harm without the renderer.
