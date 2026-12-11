/**
 * Current Booking block transport, applied after cached page/section reads.
 * Like form.service.ts, change only the opening tag and preserve every other byte.
 * The app still authorizes the current service on every read and admission.
 */
import { getDb } from '../lib/db';
import type { Project } from '../types';

const MEMBER_ATTRIBUTE = 'data-alloro-members-only';
const MAX_SERVICE_LOOKUPS = 100;
const SERVICE_SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
// Quoted `>` is part of an attribute. Comments and raw-text elements are consumed whole,
// so markup mentioned in JavaScript, CSS or examples is never treated as a live root.
const HTML_TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<([a-z][a-z0-9:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

interface Attribute { name: string; value: string; start: number; end: number }
interface Root { tag: string; start: number; slug: string | null; attributes: Attribute[] }

function bookingRoots(html: string): Root[] {
  const roots: Root[] = [];
  for (const token of html.matchAll(HTML_TOKEN)) {
    if (!token[2] || !['section', 'div'].includes(token[2].toLowerCase())) continue;
    const tag = token[0];
    const attributes = [...tag.matchAll(ATTRIBUTE)].map(match => ({
      name: match[1].toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? '',
      start: match.index!, end: match.index! + match[0].length,
    }));
    if (!attributes.some(a => a.name === 'data-booking')
      || !attributes.some(a => a.name === 'data-section-kind' && a.value === 'booking-item')) continue;
    const services = attributes.filter(a => a.name === 'data-booking-service');
    const slug = services.length === 1 && SERVICE_SLUG.test(services[0].value) ? services[0].value : null;
    roots.push({ tag, start: token.index!, slug, attributes });
  }
  return roots;
}

function markedTag(root: Root, privateRoot: boolean): string {
  let tag = root.tag;
  // Remove all old root markers by their actual attribute spans, never a value's text.
  for (const attribute of root.attributes.filter(a => a.name === MEMBER_ATTRIBUTE).reverse()) {
    tag = tag.slice(0, attribute.start) + tag.slice(attribute.end);
  }
  return privateRoot ? tag.replace(/\s*\/?>$/, end => ` ${MEMBER_ATTRIBUTE}="true"${end}`) : tag;
}

/** One fresh scoped query, no audience memo. Unknown/schema failures retain private transport. */
export async function resolveBookingBlockAudience(html: string, project: Pick<Project, 'id' | 'organization_id'>): Promise<string> {
  const roots = bookingRoots(html);
  if (!roots.length) return html;
  const slugs = [...new Set(roots.flatMap(root => root.slug ? [root.slug] : []))].slice(0, MAX_SERVICE_LOOKUPS);
  const publicSlugs = new Set<string>();
  if (project.organization_id !== null && slugs.length) {
    try {
      const rows: Array<{ slug: string; audience: string }> = await getDb()('booking_services as service')
        .join('website_builder.projects as project', 'project.organization_id', 'service.organization_id')
        .where({ 'project.id': project.id, 'service.organization_id': project.organization_id })
        .whereIn('service.slug', slugs)
        .select('service.slug', 'service.audience');
      for (const row of rows) if (row.audience === 'everyone') publicSlugs.add(row.slug);
    } catch {
      console.warn('[booking-block] Current audience unavailable; retaining private transport.');
    }
  }
  // Work backwards so offsets always refer to the original input, including duplicate blocks.
  let result = html;
  for (const root of roots.reverse()) {
    const tag = markedTag(root, !root.slug || !publicSlugs.has(root.slug));
    result = result.slice(0, root.start) + tag + result.slice(root.start + root.tag.length);
  }
  return result;
}
