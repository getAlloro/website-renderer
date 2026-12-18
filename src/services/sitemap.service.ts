import { getDb } from '../lib/db';
import { getRedis } from '../lib/redis';
import { robotsCacheKey, sitemapCacheKey } from '../lib/cacheVersion';
import type { Project } from '../types';
import { EMPTY_SITEMAP_XML, isSiteLive, NOT_LIVE_ROBOTS_TXT } from './site-visibility.service';
import { excludeGatedPosts, gatedPostPath, listGatedPaths, listGatedPosts, matchGatedPath } from './member-access.service';

/**
 * Per-project robots.txt + sitemap.xml.
 *
 * Both paths previously fell through the unknown-path homepage fallback —
 * every client site served its homepage HTML at /robots.txt and /sitemap.xml,
 * so Google had no clean discovery of pages or posts. Sitemaps are built from
 * published pages plus published posts at /{post_type.slug}/{post.slug}, with
 * absolute URLs on the project's primary public host, and Redis-cached like
 * the other per-site data (keys included in the ?nocache=1 flush).
 */

const CACHE_TTL = 3600; // 1 hour — content changes surface via ?nocache=1 or TTL

/** An explicit deployment choice; established sites keep their existing www preference. */
export function resolveCanonicalDomainMode(raw: string | undefined = process.env.RENDERER_CANONICAL_DOMAIN_MODE): 'www-preferred' | 'primary-configured' {
  if (raw === undefined || raw === 'www-preferred') return 'www-preferred';
  if (raw === 'primary-configured') return raw;
  throw new Error('RENDERER_CANONICAL_DOMAIN_MODE must be www-preferred or primary-configured.');
}

/**
 * The single canonical host for a site — shared by canonical tags, og:url,
 * sitemap loc URLs, the robots Sitemap: line, AND the host-unification
 * redirect. All must agree on ONE host or Google sees www and non-www as
 * duplicate copies.
 *
 * Prefers the www variant when the project actually has it configured
 * (custom_domain_alt is exactly `www.<custom_domain>`): the established
 * client sites are indexed on www and their sitemaps were submitted to Search
 * Console on www, so www is the lowest-churn unification (canonicals don't
 * move; only the sitemap/robots host aligns to match). Falls back to the bare
 * custom_domain when there is no www alt, and to the generated hostname for
 * sites without a custom domain (never www'd). The opt-in primary-configured
 * deployment mode keeps the exact connected custom_domain instead of its alt.
 */
export function primaryPublicHost(project: Project): string {
  const mode = resolveCanonicalDomainMode();
  if (project.custom_domain) {
    const wwwVariant = `www.${project.custom_domain}`;
    if (mode === 'www-preferred' && project.custom_domain_alt === wwwVariant) return wwwVariant;
    return project.custom_domain;
  }
  return `${project.generated_hostname}.sites.getalloro.com`;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function buildRobotsTxt(project: Project): Promise<string> {
  // Not live: crawl allowed (so the noindex is seen), no sitemap, and no cache read or write.
  if (!isSiteLive(project)) return NOT_LIVE_ROBOTS_TXT;
  const redis = getRedis();
  const host = primaryPublicHost(project);
  const cacheKey = robotsCacheKey(project.id);
  const robots = `User-agent: *\nAllow: /\n\nSitemap: https://${host}/sitemap.xml\n`;

  try {
    const cached = cacheKey ? await redis.get(cacheKey) : null;
    if (cached === robots) return cached;
  } catch {
    // cache miss/error — build fresh
  }

  try {
    if (cacheKey) await redis.set(cacheKey, robots, 'EX', CACHE_TTL);
  } catch {
    // non-fatal
  }

  return robots;
}

/**
 * Drop every <url> entry whose path is members-only (the path itself or anything
 * under it). Works on the finished XML so the cached, unfiltered sitemap stays
 * exactly what it was. With no members-only paths the XML is returned untouched.
 */
export function removeGatedSitemapEntries(xml: string, host: string, gatedPaths: readonly string[]): string {
  if (gatedPaths.length === 0) return xml;
  return dropSitemapEntries(xml, host, (path) => matchGatedPath(gatedPaths, path) !== null);
}

/**
 * Drop the <url> entry of every members-only post. A post address is matched exactly
 * (trailing slashes aside): it is not a prefix. With no members-only posts the XML is
 * returned untouched.
 */
export function removeGatedPostSitemapEntries(xml: string, host: string, gatedPostPaths: readonly string[]): string {
  if (gatedPostPaths.length === 0) return xml;
  const gated = new Set(gatedPostPaths.map((path) => path.replace(/\/+$/, '')));
  return dropSitemapEntries(xml, host, (path) => gated.has(path.replace(/\/+$/, '')));
}

function dropSitemapEntries(xml: string, host: string, shouldDrop: (path: string) => boolean): string {
  const origin = xmlEscape(`https://${host}`);
  return xml.replace(
    / {2}<url>\n {4}<loc>([^<]*)<\/loc>(?:\n {4}<lastmod>[^<]*<\/lastmod>)?\n {2}<\/url>\n/g,
    (block: string, loc: string) => {
      if (!loc.startsWith(origin)) return block;
      const path = loc
        .slice(origin.length)
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&amp;/g, '&');
      return shouldDrop(path || '/') ? '' : block;
    }
  );
}

