/**
 * The default look of the member home's community pieces (getAlloro/alloro plans/12022026-members-community, T7).
 *
 * The members site script fills the community hook on /member-home (a greeting, the owner's welcome
 * notes, announcements and upcoming events) with plain markup and class names. A site whose own
 * stylesheet never mentions those classes would show them unstyled, flush against the page edge. This
 * adds one small <style> to a page that carries the hook, so every site gets a readable layout.
 *
 * ⛔ IT GOES FIRST IN <head>, AND NO SELECTOR IS MORE SPECIFIC THAN ONE CLASS PLUS ONE ELEMENT OR TWO
 * CLASSES. So a site that repeats one of these selectors in its own stylesheet wins, because its rule
 * loads later. This is the floor, never the final look.
 *
 * ⛔ NO COLOURS OR FONTS OF ITS OWN. Text, links and buttons inherit the site's; borders are drawn from
 * the current text colour, so the same rules read on a light or a dark site.
 *
 * ⛔ THE PAGE'S OWN HOOK DECIDES. Nothing here reads a switch, so this renderer never asks the
 * database for a column the app may not have added yet.
 *
 * Analog: utils/courses-default-style.ts.
 */

// Must match SITE_COMMUNITY_HOOK_ATTRIBUTE in the app's config/siteCommunity.ts.
export const COMMUNITY_HOOK_ATTRIBUTE = 'data-alloro-community';

/** Marks the injected block, so a page is never given it twice. */
export const COMMUNITY_DEFAULT_STYLE_ATTRIBUTE = 'data-alloro-community-default';

/**
 * An element that carries the community hook. A stylesheet or script that only MENTIONS the attribute
 * is not a hook, so the text alone never counts.
 */
const HOOK_ELEMENT = new RegExp(`<[a-z][a-z0-9-]*\\s[^<>]*\\b${COMMUNITY_HOOK_ATTRIBUTE}=`, 'i');

/** The opening <head> tag, never <header>. */
const HEAD_OPEN_TAG = /<head(?:\s[^>]*)?>/i;

const LINE = 'color-mix(in srgb,currentColor 16%,transparent)';
const FALLBACK_LINE = 'rgba(127,127,127,.3)';
const TINT = 'color-mix(in srgb,currentColor 5%,transparent)';
const BOX = `border:1px solid ${FALLBACK_LINE};border-color:${LINE};border-radius:10px`;

const RULES = [
  // The same width, side padding and box model as `.alloro-courses`, so the two blocks line up on one page.
  `.alloro-community{max-width:46rem;margin:0 auto;padding:clamp(1.75rem,5vw,3.25rem) 1.25rem 0}`,
  // A size, not a font: Tailwind's preflight resets a bare <h1> to body size, as in the course pieces.
  `.alloro-community h1{margin:0 0 .75rem;font-size:clamp(1.75rem,4.5vw,2.375rem);line-height:1.15}`,
  `[${COMMUNITY_HOOK_ATTRIBUTE}] .alloro-members-message:empty{display:none}`,
  `.alloro-community-greeting{margin:0 0 1.25rem;font-size:1.125rem}`,
  `.alloro-community-note{margin:0 0 1rem;padding:1rem 1.25rem;background:${TINT};${BOX}}`,
  `.alloro-community-note p{margin:0 0 .6rem;overflow-wrap:anywhere}`,
  `.alloro-community-note p:last-child{margin-bottom:0}`,
  `h2.alloro-community-heading{margin:2rem 0 .75rem;font-size:1.3rem;line-height:1.25}`,
  `ul.alloro-community-list{list-style:none;margin:0;padding:0;display:grid;gap:.75rem}`,
  `.alloro-community-announcement,.alloro-community-event{padding:1rem 1.25rem;${BOX}}`,
  `h3.alloro-community-announcement-title{margin:0 0 .2rem;font-size:1.1rem;line-height:1.3;overflow-wrap:anywhere}`,
  `.alloro-community-date{margin:0 0 .5rem;font-size:.9rem;opacity:.75}`,
  `.alloro-community-event .alloro-community-date{margin:0}`,
  `.alloro-community-announcement-body p{margin:0 0 .6rem;overflow-wrap:anywhere}`,
  `.alloro-community-announcement-body p:last-child{margin-bottom:0}`,
  // 2.75rem is the 44px touch floor; the text itself stays a quiet underlined link.
  `button.alloro-community-more{min-height:2.75rem;margin:.25rem 0 -.5rem;padding:0;font:inherit;font-weight:600;color:inherit;background:none;border:0;text-decoration:underline;text-underline-offset:3px;cursor:pointer}`,
  `a.alloro-community-event-link{display:inline-flex;align-items:center;min-height:2.75rem;font-weight:600;overflow-wrap:anywhere}`,
  `.alloro-community-more:focus-visible,.alloro-community-event-link:focus-visible{outline:2px solid currentColor;outline-offset:2px}`,
  // The courses that follow on the same page sit closer to the community part than a page of their own would.
  `.alloro-community+.alloro-courses{padding-top:1rem}`,
  `.alloro-community+.alloro-courses h2{margin:1rem 0 .75rem;font-size:1.3rem;line-height:1.25}`,
];

export function getCommunityDefaultStyle(): string {
  return `<style ${COMMUNITY_DEFAULT_STYLE_ATTRIBUTE}>${RULES.join('')}</style>`;
}

/**
 * The page with the default community style added once, when it carries the community hook. It goes
 * right after the opening <head> tag so the site's own styles load after it, or failing that at the
 * start. Any other page is returned unchanged. Pure: no database, no Redis, no request.
 */
export function withCommunityDefaultStyle(html: string): string {
  if (!HOOK_ELEMENT.test(html) || html.includes(COMMUNITY_DEFAULT_STYLE_ATTRIBUTE)) return html;
  const style = getCommunityDefaultStyle();
  const head = HEAD_OPEN_TAG.exec(html);
  if (!head) return `${style}${html}`;
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}${style}${html.slice(at)}`;
}
