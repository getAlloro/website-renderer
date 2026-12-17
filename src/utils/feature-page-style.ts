import { MODULE_SECTION_KINDS } from './module-look';

const PRESENTATION = 'alloro-feature-pages-v1.js';
const STORE_LOADER = 'alloro-store-v2.js';
const SECTION = /<section\b[^>]*?\sdata-section-kind=["']([a-z0-9-]+)["'][^>]*>/gi;

/** Pinned pages can have a managed section but no shared wrapper. Load presentation only. */
export function withFeaturePageStyle(html: string, apiBaseUrl: string): string {
  if (!html.includes('data-section-kind') || html.includes(STORE_LOADER) || html.includes(PRESENTATION)) return html;

  const hasFeature = Array.from(html.matchAll(SECTION), match => match[1].toLowerCase())
    .some(kind => kind !== 'review' && MODULE_SECTION_KINDS.has(kind));
  if (!hasFeature) return html;

  let base: URL;
  try {
    base = new URL(apiBaseUrl);
  } catch {
    return html;
  }
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) return html;

  const script = '<script defer src="' + base.origin + '/api/imports/' + PRESENTATION + '"></script>';
  const end = html.lastIndexOf('</body>');
  return end === -1 ? html + script : html.slice(0, end) + script + html.slice(end);
}
