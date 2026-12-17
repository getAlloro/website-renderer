/**
 * Menu Resolution Service
 *
 * Resolves {{ menu id='slug' }} shortcodes at runtime:
 * 1. Scans HTML for menu shortcodes
 * 2. Fetches menu items from DB (via Redis cache)
 * 3. Expands post-type autofill placeholders into real entries
 * 4. Builds nested HTML list (or renders through a menu template)
 * 5. Replaces shortcodes with rendered output
 */

import { getDb } from '../lib/db';
import { getRedis } from '../lib/redis';
import { siteCacheKey, templateCacheKey } from '../lib/cacheVersion';
import { parseMenuShortcodes, hasMenuShortcodes, escapeHtml } from '../utils/shortcodes';
import { expandAutofillItems } from './menu-autofill.service';
import { listGatedPaths, matchGatedPath, normalizeGatePath, toPostGateSite, type PostGateSite } from './member-access.service';
import { primaryPublicHost } from './sitemap.service';
import type { Project } from '../types';

const MENU_TTL = 300; // 5 minutes
const NATIVE_EVENT_DETAIL_PATH = /^\/events\/(?!thank-you(?:\/|$))[^/]+(?:\/.*)?$/;
type MenuSite = PostGateSite | Project;

interface MenuItemRow {
  id: string;
  menu_id: string;
  parent_id: string | null;
  label: string;
  url: string;
  target: string;
  order_index: number;

  /**
   * `link` (the default, and every row predating the autofill migration) or
   * `post_autofill`. A `post_autofill` row names a post type instead of a URL
   * and is expanded into one entry per published post before the tree is built
   * — see menu-autofill.service.ts.
   */
  item_type?: string | null;
  autofill_post_type_id?: string | null;
  autofill_order?: string | null;
  autofill_limit?: number | null;
}

interface MenuItemNode extends MenuItemRow {
  children: MenuItemNode[];
}

interface MenuTemplateRow {
  id: string;
  template_id: string;
  name: string;
  slug: string;
  sections: string | { name: string; content: string }[];
}

/** Inspect only native detail targets. External links and unrelated private hub menus keep their existing behavior. */
function nativeEventMenuPath(url: string, site: MenuSite): string | null {
  try {
    const destination = new URL(url, 'https://menu.invalid/');
    if (!['http:', 'https:'].includes(destination.protocol)) return null;
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url.trim())) {
      if (!('generated_hostname' in site)) return null;
      const hosts = [site.custom_domain, site.custom_domain_alt, primaryPublicHost({ ...site, custom_domain: null })]
        .filter((host): host is string => Boolean(host)).flatMap(host => {
          try { return [new URL(`https://${host}`).hostname]; } catch { return []; }
        });
      if (!hosts.includes(destination.hostname)) return null;
    }
    const path = normalizeGatePath(destination.pathname);
    return NATIVE_EVENT_DETAIL_PATH.test(path) ? path : null;
  } catch {
    return null;
  }
}

/** Filter after cache/autofill; never persist a filtered menu or promote children of a hidden native event. */
async function excludePrivateEventItems(items: MenuItemRow[], site: MenuSite, readPaths: () => Promise<string[] | null>): Promise<MenuItemRow[]> {
  const targets = items.map(item => ({ item, path: nativeEventMenuPath(item.url, site) }));
  if (!targets.some(target => target.path !== null)) return items;
  const gatedPaths = await readPaths();
  const hidden = new Set(targets.filter(({ path }) => path !== null && (gatedPaths === null || matchGatedPath(gatedPaths, path) !== null)).map(({ item }) => item.id));
  // A visited set handles even cyclic legacy parent links without changing the public tree builder.
  const children = new Map<string, string[]>();
  for (const item of items) {
    if (!item.parent_id) continue;
    const siblings = children.get(item.parent_id) || [];
    siblings.push(item.id);
    children.set(item.parent_id, siblings);
  }
  for (const id of hidden) for (const child of children.get(id) || []) hidden.add(child);
  return items.filter(item => !hidden.has(item.id));
}

/**
 * Build a nested tree from flat menu item rows.
 */
