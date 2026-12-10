import type { Section } from '../types';
import { readSiteStyles, type SiteStyles } from './module-look';
import {
  contrastRatio,
  MIN_TEXT_CONTRAST,
  parseColor,
  readableOnPrimary,
  siteColorsFromLayer,
} from './readable-on-primary';

const REVIEW_PATH = '/review';
const REVIEW_KIND = 'review';
const ROOT_ATTRIBUTE = 'data-alloro-review-default-root';
const REVIEW_ROOT = `section[${ROOT_ATTRIBUTE}][data-section-kind="review"][data-review-page]`;
const STYLE_ATTRIBUTE = 'data-alloro-review-default';
const PAPER = '#F7F5EF';
const INK = '#142D3B';
const WHITE = '#FFFFFF';
const BUTTON_EDGE_CONTRAST = 3;

const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const KEYSTONE_LAYER = /<style\s[^>]*\bdata-keystone-layer=["'][^"']*["'][^>]*>([\s\S]*?)<\/style>/i;
const SECTION_ROOT = /^\s*(?:<!--[\s\S]*?-->\s*)*(<section(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)/i;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g;
const STYLE_BLOCK = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;
const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;
const LINK_TAG = /<link\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const REVIEW_SELECTOR = /\[\s*data-review-(?:page|link-base|button|location)\s*[\]~|^$*=]/i;

function tagAttributes(tag: string, start: number): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of tag.slice(start, -1).matchAll(ATTRIBUTE)) {
    const key = name.toLowerCase();
    if (!attributes.has(key)) attributes.set(key, doubleQuoted ?? singleQuoted ?? unquoted ?? '');
  }
  return attributes;
}

function managedReviewRoot(section: Section): string | undefined {
  if (section.name !== REVIEW_KIND || typeof section.content !== 'string') return;
  const root = SECTION_ROOT.exec(section.content)?.[1];
  if (!root) return;
  const attributes = tagAttributes(root, '<section'.length);
  if (
    attributes.get('data-section-kind') === REVIEW_KIND &&
    attributes.has('data-review-page') &&
    attributes.get('data-alloro-hidden') !== 'true'
  ) return root;
}

export interface ManagedReviewRender {
  sections: Section[];
  root: string;
  markedRoot: string;
}

/** Mark the qualifying stored section while its name and root are still associated. */
export function markManagedReviewSection(path: string, sections: Section[]): ManagedReviewRender | undefined {
  if (path !== REVIEW_PATH) return;
  for (const [index, section] of sections.entries()) {
    const root = managedReviewRoot(section);
    if (!root) continue;
    const markedRoot = root.replace(/^<section/i, (tag) => `${tag} ${ROOT_ATTRIBUTE}`);
    const markedSections = sections.slice();
    markedSections[index] = { ...section, content: section.content.replace(root, () => markedRoot) };
    return { sections: markedSections, root, markedRoot };
  }
}

function hasReviewStyle(site: SiteStyles, root: string): boolean {
  const reviewClasses = tagAttributes(root, '<section'.length).get('class')?.split(/\s+/) ?? [];
  return site.styles(root) || REVIEW_SELECTOR.test(site.ownCss) || reviewClasses.some(
    (name) => /-section-review$/.test(name) && site.classes.has(name)
  );
}

