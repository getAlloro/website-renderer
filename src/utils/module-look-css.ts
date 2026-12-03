/**
 * The stylesheet that gives a module section the site's look (getAlloro/alloro plans/12022026-module-look, T1).
 *
 * A Keystone site (ported shell or generated) carries one `<style data-keystone-layer>`: the v2 semantic classes,
 * compiled utilities and the site's own tokens (colours, fonts), fenced in `@scope ([data-keystone]) { … }`. The
 * sections a feature switch adds (store, booking, events …) are written in that same vocabulary, but no publisher
 * marks them, so they sat outside the fence: no site colour, browser-default buttons.
 *
 * ⛔ NOT THE LAYER ITSELF. Marking a module `data-keystone` lets the unlayered layer beat the site's own CSS, which on
 * a ported shell sits in `@layer components`: content moved from the site's edge (86 → 48 px on a live site) and
 * headings shrank (72 → 35 px), measured in Chromium on 2026-12-02. So this derives a second sheet from the layer's
 * text, tied to the module marker on the section itself (`[data-alloro-module-look] .card`, not `@scope`, so no scope
 * proximity: a module runtime's own fallback look of equal weight still wins on order):
 * - in the site's own `components` layer when the page has a ported shell, unlayered otherwise, so it competes with
 *   the site's CSS on specificity instead of overriding all of it;
 * - the template's type scale is left out: a rule whose element is `.display`, `.h1`–`.h4`, `.lead`, `.body`, `.small` or
 *   `.eyebrow` is dropped, so module text keeps the site's own sizes and spacing (the template's `.small` shrank a live
 *   shop's descriptions, 2026-12-02);
 * - EVERY selector is wrapped in `:where()`, so it weighs nothing: any site rule that reaches the element wins, even a
 *   bare `button {…}`, and the layer's value only fills what the site leaves unset (the booking chips that showed as
 *   browser-default buttons, the donation choices, the campaign meter). A weighted rule restyled a site's own
 *   uppercase `.btn` on a live product page (2026-12-02). Layout, width and shape stay the site's (Q1 a);
 * - the template's own colours and fonts never show: any palette colour or font the site's tokens don't name is reset
 *   to the site's (inherited text, a transparent background, lines drawn from the text colour);
 * - the layer's base rule (text colour and body font on the root) is dropped, so text inherits the site's body;
 * - no custom property the site's own CSS sets is set here, so the site's `--fs-h2` or `--radius` reach the section;
 * - when the site's own CSS already insets its `.container` (side padding, or a width narrower than the page), the
 *   template's side gutter on `.section` is left out: on top of the site's inset it narrowed a live event page's column
 *   by 20 px a side at 390 (Super Dave, 2026-12-03). A site that doesn't inset its container keeps the gutter (a
 *   thank-you page whose text touched the screen edge), and a site's own section padding still wins over it;
 * - corners are the site's (Q1 a): no `border-radius` and no `--radius*` token is set;
 * - a filled control whose class the site's CSS doesn't name gets its text colour again at a link rule's weight, so a
 *   site's `a{color}` can't paint the label in the fill's colour;
 * - on a ported shell, an outline link button (an `a` reached by a rule with no fill that sets a text and a border
 *   colour) draws its border from its own text colour, at a bare link's weight: the site's `a{color}` keeps the label,
 *   and the edge follows it instead of the button colour (one colour, matching the site's links; Super Dave, 2026-12-03);
 * - a pseudo-element goes after `:where()`, which takes none;
 * - the site's own column (module-look-column.ts) replaces the template's 1280 px container where the site has one;
 * - one rule of its own: the booking calendar, alone in its card on a wide screen, is capped at 30rem and left-aligned
 *   (Super Dave, 2026-12-03); once a day's times come in beside it, the card keeps its full width;
 * - a selector with one compound also gets a twin that matches the marked section itself (`.section` padding), as
 *   the app's keystoneLayerRootMatch.ts does for blocks; block-root twins (`[data-alloro-template-block]`) are dropped.
 *
 * Pure. Analog: the app's keystoneLayerRootMatch.ts (the same balanced block walk and selector rewrite).
 */

/** The marker the renderer adds to each module section's root. */
export const MODULE_LOOK_ATTRIBUTE = 'data-alloro-module-look';