function buildTree(items: MenuItemRow[]): MenuItemNode[] {
  const map = new Map<string, MenuItemNode>();
  const roots: MenuItemNode[] = [];

  for (const item of items) {
    map.set(item.id, { ...item, children: [] });
  }

  for (const item of items) {
    const node = map.get(item.id)!;
    if (item.parent_id && map.has(item.parent_id)) {
      map.get(item.parent_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

/**
 * Render a menu item tree as a nested <ul>/<li> HTML string.
 * Uses data-alloro-menu attribute for styling hooks.
 */
function renderMenuHtml(nodes: MenuItemNode[], isRoot: boolean): string {
  if (nodes.length === 0) return '';

  const tag = isRoot ? 'ul' : 'ul';
  const cls = isRoot ? ' class="alloro-menu"' : ' class="alloro-submenu"';

  const lis = nodes.map((node) => {
    const hasChildren = node.children.length > 0;
    const targetAttr = node.target !== '_self' ? ` target="${escapeHtml(node.target)}"` : '';
    const link = `<a href="${escapeHtml(node.url)}"${targetAttr}>${escapeHtml(node.label)}</a>`;
    const sub = hasChildren ? renderMenuHtml(node.children, false) : '';
    const liClass = hasChildren ? ' class="has-submenu"' : '';
    return `<li${liClass}>${link}${sub}</li>`;
  });

  return `<${tag}${cls}>${lis.join('')}</${tag}>`;
}

/**
 * Render a single menu item by replacing tokens in an item template.
 * Recurses for {{menu_item.children}}.
 */
function renderMenuItem(node: MenuItemNode, itemTemplate: string): string {
  let result = itemTemplate;
  result = result.split('{{menu_item.label}}').join(escapeHtml(node.label));
  result = result.split('{{menu_item.url}}').join(escapeHtml(node.url));
  result = result.split('{{menu_item.target}}').join(escapeHtml(node.target));

  if (node.children.length > 0) {
    const childrenHtml = `<ul class="nav-submenu">${node.children
      .map((child) => renderMenuItem(child, itemTemplate))
      .join('')}</ul>`;
    result = result.split('{{menu_item.children}}').join(childrenHtml);
  } else {
    result = result.split('{{menu_item.children}}').join('');
  }

  return result;
}

/**
 * Render menu nodes through a menu template's HTML.
 * Handles {{start_menu_loop}} / {{end_menu_loop}} markers.
 */
function renderMenuWithTemplate(nodes: MenuItemNode[], templateHtml: string): string {
  const startMarker = '{{start_menu_loop}}';
  const endMarker = '{{end_menu_loop}}';
  const startIdx = templateHtml.indexOf(startMarker);
  const endIdx = templateHtml.indexOf(endMarker);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = templateHtml.slice(0, startIdx);
    const itemTemplate = templateHtml.slice(startIdx + startMarker.length, endIdx);
    const after = templateHtml.slice(endIdx + endMarker.length);

    const rendered = nodes.map((node) => renderMenuItem(node, itemTemplate)).join('');
    return before + rendered + after;
  }

  // Fallback: no loop markers — render bare HTML
  return renderMenuHtml(nodes, true);
}

/**
 * Fetch menu items by project ID and menu slug, with Redis caching.
 */
async function fetchMenuItems(projectId: string, menuSlug: string): Promise<MenuItemRow[]> {
  const redis = getRedis();
  const cacheKey = siteCacheKey(`menu:${projectId}:${menuSlug}`);

  try {
    const cached = cacheKey ? await redis.get(cacheKey) : null;
    if (cached) return JSON.parse(cached);
  } catch {
    // Cache miss or Redis down — fall through to DB
  }

  const db = getDb();

  const menu = await db('menus')
    .where({ project_id: projectId, slug: menuSlug })
    .first();

  if (!menu) return [];

  // The autofill columns are part of this set: expansion has to know which rows
  // are placeholders BEFORE the tree is built, because a placeholder is replaced
  // by its posts rather than rendered. Drop them from this select and every
  // placeholder silently renders as an empty <a href="">.
  const items: MenuItemRow[] = await db('menu_items')
    .where('menu_id', menu.id)
    .orderBy('order_index', 'asc')
    .select(
      'id',
      'menu_id',
      'parent_id',
      'label',
      'url',
      'target',
      'order_index',
      'item_type',
      'autofill_post_type_id',
      'autofill_order',
      'autofill_limit'
    );

  try {
    if (cacheKey) await redis.set(cacheKey, JSON.stringify(items), 'EX', MENU_TTL);
  } catch {
    // Cache write failure is non-fatal
  }

  return items;
}

/**
 * Fetch a menu template by template ID and slug, with Redis caching.
 */
async function fetchMenuTemplate(templateId: string, slug: string): Promise<MenuTemplateRow | null> {
  const redis = getRedis();
  const cacheKey = templateCacheKey(`mt:${templateId}:${slug}`);

  try {
    const cached = cacheKey ? await redis.get(cacheKey) : null;
    if (cached) return JSON.parse(cached);
  } catch {
    // Cache miss or Redis down — fall through to DB
  }

  const db = getDb();

  const mt = await db('menu_templates')
    .where({ template_id: templateId, slug })
    .first();

  if (!mt) return null;

  try {
    if (cacheKey) await redis.set(cacheKey, JSON.stringify(mt), 'EX', MENU_TTL);
  } catch {
    // Cache write failure is non-fatal
  }

  return mt;
}

/**
 * Resolve all {{ menu id='slug' }} shortcodes in the given HTML.
 * When a template attribute is present and a matching menu template exists,
 * renders through the template. Otherwise falls back to bare HTML.
 */
export async function resolveMenus(
  html: string,
  siteOrProjectId: MenuSite | string,
  templateId?: string
): Promise<string> {
  if (!hasMenuShortcodes(html)) {
    return html;
  }

  // The project (it carries the members switch, for auto-filled post lists) or just its id.
  const site = typeof siteOrProjectId === 'string' ? toPostGateSite(siteOrProjectId) : siteOrProjectId;
  const projectId = site.id;

  const shortcodes = parseMenuShortcodes(html);
  if (shortcodes.length === 0) {
    return html;
  }

  let result = html;
  let gatedPaths: Promise<string[] | null> | undefined;
  const readPaths = (): Promise<string[] | null> => gatedPaths ??= listGatedPaths(site).catch(() => {
    console.warn('[menus] page access unavailable; hiding native event detail links', { projectId });
    return null;
  });

  for (const shortcode of shortcodes) {
    const cachedItems = await fetchMenuItems(projectId, shortcode.id);

    // Expansion runs AFTER the cache read, so what MENU_TTL holds is the
    // placeholder, not the posts it resolves to. A doctor published a minute ago
    // therefore appears on the next render rather than waiting out a five-minute
    // menu window — which is the whole point of the feature.
    const expanded = await expandAutofillItems(site, cachedItems);
    const items = await excludePrivateEventItems(expanded, site, readPaths);

    if (items.length === 0) {
      // No items or menu not found — render as nav with empty state
      result = result.replace(shortcode.raw, () => `<nav data-menu="${escapeHtml(shortcode.id)}"></nav>`);
      continue;
    }

    const tree = buildTree(items);

    // Check for menu template
    if (shortcode.template && templateId) {
      const mt = await fetchMenuTemplate(templateId, shortcode.template);
      if (mt) {
        const sections = typeof mt.sections === 'string' ? JSON.parse(mt.sections) : mt.sections;
        const templateHtml = Array.isArray(sections)
          ? sections.map((s: { content: string }) => s.content).join('\n')
          : '';

        if (templateHtml) {
          const rendered = renderMenuWithTemplate(tree, templateHtml);
          result = result.replace(shortcode.raw, () => rendered);
          continue;
        }
      }
    }

    // Fallback: bare HTML rendering
    const menuHtml = `<nav data-menu="${escapeHtml(shortcode.id)}">${renderMenuHtml(tree, true)}</nav>`;
    result = result.replace(shortcode.raw, () => menuHtml);
  }

  return result;
}
