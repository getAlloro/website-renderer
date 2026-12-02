/**
 * The site's own content column, for module containers (getAlloro/alloro plans/12022026-module-look, Rev 4).
 *
 * A module section is written with the template's `.container` (1280 px). A site that names its column something else
 * (`.wrap`, `.gx-wrap`) gave module content an edge 98–150 px left of its own pages at 1440 (Tester, 2026-12-03). The
 * header carries that column on almost every site, so the box rules of the first header wrapper class that sets a
 * width are copied onto the module's `.container`, weightless, at every width the site sets them.
 *
 * ⛔ ONLY WHERE NOTHING ELSE INSETS. A site whose own CSS insets `.container`, or pads its sections at the sides,
 * already lines modules up (live sites, 2026-12-02): copying a column there would inset the content twice. Those
 * sites get nothing from here.
 *
 * ⛔ UNLAYERED. module-look-css.ts places these rules outside the site's `components` layer: compiled Tailwind's
 * `.container` width and max-width sit in `@layer utilities`, which beats anything in `components` (prod diff round 4).
 *
 * ⛔ BOX RULES ONLY. Width, max-width, side margins, side padding and box-sizing; never display, flex, gap or colour
 * (a header wrapper is often also the header's flex row).
 *
 * Walks into @media, @supports, @container and @layer blocks.
 *
 * Pure. Same balanced block walk as module-look-css.ts.
 */

import { blockEnd } from './module-look-css';

const HEADER_OPEN = /<header\b[^>]*>/i;
const HEADER_SCAN_CHARS = 2000;
const CLASS_ATTR = /\bclass=["']([^"']*)["']/gi;
const GROUPING_AT_RULE = /^\s*@(?:media|supports|container)\b/;
/** A cascade layer block: a ported shell keeps all its CSS in `@layer components {}` (Tester, round 3). Walked into and
 * flattened; the module sheet already sits in the site's `components` layer on a ported shell. */
const LAYER_BLOCK = /^\s*@layer\b/;
/** Box properties a column sets. `width` only as a narrowed width; `margin`/`padding` shorthands are split below. */
const COLUMN_PROPERTY = /^(?:max-width|margin-inline|margin-left|margin-right|padding-inline|padding-left|padding-right|box-sizing)$/;
const NARROWED_WIDTH = /^(?:min|calc|clamp)\(/;
/** A site that pads its own sections at the sides, also first in a block (`@layer components{section{…}}`). */
const SECTION_SIDE_PADDING = /(?:^|[{}\s,;])(?:section|\.section)\s*\{[^{}]*padding(?:-inline|-left|-right)?\s*:/;

/** The classes on the header and its first wrappers, in document order. */
export function headerClasses(html: string): string[] {
  const open = HEADER_OPEN.exec(html);
  if (!open) return [];
  const scan = html.slice(open.index, open.index + HEADER_SCAN_CHARS);
  return [...scan.matchAll(CLASS_ATTR)].flatMap(([, list]) => list.split(/\s+/).filter(Boolean));
}

function splitWords(value: string): string[] {
  const words: string[] = [];
  let depth = 0;
  let word = '';
  for (const ch of value.trim()) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ' ' && depth === 0) { if (word) words.push(word); word = ''; } else word += ch;
  }
  if (word) words.push(word);
  return words;
}

/** The column declarations of one rule body ("" when it sets none). */
export function columnDeclarations(body: string): string {
  const out: string[] = [];
  for (const part of body.split(';')) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (!value) continue;
    if (COLUMN_PROPERTY.test(name)) out.push(`${name}:${value}`);
    else if (name === 'width' && NARROWED_WIDTH.test(value)) out.push(`width:${value}`);
    else if (name === 'margin' || name === 'padding') {
      const [top, right = top, , left = right] = splitWords(value);
      if (name === 'padding' || right === 'auto' || left === 'auto') out.push(`${name}-inline:${left} ${right}`);
    }
  }
  return out.join(';');
}

/** The rules on exactly `.name`, at any depth inside @media, rewritten onto `target`; "" when there are none. */
export function columnRulesFor(css: string, name: string, target: string): string {
  const own = new RegExp(`^\\.${name.replace(/[^\w-]/g, '\\$&')}$`);
  let out = '';
  let cursor = 0;
  while (cursor < css.length) {
    const open = css.indexOf('{', cursor);
    if (open === -1) break;
    const end = blockEnd(css, open);
    if (end === -1) return '';
    const raw = css.slice(cursor, open).replace(/\/\*[\s\S]*?\*\//g, '');
    // Statements before the block (`@layer theme, base, components;`, `@import …;`) are not part of its prelude.
    const prelude = raw.slice(raw.lastIndexOf(';') + 1);
    const body = css.slice(open + 1, end - 1);
    if (LAYER_BLOCK.test(prelude)) {
      out += columnRulesFor(body, name, target);
    } else if (GROUPING_AT_RULE.test(prelude)) {
      const inner = columnRulesFor(body, name, target);
      if (inner) out += `${prelude.trim()}{${inner}}`;
    } else if (prelude.split(',').some((selector) => own.test(selector.trim()))) {
      const declarations = columnDeclarations(body);
      if (declarations) out += `${target}{${declarations}}`;
    }
    cursor = end;
  }
  return out;
}

/**
 * The site's column as rules on `target`, or "" when the site insets its own container or sections, or its header
 * names no column.
 */
export function siteColumnCss(html: string, siteCss: string, target: string, insetsContainer: boolean): string {
  if (insetsContainer || SECTION_SIDE_PADDING.test(siteCss)) return '';
  for (const name of headerClasses(html)) {
    const rules = columnRulesFor(siteCss, name, target);
    // A width declaration, not a `(max-width: …)` media condition around side padding only.
    if (/[{;](?:max-)?width:/.test(rules)) return rules;
  }
  return '';
}