/** A linked author sheet is opaque to the renderer. Give its rules priority even inside a cascade layer. */
function hasLinkedStyle(html: string, ownCss: string): boolean {
  for (const [tag] of html.matchAll(LINK_TAG)) {
    const attrs = tagAttributes(tag, '<link'.length);
    if (!attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) continue;
    const href = attrs.get('href') ?? '';
    // Font imports define available faces and do not style the review controls.
    if (href && !/^(?:https:)?\/\/fonts\.googleapis\.com\/css2?(?:[?#]|$)/i.test(href)) return true;
  }
  return /@import\b/i.test(ownCss);
}

function buttonColors(html: string, projectPrimary: string | null): { fill: string; label: string; edge: string } {
  const site = siteColorsFromLayer(KEYSTONE_LAYER.exec(html)?.[1] ?? '');
  const primary = parseColor(site.primary ?? projectPrimary ?? undefined);
  const fallback = { fill: INK, label: WHITE, edge: 'transparent' };
  if (!primary) return fallback;

  const fill = `rgb(${primary.r} ${primary.g} ${primary.b})`;
  const readable = readableOnPrimary({ ...site, primary: fill }) ?? site.onPrimary ?? WHITE;
  const foreground = parseColor(readable);
  if (!foreground || contrastRatio(primary, foreground) < MIN_TEXT_CONTRAST) return fallback;
  const label = `rgb(${foreground.r} ${foreground.g} ${foreground.b})`;
  const paper = parseColor(PAPER)!;
  const edge = contrastRatio(primary, paper) >= BUTTON_EDGE_CONTRAST ? 'transparent' : label;
  return { fill, label, edge };
}

function reviewStyles({ fill, label, edge }: ReturnType<typeof buttonColors>): string {
  const column = `${REVIEW_ROOT} > :where(.container)`;
  const content = `${column} > :where(.grid)`;
  const actions = `${content} > :where(.grid)`;
  const action = `${actions} > :where(a[data-review-button]:not([hidden]))`;
  return `
${REVIEW_ROOT} {
  box-sizing: border-box;
  padding: clamp(48px, 6vw, 80px) 20px;
  background: ${PAPER};
  color: ${INK};
  font-family: var(--font-body, inherit);
  text-align: left;
}
${column} {
  box-sizing: border-box; width: 100%; max-width: 44rem; min-width: 0;
  margin-inline: auto; padding: 0;
}
${content}, ${actions} { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
${actions} { gap: 12px; margin-top: 8px; }
${content} > :where(h1) {
  margin: 0; color: inherit; font-size: clamp(32px, 4vw, 48px); line-height: 1.15;
  overflow-wrap: anywhere;
}
:where(${content}) > h1 { font-family: var(--font-heading, var(--font-display, Georgia, serif)); }
${content} > :where(p) {
  margin: 0; color: inherit; font-size: clamp(16px, 2vw, 18px); line-height: 1.55;
  overflow-wrap: anywhere;
}
${action} {
  box-sizing: border-box; display: flex; align-items: center; justify-content: center;
  justify-self: stretch; min-width: 0; max-width: 100%; min-height: 44px; padding: 10px 16px;
  border: 1px solid ${edge}; border-radius: 0;
  background: ${fill}; color: ${label};
  font: inherit; font-weight: 600; line-height: 1.4; text-align: center;
  white-space: normal; overflow-wrap: anywhere; text-decoration: none;
}
${action}:hover { background: ${fill}; color: ${label}; text-decoration: underline; }
${action}:focus-visible { outline: 3px solid ${INK}; outline-offset: 3px; background: ${fill}; color: ${label}; }
@media (min-width: 48rem) {
  ${REVIEW_ROOT} { padding-inline: 32px; }
  ${action} { justify-self: start; }
}
`;
}

/** Add the default only to the marked section, and leave custom inline review styles alone. */
export function withReviewDefaultStyle(
  html: string,
  review: ManagedReviewRender,
  projectPrimary: string | null,
): string {
  if (!html.includes(review.markedRoot) || html.includes(`<style ${STYLE_ATTRIBUTE}>`)) return html;
  const site = readSiteStyles(html.replace(STYLE_BLOCK, (_block, open, css, close) => open + css.replace(CSS_COMMENT, '') + close));
  if (hasReviewStyle(site, review.root)) return html.replace(review.markedRoot, () => review.root);
  const css = reviewStyles(buttonColors(html, projectPrimary));
  const style = `<style ${STYLE_ATTRIBUTE}>${hasLinkedStyle(html, site.ownCss) ? `@layer alloro-review-default {${css}}` : css}</style>`;
  return HEAD_OPEN.test(html) ? html.replace(HEAD_OPEN, (head) => head + style) : style + html;
}
