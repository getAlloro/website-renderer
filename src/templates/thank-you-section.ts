/**
 * The thank-you page a form sends people to, drawn INSIDE the website's own wrapper (header, menu,
 * footer, fonts) instead of as a bare Alloro page. Served at /success when the site has no page of
 * its own there. Styled with the site's contract variables where it has them, with neutral fallbacks.
 *
 * Analog: templates/success-page.ts (the standalone page this replaces for a site with a wrapper).
 */

import type { Page } from '../types';

export const THANK_YOU_PAGE_ID = 'alloro-thank-you';

const STYLE = [
  '.alloro-thank-you{display:flex;justify-content:center;padding:clamp(4rem,10vw,7rem) 1.5rem}',
  '.alloro-thank-you-card{max-width:34rem;text-align:center}',
  '.alloro-thank-you-icon{width:4rem;height:4rem;margin:0 auto 1.5rem;border-radius:999px;display:flex;align-items:center;justify-content:center;',
  'background:color-mix(in srgb,var(--color-primary,#1f2937) 12%,transparent);color:var(--color-primary,#1f2937)}',
  '.alloro-thank-you-icon svg,.alloro-thank-you-icon svg *{fill:none!important;stroke:currentColor!important;stroke-width:2!important}',
  '.alloro-thank-you-title{margin:0 0 .75rem;font-family:var(--font-heading,inherit);font-size:clamp(1.9rem,4vw,2.6rem);font-weight:600;line-height:1.15;color:var(--color-ink,inherit)}',
  '.alloro-thank-you-text{margin:0 0 2rem;line-height:1.6;color:var(--color-muted,#6b7280)}',
  '.alloro-thank-you-link{display:inline-flex;align-items:center;justify-content:center;min-height:2.75rem;padding:.75rem 1.5rem;',
  'border-radius:var(--radius-btn,.75rem);background:var(--color-primary,#1f2937);color:var(--color-on-primary,#fff);',
  'font-weight:600;text-decoration:none}',
  '.alloro-thank-you-link:focus-visible{outline:3px solid var(--color-primary-ring,rgba(31,41,55,.3));outline-offset:2px}',
].join('');

const CHECK_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

export function thankYouSectionHtml(): string {
  return [
    `<style data-alloro-thank-you>${STYLE}</style>`,
    '<section class="alloro-thank-you">',
    '  <div class="alloro-thank-you-card">',
    `    <div class="alloro-thank-you-icon">${CHECK_ICON}</div>`,
    '    <h1 class="alloro-thank-you-title">Thank you</h1>',
    '    <p class="alloro-thank-you-text">We received what you sent. We will be in touch soon.</p>',
    '    <a class="alloro-thank-you-link" href="/">Back to the home page</a>',
    '  </div>',
    '</section>',
  ].join('\n');
}

/** A page the assembler can draw: one section, never indexed, titled for the browser tab. */
export function thankYouPage(businessName?: string): Pick<Page, 'id' | 'path' | 'sections' | 'status' | 'seo_data'> {
  return {
    id: THANK_YOU_PAGE_ID,
    path: '/success',
    status: 'published',
    sections: [{ name: 'thank-you', content: thankYouSectionHtml() }],
    seo_data: { meta_title: businessName ? `Thank you | ${businessName}` : 'Thank you', robots: 'noindex, nofollow' },
  };
}
