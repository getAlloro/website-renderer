/**
 * Per-site cache version (plans/12182026-no-ticket-render-hang-nocache-plan.md).
 *
 * A site's cached blocks carry its version at the end of the key: `:cv<n>` for
 * site-scoped keys (from `cgen:<projectId>`) and `:tv<n>` for template-scoped keys
 * (from `cgen:t:<templateId>`). `?nocache=1` raises both counters, so every page of
 * that site reads new keys on its next render, and the old keys expire by their TTL.
 * The suffix goes at the END so the app's pattern clears (`menu:<p>:*`, `sp:<p>:<type>:*`…)
 * still match. Four keys keep their exact name because the app deletes some of them by
 * name; the flush deletes those directly.
 *
 * Every command is single-key: the production Redis is a cluster that refuses a
 * multi-key command across slots (MGET, multi-key DEL, MULTI).
 *
 * The versions live in an AsyncLocalStorage scope for one request. A key builder
 * returns null when the request has no scope, the versions are not read yet, or the
 * read failed: the caller then skips the cache and renders from the database.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { getRedis } from './redis';

export interface CacheVersions {
  cv: number;
  tv: number;
}

type ScopeState = 'pending' | 'unavailable' | CacheVersions;

interface CacheScope {
  state: ScopeState;
}

export type FlushOutcome = 'flushed' | 'recent' | 'unavailable';

/** Seconds during which a site's cache can be flushed only once. */
export const CACHE_FLUSH_DEBOUNCE_SECONDS = 10;

const scope = new AsyncLocalStorage<CacheScope>();

export const siteVersionKey = (projectId: string): string => `cgen:${projectId}`;
export const templateVersionKey = (templateId: string): string => `cgen:t:${templateId}`;
const flushLockKey = (projectId: string): string => `cflush:${projectId}`;

/**
 * The keys that keep their exact name (the app deletes `sitemap:`/`robots:` by name).
 * The flush deletes all four directly.
 */
const FIXED_KEY_PREFIXES = ['sitemap', 'robots', 'redir', 'shopblock'] as const;
type FixedKeyPrefix = (typeof FIXED_KEY_PREFIXES)[number];

function fixedCacheKeys(projectId: string): string[] {
  return FIXED_KEY_PREFIXES.map((prefix) => `${prefix}:${projectId}`);
}

/** A fixed-name key, or null once this request found Redis failing. */
function fixedCacheKey(prefix: FixedKeyPrefix, projectId: string): string | null {
  return cacheUnavailable() ? null : `${prefix}:${projectId}`;
}

export const sitemapCacheKey = (projectId: string): string | null => fixedCacheKey('sitemap', projectId);
export const robotsCacheKey = (projectId: string): string | null => fixedCacheKey('robots', projectId);
export const redirectCacheKey = (projectId: string): string | null => fixedCacheKey('redir', projectId);
export const shopBlockCacheKey = (projectId: string): string | null => fixedCacheKey('shopblock', projectId);

function toVersion(value: unknown): number {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** Run one request's work in its own cache scope. */
export function runInCacheScope<T>(fn: () => T): T {
  return scope.run({ state: 'pending' }, fn);
}

function currentVersions(): CacheVersions | null {
  const state = scope.getStore()?.state;
  return state && typeof state === 'object' ? state : null;
}

/** `base:cv<n>`, or null when this request must not use the cache. */
export function siteCacheKey(base: string): string | null {
  const versions = currentVersions();
  return versions ? `${base}:cv${versions.cv}` : null;
}

/** `base:tv<n>`, or null when this request must not use the cache. */
export function templateCacheKey(base: string): string | null {
  const versions = currentVersions();
  return versions ? `${base}:tv${versions.tv}` : null;
}

/** True once this request found Redis failing: unversioned caches are skipped too. */
export function cacheUnavailable(): boolean {
  return scope.getStore()?.state === 'unavailable';
}

/** Two single-key GETs, sent together. A missing counter is 0. Null on any failure. */
export async function readCacheVersions(projectId: string, templateId: string | null | undefined): Promise<CacheVersions | null> {
  try {
    const redis = getRedis();
    const [cv, tv] = await Promise.all([
      redis.get(siteVersionKey(projectId)),
      templateId ? redis.get(templateVersionKey(templateId)) : Promise.resolve(null),
    ]);
    return { cv: toVersion(cv), tv: toVersion(tv) };
  } catch {
    return null;
  }
}

/**
 * Flush one site's cache: at most once per CACHE_FLUSH_DEBOUNCE_SECONDS per site,
 * decided by Redis (`SET NX EX`), so it holds across processes. On a flush, the new
 * versions come from the INCR replies.
 */
export async function flushSiteCache(
  projectId: string,
  templateId: string | null | undefined
): Promise<{ outcome: FlushOutcome; versions?: CacheVersions }> {
  try {
    const redis = getRedis();
    const won = await redis.set(flushLockKey(projectId), '1', 'EX', CACHE_FLUSH_DEBOUNCE_SECONDS, 'NX');
    if (won !== 'OK') return { outcome: 'recent' };
    const [cv, tv] = await Promise.all([
      redis.incr(siteVersionKey(projectId)),
      templateId ? redis.incr(templateVersionKey(templateId)) : Promise.resolve(0),
      ...fixedCacheKeys(projectId).map((key) => redis.del(key)),
    ]);
    return { outcome: 'flushed', versions: { cv: toVersion(cv), tv: toVersion(tv) } };
  } catch {
    return { outcome: 'unavailable' };
  }
}

/**
 * Prepare this request's cache for one resolved site: flush first when asked, then
 * record the versions every key builder uses. Returns the flush outcome, or null when
 * no flush was asked.
 */
export async function prepareSiteCache(
  projectId: string,
  templateId: string | null | undefined,
  flush: boolean
): Promise<FlushOutcome | null> {
  const flushed = flush ? await flushSiteCache(projectId, templateId) : null;
  // After a failed flush Redis is failing: skip the version read, so this request
  // waits on Redis once, not twice.
  const versions = flushed?.outcome === 'unavailable'
    ? null
    : flushed?.versions ?? (await readCacheVersions(projectId, templateId));
  const store = scope.getStore();
  if (store) store.state = versions ?? 'unavailable';
  return flushed?.outcome ?? null;
}