/** The cascade layer a ported shell keeps the site's own stylesheet in (app: generatedShellTransform.ts). */
export const SITE_SHELL_LAYER = 'components';

/**
 * The template's text sizes: text in these classes keeps the site's own size and spacing. Headings (`.display`,
 * `.h1`–`.h4`) stay in: weightless, they only reach a heading the site's own `h1`/`h2` rules don't (a site that styles
 * headings by its own class showed module headings as 16 px body text, Tester 2026-12-03).
 */
const TYPE_SCALE_CLASSES: ReadonlySet<string> = new Set(['lead', 'body', 'small', 'eyebrow']);

/** A selector that only reaches a template or saved block's root. */
const BLOCK_ROOT_ONLY = /data-alloro-(?:template|saved)-block/;
/** The layer's container rules need a `.site-v2` ancestor; inside a marked section, the section stands in for it. */
const TEMPLATE_ANCESTOR = /^\.site-v2(?=\s)/;
/** At-rules whose body holds style rules to rewrite. */
const GROUPING_AT_RULE = /^\s*@(?:media|supports|container)\b/;
const LAYER_SCOPE_OPEN = /@scope\s*\(\s*\[data-keystone\]\s*\)\s*\{/;
const BASE_RULE_PROPERTIES = /^\s*(?:color|font-family)\s*:/;
const COMMENT = /\/\*[\s\S]*?\*\//g;
const COMBINATOR: ReadonlySet<string> = new Set([' ', '>', '+', '~']);
/** Added to a one-compound selector so it also matches the marked section; inside `:where()`, so it weighs nothing. */
const ROOT_TEST = ':where(:scope)';

/** Index just past the `}` that closes the block opened at `open`, or -1. Quotes and comments are skipped. */
export function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const close = css.indexOf(ch, i + 1);
      if (close === -1) return -1;
      i = close;
    } else if (ch === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close === -1) return -1;
      i = close + 1;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Splits on a separator at the top level only (outside (), [] and quotes). */
function splitTopLevel(text: string, isSeparator: (ch: string) => boolean): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (depth === 0 && isSeparator(ch)) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

/** True when the selector's element (its last compound) starts with a type-scale class (`.h2`, `.section .small`). */
export function isTypeScaleSelector(selector: string): boolean {
  const compounds = splitTopLevel(selector, (ch) => COMBINATOR.has(ch)).map((part) => part.trim()).filter(Boolean);
  const subject = /^\.([A-Za-z0-9_-]+)/.exec(compounds[compounds.length - 1] ?? '');
  return !!subject && TYPE_SCALE_CLASSES.has(subject[1]);
}

/** The root twin of a one-compound selector (`.section` → `.section:where(:scope)`), else null. Weightless. */
export function rootTwin(selector: string): string | null {
  if (/^(?:html\b|:scope)/.test(selector) || splitTopLevel(selector, (ch) => COMBINATOR.has(ch)).length > 1) return null;
  const [base, pseudo] = splitPseudoElement(selector);
  return `${base}${ROOT_TEST}${pseudo}`;
}

export const MARK = `[${MODULE_LOOK_ATTRIBUTE}]`;

/**
 * The selector tied to a marked section without `@scope`: `:scope` becomes the mark, and anything else must sit inside
 * one. Same matches as `@scope ([mark]) { … }` (no lower bound), but no scope proximity: a module runtime's own fallback
 * look (events/look.ts) of equal weight, added later, still wins on order.
 */
export function anchored(selector: string): string {
  return selector.includes(':scope') ? selector.replace(/:scope\b/g, MARK) : `${MARK} ${selector}`;
}

const PSEUDO_ELEMENT = /(::[\w-]+(?:\([^)]*\))?|:(?:before|after|first-line|first-letter))$/;

/** A selector split into what may go inside `:where()` and its trailing pseudo-element ("" when none). */
export function splitPseudoElement(selector: string): [string, string] {
  const match = PSEUDO_ELEMENT.exec(selector);
  return match ? [selector.slice(0, match.index), match[1]] : [selector, ''];
}

/** `:where(selector)` with any pseudo-element after it: `:where()` takes no pseudo-element (the meter fill, 2026-12-03). */
function weightless(selector: string): string {
  const [base, pseudo] = splitPseudoElement(anchored(selector));
  return `:where(${base})${pseudo}`;
}

