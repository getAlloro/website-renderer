# Not-live sites are hidden from search engines (free site preview, slice 1)

Date: 2026-12-18. Approved plan B, first slice. Not live = no verified custom domain.

## Problem
The renderer serves any project with published pages, whatever its state, and has no site-level noindex.
Preview sites on `<name>.sites.getalloro.com` that are not connected to a verified domain are open to search
engines (13 of 23 CREATED previews on production had no noindex on any page).

## Definition
A site is **live** only when its custom domain is verified (`projects.domain_verified_at` set). Project `status`
is not read: on production 18 verified client domains read CREATED and 18 unverified previews read LIVE. This is
the app's existing rule (`OrganizationWebsiteModel.hasVerifiedDomainByOrganizationId`, site indexing). Decided per
project, so a live site is unchanged on its custom domain and on its generated host.

## Change
- `src/services/site-visibility.service.ts`: `isSiteLive`, the header value, the not-live robots.txt and the empty sitemap.
- `src/routes/site.ts`: once the project is resolved, a not-live site sets `X-Robots-Tag: noindex, nofollow` on every
  response; every 200 HTML page goes through `forceNoindex` (one robots meta, `noindex, nofollow`).
- `src/services/sitemap.service.ts`: not live → robots.txt `User-agent: *` / `Allow: /` (no Disallow, so a crawler
  re-reads the pages and sees the noindex; no Sitemap line) and an empty `<urlset>`. Neither reads nor writes the
  `robots:`/`sitemap:` cache, so verifying the domain lifts both on the next request.
- `src/types/index.ts`: `domain_verified_at` on `Project`.

## Acceptance
1. Not live = no verified custom domain; status never decides.
2. Every response of a not-live site has `X-Robots-Tag: noindex, nofollow` (pages, 404s, redirects, robots, sitemap, /success).
3. Every 200 HTML page of a not-live site has exactly one robots meta, `noindex, nofollow`.
4. Not-live robots.txt = `User-agent: *\nAllow: /\n`, no Sitemap line.
5. Not-live sitemap = valid empty urlset; `robots:`/`sitemap:` cache neither read nor written.
6. A verified site (any status) is unchanged on its custom domain and its generated host.
7. Verifying the domain lifts it on the next request, with nothing to clear.
8. Archived (410) and unknown (404) hosts are unchanged.

Tests: `tests/site-visibility.test.cjs` (items 1–8). Four existing fixtures that model a public site now carry
`domain_verified_at` (they test members, cache and routing, not visibility).

## Out of scope
The preview build itself (place-id limit, daily cap, Snapshot button, email, 30-day expiry): later slices.
