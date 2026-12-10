const assert = require('node:assert/strict');
const { test } = require('node:test');
const { markManagedReviewSection, withReviewDefaultStyle } = require('../dist/utils/review-default-style');
const { contrastRatio, parseColor } = require('../dist/utils/readable-on-primary');
const { withModuleLook } = require('../dist/utils/module-look');
const { normalizeSections } = require('../dist/utils/renderer');

const STYLE = /<style data-alloro-review-default>([\s\S]*?)<\/style>/;
const MARK = ' data-alloro-review-default-root';
const ROOT = '<section class="section alloro-tpl-v2-meridian-section-review" data-section-kind="review" data-review-page>';
const SECTION = `${ROOT}<div class="container container--narrow"><div class="grid gap-6"><h1 class="h2">Owner’s heading</h1><p class="lead muted">Owner’s words.</p><div class="grid gap-4"><a data-review-button data-review-location="13" href="https://reviews.example.invalid/13" rel="noreferrer noopener" referrerpolicy="no-referrer">Leave a Google review</a></div></div></div></section>`;
const documentWith = (body, styles = '') => `<!doctype html><html><head>${styles}</head><body><header>Our site</header>${body}<footer>Contact</footer></body></html>`;
const pageWith = (content = SECTION, name = 'review', path = '/review') => ({ path, sections: [{ name, content }] });
function apply(html, page, primary) {
  const review = markManagedReviewSection(page.path, normalizeSections(page.sections));
  if (!review) return html;
  const marked = html.replace(review.root, () => review.markedRoot);
  return withReviewDefaultStyle(marked, review, primary);
}

