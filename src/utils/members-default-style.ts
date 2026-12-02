/**
 * The default look of the member sign-in and application pages (getAlloro/alloro plans/11152026-site-members-core).
 *
 * The app publishes /member-login and /member-apply as a plain `<section class="alloro-members …">`
 * (a heading, one line of text and a hook), and the members site script fills the hook with plain
 * markup and class names: the email and code forms, their buttons and a status line. A site whose own
 * stylesheet never mentions those classes showed them unstyled, flush against the page edge, with
 * browser-default inputs and buttons. This adds one small <style> to a page that carries that
 * section, so every site gets a readable sign-in form.
 *
 * Same rules as the course default style (utils/courses-default-style.ts), which this mirrors:
 * ⛔ IT GOES FIRST IN <head>, AND NO SELECTOR IS MORE SPECIFIC THAN TWO CLASSES (a pseudo-class or an
 * attribute counts as one). A site that repeats one of these selectors in its own stylesheet wins,
 * because its rule loads later. This is the floor, never the final look.
 * ⛔ NO COLOURS OR FONTS OF ITS OWN. Text, inputs and buttons inherit the site's; borders and the
 * button outline are drawn from the current text colour, so the same rules read on a light or a dark
 * site. An error message is marked by weight only; a site colours `.is-error` itself.
 * The one exception is the site's OWN primary: on a Keystone site the section carries the module-look
 * mark (utils/module-look.ts), which sets `--color-primary` and a readable `--color-on-primary`, and
 * the button fills with them (getAlloro/alloro plans/12022026-module-look, T3). With no such variable
 * the fallbacks give exactly the outline button as before.
 * ⛔ THE FORMS ARE HIDDEN WITH THE `hidden` ATTRIBUTE. A `display` rule on a form would show a hidden
 * step, so every form rule is written for `:not([hidden])`.
 */

/** Marks the injected block, so a page is never given it twice. */
export const MEMBERS_DEFAULT_STYLE_ATTRIBUTE = 'data-alloro-members-default';

/**
 * An element whose class list holds `alloro-members` itself: the section the app publishes on the
 * sign-in and application pages. `alloro-members-account-link` (the menu link on every page) and a
 * stylesheet that only mentions `.alloro-members` do not count.
 */
const MEMBERS_SECTION = /<[a-z][a-z0-9-]*\s[^<>]*\bclass=["'](?:[^"']*\s)?alloro-members["'\s]/i;

/** The opening <head> tag, never <header>. */
const HEAD_OPEN_TAG = /<head(?:\s[^>]*)?>/i;

const LINE = 'color-mix(in srgb,currentColor 28%,transparent)';
const FALLBACK_LINE = 'rgba(127,127,127,.45)';
const TINT = 'color-mix(in srgb,currentColor 7%,transparent)';

const RULES = [
  `.alloro-members{box-sizing:border-box;max-width:30rem;margin:0 auto;padding:clamp(2.5rem,8vw,5rem) 1.25rem}`,
  `.alloro-members-apply{max-width:44rem}`,
  // A size, not a font: Tailwind's preflight resets a bare <h1> to body size, as it does in the course pieces.
  `.alloro-members h1{margin:0 0 .5rem;font-size:clamp(1.75rem,4.5vw,2.375rem);line-height:1.15}`,
  `.alloro-members>p{margin:0 0 1.75rem;opacity:.8}`,
  `.alloro-members-form:not([hidden]){display:grid;gap:1rem}`,
  `.alloro-members-field{display:grid;gap:.4rem}`,
  `.alloro-members-label{font-weight:600;font-size:.95rem}`,
  `input.alloro-members-input{box-sizing:border-box;width:100%;min-height:2.875rem;padding:.65rem .85rem;font:inherit;color:inherit;background:transparent;border:1px solid ${FALLBACK_LINE};border-color:${LINE};border-radius:8px}`,
  `.alloro-members-input:focus-visible{outline:2px solid currentColor;outline-offset:2px}`,
  `button.alloro-members-button{justify-self:start;min-height:2.875rem;padding:.65rem 1.4rem;font:inherit;font-weight:600;color:var(--color-on-primary,inherit);background:var(--color-primary,transparent);border:1.5px solid var(--color-primary,currentColor);border-radius:8px;cursor:pointer}`,
  // A tint laid over the fill, so hover reads on the outline button and on a filled one alike.
  `.alloro-members-button:hover{background-image:linear-gradient(${TINT},${TINT})}`,
  `.alloro-members-button:disabled{opacity:.6;cursor:default}`,
  `.alloro-members-actions:not([hidden]){display:flex;flex-wrap:wrap;gap:.5rem 1.25rem}`,
  `button.alloro-members-link{padding:0;font:inherit;font-size:.92rem;color:inherit;background:none;border:0;text-decoration:underline;text-underline-offset:3px;cursor:pointer}`,
  `.alloro-members-message{margin:1rem 0 0;font-size:.95rem}`,
  `.alloro-members-message:empty{display:none}`,
  `.alloro-members-message.is-error{font-weight:600}`,
  `.alloro-members-hint{margin:0;font-size:.88rem;opacity:.75}`,
  `.alloro-members-documents{margin:1.5rem 0 0;padding:1rem 1.25rem;border:1px solid ${FALLBACK_LINE};border-color:${LINE};border-radius:10px}`,
  `.alloro-members-document-list{margin:.5rem 0 0;padding-left:1.25rem}`,
];

export function getMembersDefaultStyle(): string {
  return `<style ${MEMBERS_DEFAULT_STYLE_ATTRIBUTE}>${RULES.join('')}</style>`;
}

/**
 * The page with the default members style added once, when it carries the members section. It goes
 * right after the opening <head> tag so the site's own styles load after it, or failing that at the
 * start. Any other page is returned unchanged. Pure: no database, no Redis, no request.
 */
export function withMembersDefaultStyle(html: string): string {
  if (!MEMBERS_SECTION.test(html) || html.includes(MEMBERS_DEFAULT_STYLE_ATTRIBUTE)) return html;
  const style = getMembersDefaultStyle();
  const head = HEAD_OPEN_TAG.exec(html);
  if (!head) return `${style}${html}`;
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}${style}${html.slice(at)}`;
}
