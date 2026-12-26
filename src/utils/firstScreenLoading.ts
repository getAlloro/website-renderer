/**
 * First-screen loading: the hero arrives first, everything below waits its turn.
 *
 * Measured on two sites (throttled phone, 3 runs each, HTML patched in a test browser):
 * largest paint 6.8-7.0 s -> 3.9-4.3 s on one, 4.7 s -> 3.1-3.2 s on the other.
 * Cause: the hero image was found late or competed with every below-the-fold image.
 *
 * Rules (nothing is removed; a page that already sets `loading` keeps its own choice):
 * - First section: its first <img> gets fetchpriority="high"; its first CSS background
 *   url(...) is preloaded from <head> with high priority. No image there is lazy-loaded.
 * - Every later section and the footer: each <img> without a `loading` attribute gets
 *   loading="lazy" decoding="async".
 * - The header (logo, menu) is left alone.
 */

export const FIRST_SCREEN_LOADING_ENV = 'FIRST_SCREEN_LOADING_ENABLED';

/** Off unless the env value is exactly "true" (absent = off), like SITE_BUSINESS_SCHEMA_ENABLED. */
export function isFirstScreenLoadingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[FIRST_SCREEN_LOADING_ENV] === 'true';
}

const IMG_WITHOUT_LOADING = /<img\b(?![^>]*\bloading\s*=)([^>]*)>/gi;
const FIRST_IMG_WITHOUT_PRIORITY = /<img\b(?![^>]*\bfetchpriority\s*=)(?![^>]*\bloading\s*=\s*["']?lazy)([^>]*)>/i;
const CSS_URL = /url\(\s*(['"]?)(https?:\/\/[^'")\s]+)\1\s*\)/i;

/** Mark every image without a `loading` attribute as lazy. */
export function lazyLoadImages(html: string): string {
  return html.replace(IMG_WITHOUT_LOADING, (_m, rest: string) => `<img loading="lazy" decoding="async"${rest}>`);
}

/** Give the first image of the first section high fetch priority. */
export function prioritizeFirstImage(html: string): string {
  return html.replace(FIRST_IMG_WITHOUT_PRIORITY, (_m, rest: string) => `<img fetchpriority="high"${rest}>`);
}

/** The first absolute CSS background url(...) in the section, if any. */
export function firstBackgroundUrl(html: string): string | null {
  const m = CSS_URL.exec(html);
  return m ? m[2] : null;
}

function escapeAttr(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A preload tag for the hero background, injected before </head>; no-op when there is none. */
export function injectHeroPreload(finalHtml: string, heroUrl: string | null): string {
  if (!heroUrl) return finalHtml;
  const href = escapeAttr(heroUrl);
  if (finalHtml.includes(`rel="preload" as="image" href="${href}"`)) return finalHtml;
  const tag = `<link rel="preload" as="image" href="${href}" fetchpriority="high">`;
  return finalHtml.replace(/<\/head>/i, () => `${tag}\n</head>`);
}