/** One selector list, rewritten for a marked module section; "" when nothing in it can match there. */
export function rewriteSelectorList(list: string): string {
  const selectors = splitTopLevel(list, (ch) => ch === ',')
    .map((selector) => selector.trim().replace(/\s+/g, ' '))
    .filter((selector) => selector && !BLOCK_ROOT_ONLY.test(selector) && !isTypeScaleSelector(selector))
    .map((selector) => selector.replace(TEMPLATE_ANCESTOR, ':scope'));
  const twins = selectors.map(rootTwin).filter((twin): twin is string => twin !== null);
  return [...selectors, ...twins].map(weightless).join(',');
}

/** Template palette colours and fonts, and what each becomes when the site's tokens don't name it. */
const NEUTRAL_TOKENS: ReadonlyArray<[string, string]> = [
  // `initial` makes the property that reads it fall back as if unset: text and fonts inherit, backgrounds clear.
  ['--color-paper', 'initial'],
  ['--color-ink', 'initial'],
  ['--color-muted', 'color-mix(in srgb,currentColor 72%,transparent)'],
  ['--color-line', 'color-mix(in srgb,currentColor 18%,transparent)'],
  ['--color-surface-2', 'color-mix(in srgb,currentColor 6%,transparent)'],
  ['--color-accent', 'var(--color-primary)'],
  ['--color-on-accent', 'var(--color-on-primary)'],
  ['--font-heading', 'initial'],
  ['--font-body', 'initial'],
];

/** Declarations that replace every template palette colour and font the site's own tokens don't set. */
export function neutralTokenCss(siteTokens: Record<string, string>): string {
  return NEUTRAL_TOKENS.filter(([name]) => !siteTokens[name]).map(([name, value]) => `${name}:${value};`).join('');
}

/** The layer's base rule (`:scope{color:…;font-family:…}`): text inherits the site's own body instead. */
function isBaseRule(selector: string, body: string): boolean {
  if (selector.trim() !== ':scope') return false;
  const declarations = body.split(';').map((part) => part.trim()).filter(Boolean);
  return declarations.length > 0 && declarations.every((declaration) => BASE_RULE_PROPERTIES.test(declaration));
}

/** The one selector the template's section gutter is written on. */
const SECTION_SELECTOR = '.section';
const PADDING_SHORTHAND = /(^|;)\s*padding\s*:([^;]*)/;

/** A `.section` rule's body with its side padding left out (the vertical part kept); other rules unchanged. */
export function withoutSectionGutter(prelude: string, body: string): string {
  const isSection = splitTopLevel(prelude, (ch) => ch === ',').some((selector) => selector.trim() === SECTION_SELECTOR);
  const match = isSection ? PADDING_SHORTHAND.exec(body) : null;
  if (!match) return body;
  const [top, , bottom = top] = splitTopLevel(match[2].trim(), (ch) => ch === ' ').filter(Boolean);
  return body.replace(PADDING_SHORTHAND, `$1padding-block:${top} ${bottom}`);
}

/** The booking calendar alone in its wide card (the runtime's `.card` with no times beside it): 30rem, left-aligned. */
export const BOOKING_CALENDAR_CAP =
  `:where(${MARK} [data-booking-body] .card:not(:has(> [data-booking-times]:not([hidden])))){max-width:30rem}`;

/**
 * A plain module heading (`h1`–`h3` with no heading class: the Members sign-in title) takes the site's heading face,
 * weightless, so any site heading rule wins (Tester round 3, A1). Unlayered sites only: on a ported shell this sheet
 * sits in `components`, which would beat a site heading rule kept in `base`.
 */
export const PLAIN_HEADING_FACE = `:where(${MARK} :is(h1,h2,h3)){font-family:var(--font-heading)}`;

/** Rewrites every style rule in a block of rules, at any depth inside @media / @supports / @container. */
export interface SiteFacts {
  /** The site's stylesheet sits in the shell's cascade layer (a ported shell). */
  isLayeredSite?: boolean;
  siteProperties?: ReadonlySet<string>;
  siteInsetsContainer?: boolean;
  siteClasses?: ReadonlySet<string>;
}

