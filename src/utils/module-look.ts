/**
 * Module pages take the site's look on a Keystone site (getAlloro/alloro plans/12022026-module-look, T1).
 *
 * The pages a feature switch creates (Store, Bookings, Events, Donations, Campaigns, Review, Members, Courses) are
 * published as one managed section each. On a site that carries the Keystone layer, this marks every such section
 * `data-alloro-module-look` and adds one derived stylesheet right after the layer (module-look-css.ts), so the section
 * takes the site's colours, fonts and controls while the site's own layout keeps winning.
 *
 * ⛔ A MARK, NOT A WRAPPER. Sites' own look patches reach module sections through siblings and children
 * (`.book-detail ~ [data-section-kind="store-product"]` on a live site, 2026-12-02); a wrapping element broke them.
 * Only the opening tag changes.
 *
 * ⛔ A SITE THAT ALREADY STYLES A MODULE KEEPS IT. Three live sites patch their own store pages in their own CSS
 * (`[data-section-kind="store"] [data-store-product].card{…}`, 2026-12-02). Gap-filling around such a patch broke it
 * (a template card padding the site's flush product tiles), so a section whose kind (or root class) the site's own
 * stylesheets already name is not marked at all; so is any Store page of a site that patches the Store section by its
 * own attributes (`[data-store]`). Linked stylesheets can't be read at serve time and don't count.
 *
 * ⛔ THE SITE'S OWN VARIABLES WIN. Template tokens share names with sites' own (`--fs-h2` on a live site): set on the
 * section, they shrank the site's own headings there (52 → 35 px, 2026-12-02). The sheet sets no custom property the
 * site's CSS sets.
 *
 * ⛔ SERVE TIME ONLY. No page, header or snippet row is written; the editor never sees this. A page without the
 * Keystone layer (a v2 template site, a legacy site) and a page with no module section come back unchanged, byte for
 * byte. A page that already carries the derived style is returned as it is, so the transform can run twice.
 *
 * ⛔ A LAYER IT CAN'T READ LEAVES THE PAGE ALONE. Unbalanced CSS is logged once per layer and the page is served as
 * it was: never a page with marks and no stylesheet.
 *
 * Pure apart from a small memo of derived CSS per layer hash. Analog: utils/members-default-style.ts.
 */

import { createHash } from 'crypto';
import { siteColumnCss } from './module-look-column';
import { deriveModuleCss, MARK, MODULE_LOOK_ATTRIBUTE, neutralTokenCss } from './module-look-css';
import { readableOnPrimary, siteColorsFromLayer, siteTokenDeclarations } from './readable-on-primary';

/**
 * The `data-section-kind` of every section a module publisher writes (getAlloro/alloro
 * src/website-templates/v2/shared: storeSection, productPage, bookingSection, eventSection, donationSection,
 * donationListSection, contract/sectionKinds for campaigns; review-requests/reviewPageMarkup).
 */
export const MODULE_SECTION_KINDS: ReadonlySet<string> = new Set([
  'store', 'store-product', 'store-thank-you',
  'booking',
  'events', 'event', 'event-thanks',
  'donation', 'donation-list', 'donation-thank-you',
  'campaign', 'campaign-list', 'campaign-thank-you', 'campaign-meter',
  'review',
]);

/** Root classes of the Members and Courses sections (app: service.members-pages.ts, service.courses-pages.ts). */
export const MODULE_ROOT_CLASSES: ReadonlySet<string> = new Set(['alloro-members', 'alloro-courses']);

