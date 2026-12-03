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
 * The Community page (/member-community, getAlloro/alloro plans/12032026-members-community-boards, T7)
 * carries the same hook attribute, so it gets the same block: the boards list, a board's topics, a
 * topic's posts and the forms a member writes in. Those rules follow three more rules of their own:
 *
 * ⛔ NOTHING A MEMBER PRESSES IS SMALLER THAN 44px (2.75rem), and every one of them shows focus.
 * ⛔ BODY TEXT IS NEVER UNDER 16px. The boards wrapper sets `max(1rem,16px)` and its text inherits it.
 * ⛔ NOTHING MOVES. No transition and no animation.
 *
 * Slice 3 (getAlloro/alloro plans/12032026-members-community-safety, T7) adds the report form's reasons,
 * "Reported", and the words that stand where the reply box was (a closed topic, a paused member).
 *
 * ⛔ ONE EXCEPTION TO "THE SITE WINS": THE EDGE OF A ONE-LINE FIELD (title, name) IS `!important`. A site's
 * own rule for `input` can be any strength (the demo's is `input:not(…):not(…):not(…):not(…)`), and it
 * often draws a faint line: on the light demo it was 1.6:1 against the page, under the 3:1 a field's edge
 * needs. No selector of ours can promise to beat it, so the border, and only the border, is `!important`.
 * It is still drawn from the text colour. A site that wants another edge says so for this class with
 * `!important` in its own stylesheet, which loads later and wins.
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
// A field's edge must be seen against the page (3:1), so it is drawn stronger than a card's.
const FIELD_LINE = 'color-mix(in srgb,currentColor 60%,transparent)';
const FALLBACK_FIELD_LINE = 'rgba(127,127,127,.85)';
const BUTTON_TINT = 'color-mix(in srgb,currentColor 9%,transparent)';
const TOUCH = 'min-height:2.75rem';
const UNDERLINED = 'text-decoration:underline;text-underline-offset:3px';
const BOARDS = '.alloro-community-boards';
const FOCUS = 'outline:2px solid currentColor;outline-offset:2px';

/**
 * The Community page: boards, topics, posts and the forms (plans/12032026-members-community-boards, T7).
 * Kept after the member home's rules, and every selector here is new, so no rule above changes.
 */
const BOARD_RULES = [
  `${BOARDS}{font-size:max(1rem,16px);line-height:1.5}`,
  `ol.alloro-community-list{list-style:none;margin:0;padding:0;display:grid;gap:.75rem}`,
  `h3.alloro-community-heading{margin:0;font-size:1.15em;line-height:1.3}`,
  // The board's name and its one primary action share a line, and wrap on a narrow screen.
  `.alloro-community-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem 1rem;margin:.25rem 0 1rem}`,
  `.alloro-community-bar h2{margin:0}`,
  `.alloro-community-you{display:flex;flex-wrap:wrap;align-items:center;gap:0 1rem}`,
  `.alloro-community-you form{flex-basis:100%;margin-bottom:1rem}`,
  `.alloro-community-hint{margin:.5rem 0}`,
  `.alloro-community-row,.alloro-community-topic{padding:.25rem 1.25rem .8rem;${BOX}}`,
  `h3.alloro-community-row-title{margin:0;font-size:1.1em;line-height:1.3}`,
  `a.alloro-community-row-link,a.alloro-community-back{display:inline-flex;align-items:center;${TOUCH};font-weight:600;overflow-wrap:anywhere}`,
  `.alloro-community-meta{margin:0;overflow-wrap:anywhere}`,
  `.alloro-community-topic .alloro-community-date{margin:0}`,
  `.alloro-community-posts{margin:1rem 0}`,
  `.alloro-community-post{padding:1rem 1.25rem;${BOX}}`,
  // Focus is moved here after a reply, an edit or a delete, so the place she landed is shown.
  `.alloro-community-post:focus{${FOCUS}}`,
  `.alloro-community-post-head{margin:0 0 .5rem;overflow-wrap:anywhere}`,
  `.alloro-community-author{font-weight:600}`,
  `.alloro-community-post-body p{margin:0 0 .6rem;overflow-wrap:anywhere}`,
  `.alloro-community-post-body p:last-child{margin-bottom:0}`,
  `.alloro-community-post-body a{${UNDERLINED}}`,
  `.alloro-community-gone{margin:0;font-style:italic}`,
  `.alloro-community-actions{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1.25rem;margin-top:.75rem}`,
  `.alloro-community-primary{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;${TOUCH};padding:.5rem 1.1rem;font:inherit;font-weight:600;color:inherit;text-decoration:none;background:${BUTTON_TINT};border:1.5px solid currentColor;border-radius:8px;cursor:pointer}`,
  `.alloro-community-primary:disabled{opacity:.6;cursor:default}`,
  `button.alloro-community-quiet{${TOUCH};padding:0;font:inherit;font-weight:600;color:inherit;background:none;border:0;${UNDERLINED};cursor:pointer}`,
  `.alloro-community-compose{margin-top:1.5rem}`,
  `.alloro-community-post .alloro-community-compose{margin-top:0}`,
  `.alloro-community-form{display:grid;gap:1rem;margin:0}`,
  `.alloro-community-field{display:grid;gap:.35rem}`,
  // A site's own `label` rule is often smaller; a field's name stays at the page's text size.
  `.alloro-community-label{margin:0;font-size:1em;font-weight:600}`,
  `.alloro-community-input{box-sizing:border-box;width:100%;min-height:2.875rem;padding:.6rem .75rem;font:inherit;color:inherit;background:transparent;border:1px solid ${FALLBACK_FIELD_LINE};border-color:${FIELD_LINE};border-radius:8px}`,
  `textarea.alloro-community-input{min-height:9rem;resize:vertical}`,
  // A site's own rule for `input` (often a faint line, and of any strength) would win over the one class
  // above. The edge alone is `!important`, so the title and the name show the same edge as the text box.
  `.alloro-community-field input.alloro-community-input{border:1px solid ${FALLBACK_FIELD_LINE} !important;border-color:${FIELD_LINE} !important}`,
  `.alloro-community-count{margin:0}`,
  // An error is marked by a bar and weight, never by colour alone; the site may add its own colour.
  `.alloro-community-error{margin:0;padding-left:.6rem;font-weight:600;border-left:3px solid currentColor}`,
  `.alloro-community-count:empty,.alloro-community-error:empty{display:none}`,
  `.alloro-community-rules,.alloro-community-confirm{padding:.75rem 1rem;background:${TINT};${BOX}}`,
  `.alloro-community-rules p,.alloro-community-confirm p{margin:0;overflow-wrap:anywhere}`,
  `.alloro-community-confirm{margin-top:.75rem}`,
  `label.alloro-community-check{display:flex;align-items:center;gap:.6rem;${TOUCH};font-size:1em;cursor:pointer}`,
  `.alloro-community-check input{flex:none;width:1.25rem;height:1.25rem;margin:0}`,
  // The report form: four reasons as one group, with the browser's own box and inset taken off.
  `fieldset.alloro-community-reasons{min-width:0;margin:0;padding:0;border:0}`,
  `.alloro-community-reasons legend{padding:0;margin-bottom:.25rem}`,
  // "Reported" stands where "Report" was: words with nothing to press, as tall as the button it replaced.
  `.alloro-community-reported{display:inline-flex;align-items:center;${TOUCH};font-weight:600}`,
  `.alloro-community-reported:focus{${FOCUS}}`,
  // Why there is no box to write in: said in words, in a box, never by colour alone.
  `.alloro-community-notice{margin:1.5rem 0 0;padding:.75rem 1rem;font-weight:600;overflow-wrap:anywhere;background:${TINT};${BOX}}`,
  `.alloro-community-bar .alloro-community-notice{flex-basis:100%;margin:0}`,
  `.alloro-community-pager{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem 1rem;margin:1rem 0}`,
  `${BOARDS} a:focus-visible,${BOARDS} button:focus-visible,${BOARDS} input:focus-visible,${BOARDS} textarea:focus-visible{${FOCUS}}`,
];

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
  return `<style ${COMMUNITY_DEFAULT_STYLE_ATTRIBUTE}>${RULES.join('')}${BOARD_RULES.join('')}</style>`;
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