test('legacy managed /review gets one fallback stylesheet and preserves the exact document underneath', () => {
  const page = pageWith();
  const html = documentWith(SECTION);
  const styled = apply(html, page, null);
  assert.match(styled, /<head><style data-alloro-review-default>/);
  assert.equal(styled.replace(STYLE, '').replace(MARK, ''), html);
  assert.equal(apply(styled, page, null), styled);
  const [, css] = STYLE.exec(styled);
  assert.match(css, /background: #F7F5EF/);
  assert.match(css, /max-width: 44rem/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /:focus-visible \{ outline: 3px solid #142D3B/);
  assert.match(css, /background: #142D3B; color: #FFFFFF/);
  assert.ok(contrastRatio(parseColor('#142D3B'), parseColor('#FFFFFF')) >= 4.5);
});

test('wrapped stored sections and exact attributes in any order qualify', () => {
  const section = SECTION.replace(ROOT, "<section aria-label='Words > words' DATA-REVIEW-PAGE data-section-kind = review>");
  const html = documentWith(section);
  assert.match(apply(html, {
    path: '/review',
    sections: { sections: [{ name: 'other', content: '<section></section>' }, { name: 'review', content: section }] },
  }, null), STYLE);
});

test('requires the exact resolved route, matching stored name, and both actual attributes on a section root', () => {
  const owner = '<section><a href="https://reviews.example.invalid/owner">Google review</a></section>';
  for (const page of [
    pageWith(owner, 'review'),
    pageWith(SECTION, 'owner'),
    pageWith(SECTION, 'review', '/feedback'),
    pageWith(SECTION.replace(' data-review-page', ' data-review-page-other')),
    pageWith(SECTION.replace(' data-review-page', ' aria-label="data-review-page"')),
    pageWith(SECTION.replace(' data-review-page', '')),
    pageWith(SECTION.replace('data-section-kind="review"', 'data-section-kind="other"')),
    pageWith(SECTION.replace(' data-section-kind=', ' data-other-data-section-kind=')),
    pageWith(SECTION.replace(' data-review-page', ' data-review-page data-alloro-hidden="true"')),
    pageWith(`<div>${SECTION}</div>`),
    pageWith(`<!-- ${SECTION} -->${owner}`),
    pageWith(`<script type="text/plain">${SECTION}</script>`),
  ]) {
    const html = documentWith(page.sections[0].content);
    assert.equal(apply(html, page, '#fff'), html, page.sections[0].content);
  }
});

test('a site-specific review rule keeps the served page byte-identical', () => {
  for (const rule of [
    '[data-section-kind="review"] .container { max-width: 60rem }',
    '[data-review-page] { padding: 7rem }',
    '[data-review-button] { background: purple }',
    '.alloro-tpl-v2-meridian-section-review a { border-radius: 1rem }',
  ]) {
    const html = documentWith(SECTION, `<style>${rule}</style>`);
    assert.equal(apply(html, pageWith(), '#fff'), html, rule);
  }
});

test('a light Keystone primary keeps its fill and receives readable text across default, hover and focus', () => {
  const layer = '<style data-keystone-layer="test">@scope ([data-keystone]) {:scope{--color-primary:#ffe4a3;--color-on-primary:#fff;--color-primary-soft:color-mix(in srgb,#ffe4a3 10%,transparent);--font-heading:Cambria;--font-body:Verdana;}.btn{display:inline-flex}}</style>';
  const booking = '<section data-section-kind="booking">Another module</section>';
  const original = documentWith(SECTION + booking, layer);
  const styled = withModuleLook(apply(original, pageWith(), '#123456'));
  const [, css] = STYLE.exec(styled);
  assert.equal(styled.replace(STYLE, '').replace(MARK, ''), withModuleLook(original));
  assert.equal(css.match(/background: rgb\(255 228 163\); color: rgb\(0 0 0\)/g).length, 3);
  assert.ok(contrastRatio(parseColor('#ffe4a3'), parseColor('#000')) >= 4.5);
});

test('only a measurable site primary reaches the stylesheet', () => {
  const html = documentWith(SECTION);
  assert.match(apply(html, pageWith(), '#275d60'), /background: rgb\(39 93 96\); color: rgb\(255 255 255\)/);
  assert.match(apply(html, pageWith(), 'var(--unknown)'), /background: #142D3B; color: #FFFFFF/);
});

test('CSS comments that mention the managed section do not opt out', () => {
  const html = documentWith(SECTION, '<style>/* [data-section-kind="review"], [data-review-button] {} */ body{color:#152e3c}</style>');
  assert.match(apply(html, pageWith(), null), STYLE);
});

test('linked stylesheets leave action colors to the site and keep the review layout above the renderer reset', () => {
  const html = documentWith(SECTION, '<link href="/site-look.css" rel="stylesheet">');
  const result = apply(html, pageWith(), null);
  const [, css] = STYLE.exec(result);
  const layerAt = css.indexOf('@layer alloro-review-default {');
  assert.ok(layerAt > 0);
  const layout = css.slice(0, layerAt);
  const appearance = css.slice(layerAt);
  assert.match(layout, /padding: clamp\(48px, 6vw, 80px\) 20px/);
  assert.match(layout, /max-width: 44rem/);
  assert.match(layout, /margin-inline: auto/);
  assert.match(layout, /font-size: clamp\(32px, 4vw, 48px\)/);
  assert.doesNotMatch(layout, /\b(?:background|color):/);
  assert.doesNotMatch(appearance, /--alloro-review-label\s*:|(?:background:[^;]+;\s*)color:/);
  assert.match(appearance, /\[data-review-page\] \{ background: #F7F5EF;\s*\}/);
  assert.equal(result.replace(STYLE, '').replace(MARK, ''), html);
  assert.match(result, /background: var\(--alloro-review-fill, transparent\)/);
  assert.match(result, /--alloro-review-fill: color\(from currentColor srgb-linear /);
  assert.doesNotMatch(result, /background: #142D3B/);
  const fonts = documentWith(SECTION, '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lora">');
  assert.doesNotMatch(apply(fonts, pageWith(), null), /@layer alloro-review-default/);
});

test('a linked author layer can override the 44px action minimum on Meridian and Keystone', () => {
  const keystone = '<style data-keystone-layer="test">@scope ([data-keystone]) {.section{padding:2rem}}</style>';
  const authorLink = '<link href="/author-review.css" rel="stylesheet">';
  const cases = [[SECTION, ''], [SECTION.replace('v2-meridian', 'v2-keystone'), keystone]];
  for (const [section, template] of cases) {
    const html = documentWith(section, template + authorLink);
    const [, css] = STYLE.exec(apply(html, pageWith(section), null));
    const layerAt = css.indexOf('@layer alloro-review-default {');
    assert.ok(layerAt > 0);
    assert.doesNotMatch(css.slice(0, layerAt), /min-height:/);
    assert.match(css.slice(layerAt), /a\[data-review-button\]:not\(\[hidden\]\)\) \{\s*min-height: 44px;/);
  }
});

test('the marker follows leading HTML comments even when they contain an exact copy of the root tag', () => {
  const comment = `<!-- Saved example ${ROOT} -->\n`;
  const stored = [{ name: 'review', content: comment + SECTION }];
  const review = markManagedReviewSection('/review', stored);
  assert.equal(review.sections[0].content, comment + SECTION.replace(ROOT, review.markedRoot));
  assert.equal(review.sections[0].content.slice(0, comment.length), comment);
  assert.equal(stored[0].content, comment + SECTION);
});

test('only the matching stored section is marked when an adjacent root uses the same hooks', () => {
  const stored = [{ name: 'contact', content: SECTION }, { name: 'review', content: SECTION }];
  const review = markManagedReviewSection('/review', stored);
  assert.equal(review.sections[0], stored[0]);
  assert.equal(review.sections[1].content.replace(MARK, ''), stored[1].content);
  assert.equal(stored[1].content, SECTION);
  const markedHtml = documentWith(review.sections.map(({ content }) => content).join(''));
  const html = withReviewDefaultStyle(markedHtml, review, null);
  assert.match(html, /section\[data-alloro-review-default-root\]\[data-section-kind="review"\]\[data-review-page\]/);
  assert.equal(html.match(/<section data-alloro-review-default-root/g).length, 1);
});
