# Simplify sign-in storage

Date: 2026-12-23. No ticket. Small change: one middleware, no migration, no setting, no new dependency.

## Problem
The hosted sites do not use the `auth_token` cookie, so the renderer can tidy it up when a browser sends it.

## Context
- The renderer's own sign-in for site members uses a different cookie, `alloro_member`. It is not changed.
- Middleware order in `src/index.ts` is security headers, compression, then the routes.
- Routes choose their own `Cache-Control`; most pages have none.

## Change
- New `src/middleware/sharedCookieCleanup.ts`, registered right after `securityHeaders` and before every route.
- It acts only when the host is `getalloro.com` or ends in `.getalloro.com`, and the request sends a cookie named
  exactly `auth_token`. It then appends one `Set-Cookie` header that clears the cookie, and gives an HTML response
  `Cache-Control: private, no-store` when the route set none.
- The value is never read or logged.

## Risk and blast radius
- The renderer serves every hosted site. A request that does not meet both conditions passes straight through, so
  its response is the same as before.
- The header is appended, so cookies set by routes are still sent.
- A Google sign-in in progress in the app can show "Sign-in didn't complete" if a site
  page loads in the same browser during those few seconds. Trying again works.

## Acceptance
1. On the dev renderer, signed in to the dev app, open the test page: the cookie is gone and the dev app is still
   signed in after a reload.
2. Signed out, the page's response has no `Set-Cookie`.
3. Site member sign-in and sign-out still work, also while signed in to the app.
4. A site's own domain, and a look-alike host such as `getalloro.com.example.com`, never get the header (automated).
5. `npm run build`, `npm run lint`, `npm run check:form-contract` and `node --test tests/*.test.cjs` pass.

## Rollback
Revert the merge commit on `main`; the deploy puts the old build back. Nothing is stored, so there is nothing to undo.

## Definition of done
Items 1 to 3 walked on the dev renderer, merged on the owner's word, deployed, and one page checked read-only.