export function rewriteRules(css: string, site: SiteFacts = {}): string {
  let out = '';
  let cursor = 0;
  while (cursor < css.length) {
    const open = css.indexOf('{', cursor);
    if (open === -1) { out += css.slice(cursor); break; }
    const end = blockEnd(css, open);
    if (end === -1) throw new Error('MODULE_LOOK_UNBALANCED_CSS');
    const prelude = css.slice(cursor, open);
    const body = css.slice(open + 1, end - 1);
    if (GROUPING_AT_RULE.test(prelude)) {
      out += `${prelude.trim()}{${rewriteRules(body, site)}}`;
    } else if (/^\s*@/.test(prelude)) {
      out += css.slice(cursor, end).trim();
    } else if (!isBaseRule(prelude, body)) {
      const selectors = rewriteSelectorList(prelude);
      const own = withoutShape(withoutProperties(body, site.siteProperties));
      const kept = site.siteInsetsContainer ? withoutSectionGutter(prelude, own) : own;
      if (selectors && kept.trim()) {
        const outline = site.isLayeredSite ? outlineLinkBorderRule(selectors, kept) : '';
        out += `${selectors}{${kept}}${linkTextRule(prelude, selectors, kept, site.siteClasses ?? new Set())}${outline}`;
      }
    }
    cursor = end;
  }
  return out;
}

/** The body of the layer's `@scope ([data-keystone]) { … }`, or null when the layer has no such block. */
export function layerScopeBody(layerCss: string): string | null {
  const match = LAYER_SCOPE_OPEN.exec(layerCss);
  if (!match) return null;
  const open = match.index + match[0].length - 1;
  const end = blockEnd(layerCss, open);
  if (end === -1) throw new Error('MODULE_LOOK_UNBALANCED_CSS');
  return layerCss.slice(open + 1, end - 1);
}

export interface ModuleCssOptions {
  /** The site's stylesheet sits in the shell's cascade layer: compete inside it. */
  isLayeredSite: boolean;
  /** Extra declarations for the marked section, e.g. a readable `--color-on-primary`. */
  rootDeclarations?: string;
  /** Custom properties the site's own CSS sets: left out everywhere, so the site's values reach the section. */
  siteProperties?: ReadonlySet<string>;
  /** The site's own CSS insets `.container`: the template's side gutter on `.section` is left out. */
  siteInsetsContainer?: boolean;
  /** Classes the site's own CSS names: a filled control with one of them keeps the site's text colour. */
  siteClasses?: ReadonlySet<string>;
  /** The site's own column, already written onto the module's `.container` (module-look-column.ts). */
  columnCss?: string;
}

/**
 * The Members sign-in button fills with the site primary. Unlayered and weighted, because the Members floor is
 * unlayered (members-default-style.ts); written only here, so a page without the mark keeps the floor's outline.
 */
export const MEMBERS_FILL =
  `${MARK} button.alloro-members-button{color:var(--color-on-primary,inherit);background:var(--color-primary,transparent);border-color:var(--color-primary,currentColor)}` +
  `${MARK} .alloro-members-button:hover{background-color:var(--color-primary,transparent);background-image:linear-gradient(color-mix(in srgb,currentColor 7%,transparent),color-mix(in srgb,currentColor 7%,transparent))}`;

/** Corners are the site's (Q1 a: shape comes later): no radius, and no radius token that a runtime would read. */
const SHAPE_DECLARATION = /^(?:border(?:-[a-z]+)*-radius|--radius[\w-]*)$/;

/** A rule body without its corner declarations. */
export function withoutShape(body: string): string {
  return splitTopLevel(body, (ch) => ch === ';')
    .filter((declaration) => {
      const colon = declaration.indexOf(':');
      return colon === -1 || !SHAPE_DECLARATION.test(declaration.slice(0, colon).trim());
    })
    .join(';');
}

/** A real fill: a background that isn't transparent or none (a ghost button keeps the site's link colour). */
const FILL = /(^|;)\s*background(?:-color)?\s*:\s*(?!transparent\b|none\b|initial\b|inherit\b|unset\b)[^;\s]/;
const TEXT_COLOR = /(?:^|;)\s*(color\s*:[^;]*)/g;
const LINK = ':is(a:link,a:visited,a)';

/** The classes of a selector's element (its last compound). */
function subjectClasses(selector: string): string[] {
  const compounds = splitTopLevel(selector, (ch) => COMBINATOR.has(ch)).map((part) => part.trim()).filter(Boolean);
  return [...(compounds[compounds.length - 1] ?? '').matchAll(/\.([\w-]+)/g)].map((match) => match[1]);
}

