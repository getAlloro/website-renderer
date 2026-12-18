import type { Project } from '../types';

/**
 * Not live = hidden from search engines (free-site-preview, slice 1).
 *
 * A site is live only when its custom domain is verified (`domain_verified_at`
 * set). This is the app's one definition of live (Corey, 2026-11-27): project
 * `status` is never read, because on production many verified client sites
 * still read CREATED and many unverified previews read LIVE.
 *
 * Decided per project, so a live site is unchanged on its custom domain AND on
 * its generated host. The project row is read on every request, so verifying
 * the domain lifts the noindex on the next request with nothing to clear.
 *
 * A not-live site answers every response with `X-Robots-Tag: noindex, nofollow`,
 * every HTML page carries the robots meta tag, robots.txt allows crawling (so a
 * search engine re-crawls and sees the noindex; a `Disallow` would keep already
 * indexed pages in the index) with no Sitemap line, and the sitemap is empty.
 */
export function isSiteLive(project: Pick<Project, 'domain_verified_at'>): boolean {
  return project.domain_verified_at != null;
}

export const NOT_LIVE_ROBOTS_HEADER = 'noindex, nofollow';

export const NOT_LIVE_ROBOTS_TXT = 'User-agent: *\nAllow: /\n';

export const EMPTY_SITEMAP_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n\n</urlset>\n';