const LAYER_STYLE = /<style\b[^>]*\bdata-keystone-layer=["'][^"']*["'][^>]*>([\s\S]*?)<\/style>/i;
const CONTENT_HASH = /\bdata-content-hash=["']([^"']+)["']/i;
/** A ported shell: the site's stylesheet sits in a cascade layer (app: config/siteShell.ts styleMarkerAttr). */
const SITE_SHELL_STYLE = /<style\b[^>]*\bdata-alloro-site-shell\b/i;
const SECTION_OPEN = /<section\b[^>]*>/gi;
const SECTION_KIND = /\bdata-section-kind=["']([a-z0-9-]+)["']/i;
const CLASS_LIST = /\bclass=["']([^"']*)["']/i;
const STYLE_BLOCK = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
/** Style blocks that are Alloro's own, not the site's: the Keystone layer, the Members fallback, this sheet. */
const OWN_STYLE = /\bdata-(?:keystone-layer|alloro-members-default|alloro-community-default|alloro-module-look|alloro-review-default)\b/i;
const KIND_SELECTOR = /\[\s*data-section-kind\s*([~|^$*]?)=\s*["']?([a-z0-9-]+)["']?\s*(?:i\s*)?\]/gi;
const ROOT_CLASS_SELECTOR = /\.(alloro-members|alloro-courses)(?![\w-])/g;
/**
 * The Store section's own attributes (app: storeSection.ts). A site that patches its shop by them
 * (`section[data-store] .h2`, `[data-store-products] article.card h3`, a live site 2026-12-03) styles the whole Store
 * family. Not `[data-store-header-cart]`: that is the header cart, not the section.
 */
const STORE_ATTRIBUTE_SELECTOR = /\[\s*data-store(?:-products?)?\s*[\]~|^$*=]/;
/** Compiled Tailwind: its `.container` is the utility (width + max-width, no inset), not the site's own. */
const GENERATED_STYLE = /\bdata-tailwind-compiled\b/i;
/** A rule on `.container` (alone or as the last compound) that insets it: side padding, or a width narrower than the page. */
const CONTAINER_INSET = /(?:^|[\s,>}])\.container\s*(?:,[^{}]*)?\{[^{}]*(?:padding(?:-inline|-left|-right)?\s*:|(?:^|[\s;{])width\s*:\s*(?:min|calc|clamp)\()/;
/** A class name in a selector (`.btn--primary`); a number like `.5rem` doesn't start with a letter. */
const CLASS_NAME = /\.(-?[A-Za-z_][\w-]*)/g;
/** A custom property being set (`--fs-h2:`), not read (`var(--fs-h2)`). */
const CUSTOM_PROPERTY_SET = /(?<![\w(,-])(--[A-Za-z0-9_-]+)\s*:/g;

/** Derived CSS per layer hash and shell kind. Small: one entry per site's layer version. */
const derivedCache = new Map<string, string | null>();
const DERIVED_CACHE_LIMIT = 500;
const warnedLayers = new Set<string>();

/** One `[data-section-kind…]` test from a site's CSS. */
interface KindTest { op: string; value: string }

function kindMatches({ op, value }: KindTest, kind: string): boolean {
  if (op === '^') return kind.startsWith(value);
  if (op === '$') return kind.endsWith(value);
  if (op === '*') return kind.includes(value);
  if (op === '|') return kind === value || kind.startsWith(`${value}-`);
  return kind === value;
}

/** What the site's own inline stylesheets on this page already say. */
export interface SiteStyles {
  /** True when the site's CSS names the section: its module kind through any `[data-section-kind]` test, or its root class. */
  styles: (tag: string) => boolean;
  /** Custom properties the site's CSS sets (`--fs-h2`): the module sheet never sets them, so the site's values reach in. */
  customProperties: ReadonlySet<string>;
  /** The site's own CSS insets `.container` (padding or a narrowed width), so the section needs no side gutter of ours. */
  insetsContainer: boolean;
  /** Every class the site's CSS names (a filled control with one of them keeps the site's own text colour). */
  classes: ReadonlySet<string>;
  /** The site's own hand-written CSS (no compiled utilities), where its column is looked for. */
  ownCss: string;
}

export function readSiteStyles(html: string): SiteStyles {
  const kinds: KindTest[] = [];
  const roots = new Set<string>();
  const customProperties = new Set<string>();
  const classes = new Set<string>();
  let insetsContainer = false;
  let ownCss = '';
  for (const [, attrs, css] of html.matchAll(STYLE_BLOCK)) {
    if (OWN_STYLE.test(attrs)) continue;
    for (const [, name] of css.matchAll(CLASS_NAME)) classes.add(name);
    if (!GENERATED_STYLE.test(attrs)) {
      ownCss += css;
      if (!insetsContainer) insetsContainer = CONTAINER_INSET.test(css);
    }
    for (const [, op, value] of css.matchAll(KIND_SELECTOR)) kinds.push({ op, value: value.toLowerCase() });
    for (const [, name] of css.matchAll(ROOT_CLASS_SELECTOR)) roots.add(name);
    if (STORE_ATTRIBUTE_SELECTOR.test(css)) kinds.push({ op: '^', value: 'store' });
    for (const [, name] of css.matchAll(CUSTOM_PROPERTY_SET)) customProperties.add(name);
  }
  const styles = (tag: string): boolean => {
    const kind = SECTION_KIND.exec(tag)?.[1].toLowerCase();
    if (kind) return kinds.some((test) => kindMatches(test, kind));
    const classes = CLASS_LIST.exec(tag)?.[1].split(/\s+/) ?? [];
    return classes.some((name) => roots.has(name));
  };
  return { styles, customProperties, insetsContainer, classes, ownCss };
}

/** True for the opening tag of a section a module publisher wrote. */
export function isModuleSectionTag(tag: string): boolean {
  const kind = SECTION_KIND.exec(tag);
  if (kind) return MODULE_SECTION_KINDS.has(kind[1].toLowerCase());
  const classes = CLASS_LIST.exec(tag);
  return !!classes && classes[1].split(/\s+/).some((name) => MODULE_ROOT_CLASSES.has(name));
}

/**
 * The page with the opening tag of every module section the site doesn't already style marked, or null when there is
 * none.
 */
export function markModuleSections(html: string, site: SiteStyles = readSiteStyles(html)): string | null {
  let marked = 0;
  const out = html.replace(SECTION_OPEN, (tag) => {
    if (!isModuleSectionTag(tag) || tag.includes(MODULE_LOOK_ATTRIBUTE) || site.styles(tag)) return tag;
    marked += 1;
    return `<section ${MODULE_LOOK_ATTRIBUTE}${tag.slice('<section'.length)}`;
  });
  return marked === 0 ? null : out;
}

/**
 * The derived CSS for one layer and the custom properties the site sets, memoized by the layer's content hash (the CSS
 * text when it has none).
 */
function moduleCssFor(layerCss: string, layerTag: string, isLayeredSite: boolean, site: SiteStyles, columnCss: string): string | null {
  const facts = [[...site.customProperties].sort().join(','), [...site.classes].sort().join(','), columnCss].join('|');
  const shape = `${isLayeredSite ? 'L' : 'U'}${site.insetsContainer ? 'I' : 'G'}`;
  const key = `${shape}:${CONTENT_HASH.exec(layerTag)?.[1] ?? layerCss}:${createHash('sha1').update(facts).digest('hex')}`;
  if (derivedCache.has(key)) return derivedCache.get(key) ?? null;
  const onPrimary = readableOnPrimary(siteColorsFromLayer(layerCss));
  const css = deriveModuleCss(layerCss, {
    isLayeredSite,
    rootDeclarations: neutralTokenCss(siteTokenDeclarations(layerCss)) + (onPrimary ? `--color-on-primary:${onPrimary};` : ''),
    siteProperties: site.customProperties,
    siteInsetsContainer: site.insetsContainer,
    siteClasses: site.classes,
    columnCss,
  });
  if (derivedCache.size >= DERIVED_CACHE_LIMIT) derivedCache.clear();
  derivedCache.set(key, css);
  return css;
}

function warnOnce(key: string, error: unknown): void {
  if (warnedLayers.has(key)) return;
  warnedLayers.add(key);
  console.warn('[module-look] Left a page unchanged; its Keystone layer could not be read:', error);
}

/**
 * The page with its module sections marked and the module stylesheet added after the Keystone layer. Any other
 * page, and any page this can't read, comes back unchanged.
 */
export function withModuleLook(html: string): string {
  const layer = LAYER_STYLE.exec(html);
  if (!layer || html.includes(`<style ${MODULE_LOOK_ATTRIBUTE}`)) return html;
  const layerTag = layer[0].slice(0, layer[0].indexOf('>') + 1);
  try {
    const site = readSiteStyles(html);
    const marked = markModuleSections(html, site);
    if (marked === null) return html;
    const columnCss = siteColumnCss(html, site.ownCss, `:where(${MARK} .container)`, site.insetsContainer);
    const css = moduleCssFor(layer[1], layerTag, SITE_SHELL_STYLE.test(html), site, columnCss);
    if (!css) return html;
    const at = marked.indexOf(layer[0]) + layer[0].length;
    return `${marked.slice(0, at)}<style ${MODULE_LOOK_ATTRIBUTE}>${css}</style>${marked.slice(at)}`;
  } catch (error) {
    warnOnce(layerTag, error);
    return html;
  }
}