/**
 * For a filled control the site doesn't style by class, its text colour again at the weight of a link rule (0,1,1).
 * A site's own `a{color}` beat the weightless text colour but not the fill, so link buttons read 1.0:1 (Tester,
 * 2026-12-03). "" when the rule isn't a fill with text, or the site's own CSS names the control's class.
 */
export function linkTextRule(prelude: string, rewritten: string, body: string, siteClasses: ReadonlySet<string>): string {
  if (!FILL.test(body)) return '';
  const colors = [...body.matchAll(TEXT_COLOR)].map((match) => match[1].trim());
  if (colors.length === 0) return '';
  const selectors = splitTopLevel(prelude, (ch) => ch === ',').map((selector) => selector.trim()).filter(Boolean);
  if (selectors.some((selector) => subjectClasses(selector).some((name) => siteClasses.has(name)))) return '';
  const list = splitTopLevel(rewritten, (ch) => ch === ',').filter((selector) => !splitPseudoElement(selector)[1]);
  return list.length ? `:is(${list.join(',')})${LINK}{${colors.join(';')}}` : '';
}

const BORDER_COLOR = /(?:^|;)\s*border-color\s*:\s*([^;]*)/;

/**
 * On a ported shell, the border of an outline link button from its own text colour: `:is(…):is(a){border-color:
 * currentColor}`, right after its rule. The site's `a{color}` keeps the label (the rule's text colour weighs nothing),
 * and the edge used to take the button colour: a blue label in a teal edge (Tester, 2026-12-03). It weighs what a bare
 * `a` does (0,0,1): enough to beat a module runtime's own weightless fallback, which is added later and draws the edge
 * in the button colour again (events/look.ts `:where([data-events] .btn){border:1px solid var(--ev-btn)}`), while any
 * site rule that names the button by class still wins. "" for a fill, a rule without both colours, or a border
 * already drawn from the text.
 */
export function outlineLinkBorderRule(rewritten: string, body: string): string {
  if (FILL.test(body) || !/(?:^|;)\s*color\s*:/.test(body)) return '';
  const border = BORDER_COLOR.exec(body);
  if (!border || /^(?:currentcolor|transparent|inherit|initial|unset)\b/i.test(border[1].trim())) return '';
  const list = splitTopLevel(rewritten, (ch) => ch === ',').filter((selector) => !splitPseudoElement(selector)[1]);
  return list.length ? `:is(${list.join(',')}):is(a){border-color:currentColor}` : '';
}

/** A rule body without the declarations of the given custom properties. */
export function withoutProperties(body: string, names: ReadonlySet<string> | undefined): string {
  if (!names || names.size === 0) return body;
  return splitTopLevel(body, (ch) => ch === ';')
    .filter((declaration) => {
      const colon = declaration.indexOf(':');
      return colon === -1 || !names.has(declaration.slice(0, colon).trim());
    })
    .join(';');
}

/** The module stylesheet's CSS, or null when the layer carries no scoped rules. Throws on unbalanced CSS. */
export function deriveModuleCss(layerCss: string, options: ModuleCssOptions): string | null {
  const body = layerScopeBody(layerCss);
  if (body === null) return null;
  const rootDeclarations = withoutShape(withoutProperties(options.rootDeclarations ?? '', options.siteProperties));
  const root = rootDeclarations.trim() ? `:where(${MARK}){${rootDeclarations}}` : '';
  const site: SiteFacts = {
    isLayeredSite: options.isLayeredSite,
    siteProperties: options.siteProperties,
    siteInsetsContainer: options.siteInsetsContainer || !!options.columnCss,
    siteClasses: options.siteClasses,
  };
  const rules = `${options.isLayeredSite ? '' : PLAIN_HEADING_FACE}${rewriteRules(body.replace(COMMENT, ''), site)}${BOOKING_CALENDAR_CAP}${root}`;
  // The site's column goes after the layer, unlayered: compiled Tailwind's `.container` rules sit in `utilities`.
  return `${options.isLayeredSite ? `@layer ${SITE_SHELL_LAYER}{${rules}}` : rules}${options.columnCss ?? ''}${MEMBERS_FILL}`;
}