/**
 * The sitemap without members-only pages and without members-only posts. The access
 * rows are read fresh on every request and the filtered result is never cached, so an
 * access change shows at once even while an older sitemap is still in Redis.
 *
 * Members-only posts are left out twice: when the sitemap is built (so the shared
 * `sitemap:` cache never holds one), and again here on the way out (so a sitemap
 * cached before a post became members-only cannot show it).
 */
export async function buildSitemapXml(project: Project): Promise<string> {
  // Not live: an empty sitemap, built without any read and never cached.
  if (!isSiteLive(project)) return EMPTY_SITEMAP_XML;
  const gatedPosts = await listGatedPosts(project);
  const host = primaryPublicHost(project);
  const xml = await buildCachedSitemapXml(project, gatedPosts.map((post) => post.postId));
  const withoutGatedPosts = removeGatedPostSitemapEntries(xml, host, gatedPosts.map(gatedPostPath));
  return removeGatedSitemapEntries(withoutGatedPosts, host, await listGatedPaths(project));
}

/** Validate our own serialized cache format and every URL without changing the app's invalidation key. */
function cachedSitemapUsesHost(xml: string, host: string): boolean {
  const document = xml.match(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n([\s\S]*)<\/urlset>\n$/);
  if (!document) return false;
  const origin = xmlEscape(`https://${host}/`);
  let sameHost = true;
  const remainder = document[1].replace(
    / {2}<url>\n {4}<loc>([^<]*)<\/loc>(?:\n {4}<lastmod>[^<]*<\/lastmod>)?\n {2}<\/url>/g,
    (_entry: string, loc: string) => { if (!loc.startsWith(origin)) sameHost = false; return ''; }
  );
  return sameHost && remainder.trim() === ''; // A valid empty sitemap is independent of its host.
}

async function buildCachedSitemapXml(project: Project, gatedPostIds: readonly string[]): Promise<string> {
  const redis = getRedis();
  const host = primaryPublicHost(project);
  const cacheKey = sitemapCacheKey(project.id);

  try {
    const cached = cacheKey ? await redis.get(cacheKey) : null;
    if (cached && cachedSitemapUsesHost(cached, host)) return cached;
  } catch {
    // cache miss/error — build fresh
  }

  const db = getDb();

  const pages: Array<{ path: string; updated_at: Date | string | null; seo_data: unknown }> = await db(
    'website_builder.pages'
  )
    .where({ project_id: project.id, status: 'published' })
    .select('path', 'updated_at', 'seo_data');

  const publishedPosts: Array<{ id: string; slug: string; type_slug: string; updated_at: Date | string | null; seo_data: unknown }> =
    await db('website_builder.posts as p')
      .join('website_builder.post_types as pt', 'p.post_type_id', 'pt.id')
      .where('p.project_id', project.id)
      .where('p.status', 'published')
      .select('p.id', 'p.slug', 'pt.slug as type_slug', 'p.updated_at', 'p.seo_data');
  // Members-only posts never reach the shared cache.
  const posts = excludeGatedPosts(publishedPosts, gatedPostIds);

  const seen = new Set<string>();
  const entries: Array<{ path: string; lastmod: string | null }> = [];

  const toLastmod = (value: Date | string | null): string | null => {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
  };

  // A page that asks search engines not to index it (robots "noindex", e.g. a form's
  // thank-you page) does not belong in the sitemap.
  const isNoindex = (seo: unknown): boolean => {
    const robots = seo && typeof seo === 'object' ? (seo as { robots?: unknown }).robots : undefined;
    return typeof robots === 'string' && /noindex/i.test(robots);
  };

  for (const page of pages) {
    if (!page.path || seen.has(page.path) || isNoindex(page.seo_data)) continue;
    seen.add(page.path);
    entries.push({ path: page.path, lastmod: toLastmod(page.updated_at) });
  }
  for (const post of posts) {
    const path = `/${post.type_slug}/${post.slug}`;
    if (seen.has(path) || isNoindex(post.seo_data)) continue;
    seen.add(path);
    entries.push({ path, lastmod: toLastmod(post.updated_at) });
  }

  const urlBlocks = entries
    .map((entry) => {
      const loc = `https://${host}${entry.path === '/' ? '/' : entry.path}`;
      const lastmod = entry.lastmod ? `\n    <lastmod>${entry.lastmod}</lastmod>` : '';
      return `  <url>\n    <loc>${xmlEscape(loc)}</loc>${lastmod}\n  </url>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlBlocks}\n</urlset>\n`;

  try {
    if (cacheKey) await redis.set(cacheKey, xml, 'EX', CACHE_TTL);
  } catch {
    // non-fatal
  }

  return xml;
}
