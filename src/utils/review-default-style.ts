import type { Page } from '../types';
import { readSiteStyles } from './module-look';
import {
  contrastRatio,
  MIN_TEXT_CONTRAST,
  parseColor,
  readableOnPrimary,
  siteColorsFromLayer,
} from './readable-on-primary';
import { normalizeSections } from './renderer';

const REVIEW_PATH = '/review';
const REVIEW_KIND = 'review';
const REVIEW_ROOT = 'section[data-section-kind="review"][data-review-page]';
const STYLE_ATTRIBUTE = 'data-alloro-review-default';
const PAPER = '#F7F5EF';
const INK = '#142D3B';
const WHITE = '#FFFFFF';
const BUTTON_EDGE_CONTRAST = 3;

const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const KEYSTONE_LAYER = /<style\s[^>]*\bdata-keystone-layer=["'][^"']*["'][^>]*>([\s\S]*?)<\/style>/i;
const SECTION_ROOT = /^\s*(?:<!--[\s\S]*?-->\s*)*(<section(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)/i;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g;
const REVIEW_SELECTOR = /\[\s*data-review-(?:page|link-base|button|location)\s*[\]~|^$*=]/i;

function managedReviewRoot(sections: unknown): string | undefined {
  for (const section of normalizeSections(sections)) {
    if (section.name !== REVIEW_KIND || typeof section.content !== 'string') continue;
    const root = SECTION_ROOT.exec(section.content)?.[1];
    if (!root) continue;
    const attributes = new Map<string, string>();
    for (const [, name, doubleQuoted, singleQuoted, unquoted] of root.slice('<section'.length, -1).matchAll(ATTRIBUTE)) {
      const key = name.toLowerCase();
      if (!attributes.has(key)) attributes.set(key, doubleQuoted ?? singleQuoted ?? unquoted ?? '');
    }
    if (
      attributes.get('data-section-kind') === REVIEW_KIND &&
      attributes.has('data-review-page') &&
      attributes.get('data-alloro-hidden') !== 'true'
    ) return root;
  }
  return undefined;
}

function hasReviewStyle(html: string, root: string): boolean {
  const site = readSiteStyles(html);
  const ownCss = site.ownCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const rootClasses = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(root);
  const reviewClasses = (rootClasses?.[1] ?? rootClasses?.[2] ?? '').split(/\s+/);
  return site.styles(root) || REVIEW_SELECTOR.test(ownCss) || reviewClasses.some(
    (name) => /-section-review$/.test(name) && site.classes.has(name)
  );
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
  return `<style ${STYLE_ATTRIBUTE}>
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
</style>`;
}

/** Add the default to a resolved managed review page without changing the saved section or its chrome. */
export function withReviewDefaultStyle(
  html: string,
  page: Pick<Page, 'path' | 'sections'>,
  projectPrimary: string | null,
): string {
  if (page.path !== REVIEW_PATH || html.includes(`<style ${STYLE_ATTRIBUTE}>`)) return html;
  const root = managedReviewRoot(page.sections);
  if (!root || hasReviewStyle(html, root)) return html;
  const style = reviewStyles(buttonColors(html, projectPrimary));
  return HEAD_OPEN.test(html) ? html.replace(HEAD_OPEN, (head) => head + style) : style + html;
}
