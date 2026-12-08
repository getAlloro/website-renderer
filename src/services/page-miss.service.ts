import getDb from '../lib/db';

/**
 * The dead-page sensor (alloro plans/12082026-dead-page-sensor).
 *
 * When a hosted site serves its "page not found" page, this adds one to website_builder.page_misses for that site,
 * path and day, and notes whether the visitor came from Google (the Referer host). It stores nothing about the
 * person: no IP, no user agent, no query string.
 *
 * ⛔ OFF unless PAGE_MISS_SENSOR_ENABLED is exactly "true". Off means no count, no timer, no write.
 *
 * Counts are held in memory and written once a minute in a single upsert, so a burst of dead-page hits costs one
 * query, not one per visit. A failed write is dropped: the 404 response never waits on, or changes with, this sensor.
 */

export const PAGE_MISS_SENSOR_ENABLED_ENV = 'PAGE_MISS_SENSOR_ENABLED';
export const FLUSH_INTERVAL_MS = 60_000;
/** Distinct (site, path, day, source) keys held between flushes; beyond this, new keys wait for the next minute. */
export const MAX_PENDING_KEYS = 2000;
export const MAX_PATH_LENGTH = 300;

const ASSET_EXTENSION = /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|pdf|zip|json|xml|txt)$/i;
const BOT_AGENT = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|python-requests|curl\/|wget|httpclient|go-http-client|axios|node-fetch|scan/i;
const PROBE_PATH = /^\/(?:wp-|xmlrpc|\.env|\.git|cgi-bin|phpmyadmin|vendor\/|admin\.php)|\.php$/i;
const GOOGLE_HOST = /(^|\.)google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/i;

export function isPageMissSensorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[PAGE_MISS_SENSOR_ENABLED_ENV] === 'true';
}

export interface PageMissVisit {
  path: string;
  userAgent?: string;
  referer?: string;
}

/** The path to count, or null when this visit should not be counted (a bot, an asset, a probe, an empty path). */
export function countablePath(visit: PageMissVisit): string | null {
  if (!visit.userAgent || BOT_AGENT.test(visit.userAgent)) return null;
  const path = visit.path.split('?')[0].split('#')[0];
  if (!path.startsWith('/')) return null;
  if (ASSET_EXTENSION.test(path) || PROBE_PATH.test(path)) return null;
  return path.slice(0, MAX_PATH_LENGTH);
}

export function cameFromGoogle(referer: string | undefined): boolean {
  if (!referer) return false;
  try {
    return GOOGLE_HOST.test(new URL(referer).hostname);
  } catch {
    return false;
  }
}

export interface PageMissRow {
  project_id: string;
  path: string;
  day: string;
  from_google: boolean;
  hits: number;
  first_seen_at: Date;
  last_seen_at: Date;
}

export type PageMissWriter = (rows: PageMissRow[]) => Promise<void>;

export interface PageMissCounter {
  record(projectId: string, visit: PageMissVisit): void;
  flush(): Promise<void>;
  pendingKeys(): number;
}

export function createPageMissCounter(options: {
  write: PageMissWriter;
  now?: () => Date;
  maxPendingKeys?: number;
}): PageMissCounter {
  const now = options.now ?? (() => new Date());
  const maxKeys = options.maxPendingKeys ?? MAX_PENDING_KEYS;
  let pending = new Map<string, PageMissRow>();

  return {
    record(projectId, visit) {
      const path = countablePath(visit);
      if (!path || !projectId) return;
      const at = now();
      const day = at.toISOString().slice(0, 10);
      const fromGoogle = cameFromGoogle(visit.referer);
      const key = `${projectId}\u0000${path}\u0000${day}\u0000${fromGoogle ? 1 : 0}`;
      const row = pending.get(key);
      if (row) {
        row.hits += 1;
        row.last_seen_at = at;
        return;
      }
      if (pending.size >= maxKeys) return;
      pending.set(key, { project_id: projectId, path, day, from_google: fromGoogle, hits: 1, first_seen_at: at, last_seen_at: at });
    },
    async flush() {
      if (pending.size === 0) return;
      const rows = [...pending.values()];
      pending = new Map();
      try {
        await options.write(rows);
      } catch {
        // Dropped on purpose: a count is not worth a retry queue, and the 404 page must never depend on it.
      }
    },
    pendingKeys() {
      return pending.size;
    },
  };
}

/** One upsert for every pending key: new rows insert, existing rows add their hits and move last_seen_at. */
export const writePageMissesToDb: PageMissWriter = async (rows) => {
  const db = getDb();
  await db('website_builder.page_misses')
    .insert(rows)
    .onConflict(['project_id', 'path', 'day', 'from_google'])
    .merge({
      hits: db.raw('website_builder.page_misses.hits + excluded.hits'),
      last_seen_at: db.raw('greatest(website_builder.page_misses.last_seen_at, excluded.last_seen_at)'),
    });
};

let shared: PageMissCounter | null = null;

/**
 * Count one dead-page visit for a hosted site. Call it right where the 404 page is sent. A no-op while the switch is
 * off; never throws.
 */
export function recordPageMiss(projectId: string, visit: PageMissVisit): void {
  try {
    if (!isPageMissSensorEnabled()) return;
    if (!shared) {
      const counter = createPageMissCounter({ write: writePageMissesToDb });
      setInterval(() => void counter.flush(), FLUSH_INTERVAL_MS).unref();
      shared = counter;
    }
    shared.record(projectId, visit);
  } catch {
    // The sensor never changes the response.
  }
}
