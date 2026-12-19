# Class scan keeps classes after a quote inside a class value

Date: 2026-12-19. No ticket. Minor change, one regex.

## Problem
`CLASS_ATTR_RE` in `src/utils/tailwind.ts` stopped at the first quote of either kind. In
`class="font-['DM_Sans',sans-serif] text-[0.8rem] max-w-[360px] text-right"` it read only `font-[`, so every class
after it was never compiled. When a page's 24 h CSS cache entry was rebuilt, it lost those utilities (seen on one
published legal page: lost width limits and right alignment).

## Context
- `extractCandidates` feeds `processTailwindCSS` (published pages and posts) and `compileHeaderFooterTailwind`
  (artifact-page chrome). CSS is cached under `tw:` + md5 of the sorted candidates for 24 h.
- There is no whole-page HTML cache, so a page whose candidates change gets a new key and fresh CSS on its first
  request. No flush and no `?nocache=1` are needed.

## Change
- `CLASS_ATTR_RE = /(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi`: the value runs to the quote that
  opened it. `extractCandidates` reads `match[1] ?? match[2]` and is exported for tests.
- The split, the Set, the `lastIndex` reset, the cache key and the TTL are unchanged.
- The file's eslint directive names the rule that actually fires on the existing `require()` (comment only).

## Risk and blast radius
- A read of production found 2 published pages whose compiled CSS changes, both on one site's legal pages:
  one gets back the layout it lost, the other starts showing its authored fonts (intended).
- About 500 other pages change only their cache key: inline scripts in site chrome build class strings, the new
  scan reads those tokens, and Tailwind makes no CSS from them (byte-identical CSS, one recompile each).
- Not done on purpose: no word boundary before `class`, no HTML-entity decoding, no switch to Tailwind's own scanner.

## Acceptance
1. The regex is the pattern above; `extractCandidates` reads `match[1] ?? match[2]` and is exported.
2. `tests/tailwind-candidates.test.cjs` passes; `npm run build`, `node --test tests/*.test.cjs` and `npm run lint` pass.
3. With the old regex put back, tests 1, 2, 5 and 6 fail (6 checks first that its fixture changes the candidate set).
4. On the dev renderer, a test page with the quoted-font class serves CSS with `max-width:360px` and `text-align:right`.

## Rollback
Revert the merge commit on `main`; the deploy redeploys the old build. Old candidate keys stay in Redis up to 24 h.

## Definition of done
Merged on the owner's word, deployed, and the two changed pages checked read-only with plain URLs.
