const assert = require('node:assert/strict');
const { test } = require('node:test');

// Module pages take the site's look on a Keystone site (getAlloro/alloro plans/12022026-module-look, T1–T2).
// Pure: no database, Redis or app. Fixtures are synthetic copies of the Keystone layer's shape (1.3.0).

const { withModuleLook, markModuleSections, isModuleSectionTag, readSiteStyles } = require('../dist/utils/module-look');
const { deriveModuleCss, linkTextRule, outlineLinkBorderRule, splitPseudoElement, withoutShape, MEMBERS_FILL, rewriteSelectorList, blockEnd, PLAIN_HEADING_FACE, rootTwin, neutralTokenCss, isTypeScaleSelector, withoutSectionGutter, BOOKING_CALENDAR_CAP } = require('../dist/utils/module-look-css');
const { readableOnPrimary, siteColorsFromLayer, siteTokenDeclarations, contrastRatio, parseColor } = require('../dist/utils/readable-on-primary');

// The app's siteTokenCss writes `--color-primary-soft:color-mix(…)`; the template defaults spell it `rgba(…)`.
const TOKENS = (primary, onPrimary = '#FFFFFF', extra = '') =>
  `:scope{--color-primary:${primary};${extra}--color-on-primary:${onPrimary};--color-primary-soft:color-mix(in srgb,${primary} 10%,transparent);}`;
const LAYER_CSS = (tokens = TOKENS('#152f3d')) => [
  '@property --tw-font-weight{syntax:"*";inherits:false}',
  '@scope ([data-keystone]){',
  ':scope { --font-heading: Lora, serif; --color-paper: #F7F5EF; --color-ink: #142D3B; --color-primary: #1F4E79; --color-primary-soft: rgba(31, 78, 121, 0.1); }',
  '.section, .section:where(:scope):where([data-alloro-template-block], [data-alloro-saved-block]) { padding-block: 6.5rem; }',
  '.site-v2 .container, :scope:where([data-alloro-template-block], [data-alloro-saved-block]) .container { max-width: 80rem; padding-inline: 3rem; }',
  '.display, .h1, .h2 { font-family: var(--font-heading); }',
  '.h2 { font-size: 2.2rem; }',
  '.section--brand .eyebrow { color: var(--color-on-primary); }',
  '.btn--primary { background: var(--color-primary); color: var(--color-on-primary); }',
  '.section .btn { min-height: 44px; }',
  '/* a comment { with braces } */',
  '.choice:has(input:checked) { border-color: var(--color-primary); }',
  '@media (min-width: 48rem) { .md\\:grid-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); } .small { font-size: 3rem; } }',
  '@keyframes spin { to { transform: rotate(360deg); } }',
  '.grid{display:grid}',
  ':scope{color:var(--color-ink);font-family:var(--font-body)}',
  tokens,
  '}',
].join('\n');
const LAYER = (css = LAYER_CSS()) => `<style data-keystone-layer="1.3.0" data-content-hash="h-${css.length}">${css}</style>`;
const SHELL = '<style data-alloro-site-shell="1">@layer theme, base, components, utilities;@layer components{.container{max-width:70rem}}</style>';
const STORE = '<section class="section alloro-tpl-v2-keystone-section-store" data-section-kind="store" data-store><div class="container"><h2 class="h2">Shop</h2><section class="inner"><p>x</p></section><button class="btn btn--primary">Add</button></div></section>';
const ABOUT = '<section class="section"><div class="container"><h2>About</h2></div></section>';
const page = ({ head = SHELL + LAYER(), body = ABOUT + STORE } = {}) => `<html><head>${head}</head><body><header>H</header><main>${body}</main></body></html>`;

test('a page without the Keystone layer comes back byte for byte', () => {
  const html = page({ head: SHELL });
  assert.equal(withModuleLook(html), html);
});

test('a Keystone page without a module section comes back byte for byte', () => {
  const html = page({ body: ABOUT });
  assert.equal(withModuleLook(html), html);
});

test('every module section is marked on its own opening tag, and nothing else moves', () => {
  const out = withModuleLook(page());
  assert.ok(out.includes(`${ABOUT}${STORE.replace('<section class="section alloro', '<section data-alloro-module-look class="section alloro')}`));
  assert.equal(out.split('<section data-alloro-module-look').length, 2, 'the nested plain section is not marked');
  assert.ok(!out.includes('<div data-alloro-module-look'), 'no wrapper: sibling selectors in site patches keep working');
  assert.ok(out.startsWith(`<html><head>${SHELL}${LAYER()}<style data-alloro-module-look>`), 'the module style goes right after the layer');
  const body = (html) => html.slice(html.indexOf('<body>')).replace(/ data-alloro-module-look/g, '');
  assert.equal(body(out), body(page()), 'the body differs only by the mark');
});

test('running it twice changes nothing the second time', () => {
  const once = withModuleLook(page());
  assert.equal(withModuleLook(once), once);
});

test('module kinds and the Members / Courses roots count; other sections and mentions do not', () => {
  for (const kind of ['store', 'store-product', 'booking', 'events', 'event', 'donation', 'campaign', 'campaign-thank-you', 'review']) {
    assert.ok(isModuleSectionTag(`<section class="section" data-section-kind="${kind}">`), kind);
  }
  assert.ok(isModuleSectionTag('<section class="alloro-members alloro-members-sign-in">'));
  assert.ok(isModuleSectionTag("<section class='alloro-courses alloro-courses-home'>"));
  assert.ok(!isModuleSectionTag('<section class="section" data-section-kind="hero">'));
  assert.ok(!isModuleSectionTag('<section class="alloro-members-account">'));
  assert.equal(markModuleSections('<section data-section-kind="hero"></section>'), null);
});

test('a section already marked is not marked twice', () => {
  assert.equal(markModuleSections('<section data-alloro-module-look data-section-kind="store"></section>'), null);
});

test('a module the site already styles in its own CSS is left as the site made it', () => {
  const patch = '<style>[data-section-kind="store"] [data-store-product].card{border:1px solid #ccc}</style>';
  const html = `<html><head>${patch}</head><body><section class="section" data-section-kind="store"></section><section class="section" data-section-kind="booking"></section></body></html>`;
  const marked = markModuleSections(html);
  assert.ok(marked.includes('<section class="section" data-section-kind="store">'));
  assert.ok(marked.includes('<section data-alloro-module-look class="section" data-section-kind="booking">'));
  assert.equal(markModuleSections(html.replace(/<section[^>]*booking[^>]*><\/section>/, '')), null);
});

test('the site\'s kind tests read like CSS: prefix, exact, members root; Alloro\'s own styles do not count', () => {
  const styled = (css, attrs = '') => readSiteStyles(`<style${attrs}>${css}</style>`).styles;
  assert.ok(styled('[data-section-kind^="store"] .x{}')('<section data-section-kind="store-product">'));
  assert.ok(!styled('[data-section-kind="store"] .x{}')('<section data-section-kind="store-product">'));
  assert.ok(styled('.alloro-members .btn{}')('<section class="alloro-members alloro-members-sign-in">'));
  assert.ok(!styled('.alloro-members-account{}')('<section class="alloro-members">'));
  assert.ok(!styled('.alloro-members .btn{}', ' data-alloro-members-default')('<section class="alloro-members">'));
  assert.ok(!styled('.alloro-members .btn{}', ' data-alloro-community-default')('<section class="alloro-members">'), 'the community default style is Alloro\'s own');
  assert.ok(!styled('[data-section-kind="store"]{}', ' data-keystone-layer="1.3.0"')('<section data-section-kind="store">'));
  assert.ok(styled('section[data-store] .h2{}')('<section data-section-kind="store">'), 'the Store section by its own attribute');
  assert.ok(styled('[data-store-products] article.card h3{}')('<section data-section-kind="store-thank-you">'));
  assert.ok(!styled('[data-store-header-cart] .h4{}')('<section data-section-kind="store">'), 'the header cart is not the section');
  assert.ok(!styled('section[data-store] .h2{}')('<section data-section-kind="booking">'));
});

test('the module sheet never sets a custom property the site\'s own CSS sets', () => {
  const site = readSiteStyles('<style>:root{--fs-h2: 3rem; --gap:2px}.x{width:var(--w)}</style><style data-keystone-layer="1">:root{--fs-h4:1px}</style>');
  assert.deepEqual([...site.customProperties].sort(), ['--fs-h2', '--gap']);
  const layer = '@scope ([data-keystone]){:scope{--fs-h2:2rem;--fs-h4:1.3rem;--gap:8px}.card{padding:1rem;margin:var(--gap)}}';
  const css = deriveModuleCss(layer, { isLayeredSite: false, rootDeclarations: '--gap:4px;--color-ink:initial;', siteProperties: site.customProperties });
  assert.ok(!css.includes('--fs-h2:') && !css.includes('--gap:'), css);
  assert.ok(css.includes('--fs-h4:1.3rem') && css.includes('margin:var(--gap)') && css.includes('--color-ink:initial'), css);
});

test('a site that insets its own container gets no side gutter on the section; other sites keep it', () => {
  assert.equal(withoutSectionGutter('.section, .section:where(:scope)', ' padding: var(--space-section) var(--gutter); color: red; '),
    'padding-block:var(--space-section) var(--space-section); color: red; ');
  assert.equal(withoutSectionGutter('.section', 'padding:1rem 2rem 3rem 4rem'), 'padding-block:1rem 3rem');
  assert.equal(withoutSectionGutter('.section .card', 'padding:1rem 2rem'), 'padding:1rem 2rem', 'only the section itself');
  const layer = '@scope ([data-keystone]){.section { padding: 6rem var(--gutter); }@media (min-width: 48rem){.section{padding:8rem 3rem}}}';
  assert.ok(deriveModuleCss(layer, { isLayeredSite: false, siteInsetsContainer: true }).includes('{padding-block:8rem 8rem}'));
  assert.ok(deriveModuleCss(layer, { isLayeredSite: false }).includes('{ padding: 6rem var(--gutter); }'));
  const insets = (css, attrs = '') => readSiteStyles(`<style${attrs}>${css}</style>`).insetsContainer;
  assert.ok(insets('.container {   width: min(100% - (var(--gutter) * 2), 1180px);   margin-inline: auto; }'));
  assert.ok(insets('.wrap .container{padding-inline:24px}'));
  assert.ok(insets('.x,.container{padding:0 1rem}'));
  assert.ok(!insets('.container{width:100%}@media (min-width:40rem){.container{max-width:40rem}}', ' data-tailwind-compiled'));
  assert.ok(!insets('.container{width:100%;max-width:1200px;margin:0 auto}'));
  assert.ok(!insets('.container-fluid{padding:0 1rem}'));
});

test('the booking calendar alone in its wide card is capped at 30rem; with times beside it the card keeps its width', () => {
  const css = deriveModuleCss(LAYER_CSS(), { isLayeredSite: true });
  assert.ok(css.includes(BOOKING_CALENDAR_CAP));
  assert.ok(BOOKING_CALENDAR_CAP.includes('[data-booking-body] .card:not(:has(> [data-booking-times]:not([hidden])))'));
  assert.ok(BOOKING_CALENDAR_CAP.endsWith('{max-width:30rem}'));
});

test('a pseudo-element sits after :where(), which takes none (the campaign meter fill)', () => {
  assert.deepEqual(splitPseudoElement('.bar::before'), ['.bar', '::before']);
  assert.deepEqual(splitPseudoElement('.x:after'), ['.x', ':after']);
  assert.deepEqual(splitPseudoElement('.x:hover'), ['.x:hover', '']);
  assert.equal(rewriteSelectorList('[data-campaign-bar]::before'),
    ':where([data-alloro-module-look] [data-campaign-bar])::before,:where([data-campaign-bar]:where([data-alloro-module-look]))::before');
  assert.equal(rootTwin('.x:after'), '.x:where(:scope):after');
});

test('no pseudo-element anywhere in the derived sheet sits inside :where() (the browser drops such a rule)', () => {
  const layer = '@scope ([data-keystone]){:scope::before{content:""}[data-campaign-bar]::before{width:var(--p)}.busy:after{content:""}' +
    '@media (min-width:48rem){.list li::marker{color:red}.countdown>span+span::before{content:":"}}.x::first-line,.y:hover::after{color:red}}';
  const css = deriveModuleCss(layer, { isLayeredSite: true });
  const pseudo = /::|:(?:before|after|first-line|first-letter)\b/;
  let found = 0;
  for (let at = css.indexOf(':where('); at !== -1; at = css.indexOf(':where(', at + 1)) {
    let depth = 0;
    let end = at + 6;
    for (; end < css.length; end += 1) {
      if (css[end] === '(') depth += 1;
      if (css[end] === ')' && (depth -= 1) === 0) break;
    }
    const inside = css.slice(at + 7, end);
    assert.ok(!pseudo.test(inside), `pseudo-element inside :where(${inside})`);
    found += 1;
  }
  assert.ok(found > 0 && /::before|::marker|:after|::first-line/.test(css), 'the fixture produced weightless pseudo-element rules');
});

test('a plain module heading takes the site heading face, weightless, on unlayered sites only (Tester round 3, A1)', () => {
  assert.equal(PLAIN_HEADING_FACE, ':where([data-alloro-module-look] :is(h1,h2,h3)){font-family:var(--font-heading)}');
  assert.ok(deriveModuleCss(LAYER_CSS(), { isLayeredSite: false }).startsWith(PLAIN_HEADING_FACE));
  assert.ok(!deriveModuleCss(LAYER_CSS(), { isLayeredSite: true }).includes(PLAIN_HEADING_FACE), 'a ported shell keeps its own heading rules, even in base');
});

test('corners stay the site\'s: no radius and no radius token', () => {
  assert.equal(withoutShape('padding:1rem;border-radius:8px;border-top-left-radius:2px;--radius-btn:0;color:red'), 'padding:1rem;color:red');
  const css = deriveModuleCss('@scope ([data-keystone]){:scope{--radius-btn:0}.btn{border-radius:var(--radius-btn);color:red}}', { isLayeredSite: false });
  assert.ok(!/radius/.test(css.replace(MEMBERS_FILL, '')), css);
});

test('a filled link button keeps a readable label against the site\'s own link colour, unless the site styles that class', () => {
  const rule = linkTextRule('.btn--primary', ':where([data-alloro-module-look] .btn--primary)', 'background:var(--color-primary);color:var(--color-on-primary)', new Set());
  assert.equal(rule, ':is(:where([data-alloro-module-look] .btn--primary)):is(a:link,a:visited,a){color:var(--color-on-primary)}');
  assert.equal(linkTextRule('.btn--primary', ':where(x)', 'background:red;color:white', new Set(['btn--primary'])), '', 'site styles the class');
  assert.equal(linkTextRule('.btn', ':where(x)', 'color:white', new Set()), '', 'no fill');
  assert.equal(linkTextRule('.btn--secondary', ':where(x)', ' background: transparent; color: var(--color-primary); border-color: var(--color-primary); ', new Set()), '', 'a ghost button is no fill: the site\'s link colour stays (Alloro events thank-you)');
  assert.equal(linkTextRule('.btn', ':where(x)', 'background:red', new Set()), '', 'no text colour');
  const css = deriveModuleCss('@scope ([data-keystone]){.btn--primary{background:var(--color-primary);color:var(--color-on-primary)}}', { isLayeredSite: true, siteClasses: new Set(['wrap']) });
  assert.ok(css.includes(':is(a:link,a:visited,a){color:var(--color-on-primary)}'), css);
});

test('on a ported shell an outline link button draws its border from its own text colour (Super Dave, 2026-12-03)', () => {
  const ghost = ' background: transparent; color: var(--color-primary); border-color: var(--color-primary); ';
  assert.equal(outlineLinkBorderRule(':where([data-alloro-module-look] .btn--secondary)', ghost), ':where(:is(:where([data-alloro-module-look] .btn--secondary)):is(a)){border-color:currentColor}');
  assert.equal(outlineLinkBorderRule(':where(x)', 'background:var(--color-primary);color:white;border-color:red'), '', 'a fill keeps its border');
  assert.equal(outlineLinkBorderRule(':where(x)', 'border-color:var(--color-primary)'), '', 'no text colour (a checked choice)');
  assert.equal(outlineLinkBorderRule(':where(x)', 'color:inherit;border-color:currentColor'), '', 'already from the text');
  assert.equal(outlineLinkBorderRule(':where(x)::after', 'color:red;border-color:red'), '', 'a pseudo-element is no link');
  const layer = '@scope ([data-keystone]){.btn--secondary { background: transparent; color: var(--color-primary); border-color: var(--color-primary); }.btn--primary{background:var(--color-primary);color:var(--color-on-primary);border-color:var(--color-primary)}}';
  const ported = deriveModuleCss(layer, { isLayeredSite: true });
  assert.ok(ported.includes(':where(:is(:where([data-alloro-module-look] .btn--secondary),:where(.btn--secondary:where([data-alloro-module-look]))):is(a)){border-color:currentColor}'), ported);
  assert.equal(ported.split('border-color:currentColor}').length - 1, 1, 'the filled button keeps its border');
  const plain = deriveModuleCss(layer, { isLayeredSite: false });
  assert.ok(!plain.includes(':is(a)){border-color:currentColor}'), 'a site that is not a ported shell is unchanged');
});

test('the Members button fill lives only in the module sheet, unlayered, so unmarked pages keep the floor outline', () => {
  const css = deriveModuleCss(LAYER_CSS(), { isLayeredSite: true });
  assert.ok(css.endsWith(MEMBERS_FILL));
  assert.ok(MEMBERS_FILL.startsWith('[data-alloro-module-look] button.alloro-members-button{'));
  const { getMembersDefaultStyle } = require('../dist/utils/members-default-style');
  assert.ok(getMembersDefaultStyle().includes('color:inherit;background:transparent;border:1.5px solid currentColor'));
});

test('unbalanced layer CSS leaves the page unchanged', () => {
  const html = page({ head: LAYER('@scope ([data-keystone]){ .btn { color: red; ') });
  assert.equal(withModuleLook(html), html);
});

test('on a ported shell the module rules sit in the site\'s own components layer, scoped to the marked section', () => {
  const css = deriveModuleCss(LAYER_CSS(), { isLayeredSite: true });
  assert.ok(css.startsWith('@layer components{'));
  assert.ok(!css.includes('@scope'), 'no scope proximity');
  assert.ok(css.endsWith('}'));
});

test('on a site with unlayered CSS the module rules are unlayered', () => {
  const css = deriveModuleCss(LAYER_CSS(), { isLayeredSite: false });
  assert.ok(!css.startsWith('@layer') && !css.includes('@scope'));
});

test('every rule weighs nothing, so any site rule wins and the layer only fills gaps', () => {
  const css = deriveModuleCss(LAYER_CSS(), { isLayeredSite: false });
  assert.ok(css.includes(':where([data-alloro-module-look] .section),:where(.section:where([data-alloro-module-look])){ padding-block: 6.5rem; }'), 'the marked section itself gets the floor');
  assert.ok(css.includes(':where([data-alloro-module-look] .container){'), 'the marked section stands in for .site-v2');
  assert.ok(!/\.lead\b|\.small\b/.test(css), 'the template text sizes are left out: module text keeps the site\'s sizes');
  assert.ok(!css.includes('.eyebrow'));
  assert.ok(css.includes(':where([data-alloro-module-look] .btn--primary),:where(.btn--primary:where([data-alloro-module-look])){ background: var(--color-primary)'));
  assert.ok(css.includes(':where([data-alloro-module-look] .section .btn){'));
  assert.ok(css.includes(':where([data-alloro-module-look] .choice:has(input:checked)),:where(.choice:has(input:checked):where([data-alloro-module-look])){'));
  assert.ok(css.includes('@media (min-width: 48rem){:where([data-alloro-module-look] .md\\:grid-cols-3),:where(.md\\:grid-cols-3:where([data-alloro-module-look])){'));
  assert.ok(!css.includes('font-size: 3rem'), 'inside @media too');
  assert.ok(css.includes(':where([data-alloro-module-look]){ --font-heading: Lora'), 'token blocks weigh nothing too');
  assert.ok(css.includes('@keyframes spin { to { transform: rotate(360deg); } }'));
  assert.ok(!css.includes('data-alloro-template-block'), 'block-root twins dropped');
  assert.ok(!css.includes('comment'), 'comments dropped');
  assert.ok(!css.includes('font-family:var(--font-body)}'), 'the base rule is dropped, so text inherits the site body');
  assert.ok(css.includes('--color-primary:#152f3d'), 'the site tokens stay');
  // Two weighted exceptions, by design: a filled link's label at a link rule's weight, and the unlayered Members fill.
  const selectors = css.replace(MEMBERS_FILL, '').replace(/@media[^{]*\{/g, '').match(/(?:^|})([^{}@]+)\{/g) || [];
  for (const rule of selectors) {
    const list = rule.replace(/^}/, '').replace(/\{$/, '');
    if (list.startsWith('@scope') || /^\s*(to|from|\d+%)\s*$/.test(list)) continue;
    if (/^:is\(:where\(.*\):is\(a:link,a:visited,a\)$/.test(list)) continue;
    for (const selector of list.split(/,(?![^(]*\))/)) assert.ok(selector.trim().startsWith(':where('), `weightless: ${selector}`);
  }
});

test('selector helpers', () => {
  assert.equal(rewriteSelectorList('a, .x:is(.a, .b) .small'), ':where([data-alloro-module-look] a),:where(a:where([data-alloro-module-look]))');
  assert.ok(isTypeScaleSelector('.small'));
  assert.ok(!isTypeScaleSelector('.h2'), 'headings stay');
  assert.ok(isTypeScaleSelector('.section--brand .eyebrow'));
  assert.ok(!isTypeScaleSelector('.small .btn'));
  assert.ok(!isTypeScaleSelector('.btn--primary'));
  assert.ok(!isTypeScaleSelector('.heading-x'));
  assert.equal(rewriteSelectorList(':scope:where([data-alloro-saved-block]) .container'), '');
  assert.equal(rootTwin('.btn::before'), '.btn:where(:scope)::before');
  assert.equal(rootTwin('a:is(.x .y)'), 'a:is(.x .y):where(:scope)', 'a combinator inside parentheses is not top level');
  assert.equal(rootTwin('.a > .b'), null);
  assert.equal(rootTwin(':scope'), null);
  assert.equal(blockEnd('a{b{"}"}}c', 1), 9);
});

test('readable button text: a failing primary gets the first colour that reads', () => {
  assert.equal(readableOnPrimary({ primary: '#0084D5', ink: '#292724', paper: '#FBF8F3' }), '#000000');
  assert.equal(readableOnPrimary({ primary: '#ed4082' }), '#000000');
  assert.equal(readableOnPrimary({ primary: '#ed4082', paper: '#111111' }), '#111111');
  assert.equal(readableOnPrimary({ primary: '#172128', paper: '#FBF8F3' }), null, 'white already reads: left alone');
  assert.equal(readableOnPrimary({ primary: '#172128', onPrimary: '#FBF8F3' }), null);
  assert.equal(readableOnPrimary({ primary: 'var(--navy)' }), null, 'a variable is never guessed');
  assert.equal(readableOnPrimary({ primary: '#777777', onPrimary: '#808080' }), '#000000', 'best when only black passes');
  assert.ok(Math.abs(contrastRatio(parseColor('#0084D5'), parseColor('#000')) - 5.26) < 0.01);
  assert.deepEqual(parseColor('rgb(23, 23, 23)'), { r: 23, g: 23, b: 23 });
  assert.equal(parseColor('rgba(0,0,0,.5)'), null);
});

test('the site colours come from the layer\'s own token block, not the template defaults', () => {
  assert.deepEqual(siteColorsFromLayer(LAYER_CSS(TOKENS('#0084D5', '#FFFFFF', '--color-paper:#FBF8F3;--color-ink:#292724;'))), {
    primary: '#0084D5', onPrimary: '#FFFFFF', paper: '#FBF8F3', ink: '#292724',
  });
  assert.equal(siteColorsFromLayer(LAYER_CSS('')).primary, undefined, 'only the template defaults: no site colours');
  assert.deepEqual(siteTokenDeclarations(LAYER_CSS('')), {});
  assert.deepEqual(siteTokenDeclarations(LAYER_CSS(TOKENS('#152f3d'))), {
    '--color-primary': '#152f3d', '--color-on-primary': '#FFFFFF', '--color-primary-soft': 'color-mix(in srgb,#152f3d 10%,transparent)',
  });
});

test('the template\'s own colours and fonts never show: whatever the site doesn\'t name is reset to the site\'s', () => {
  const reset = neutralTokenCss({ '--color-primary': '#152f3d', '--font-heading': 'Georgia, serif' });
  assert.ok(reset.includes('--color-paper:initial;'));
  assert.ok(reset.includes('--color-ink:initial;'));
  assert.ok(reset.includes('--color-line:color-mix(in srgb,currentColor 18%,transparent);'));
  assert.ok(reset.includes('--font-body:initial;'));
  assert.ok(!reset.includes('--font-heading'), 'a font the site names stays');
  assert.equal(neutralTokenCss({ '--color-paper': '#fff', '--color-ink': '#000', '--color-muted': '#555', '--color-line': '#ddd',
    '--color-surface-2': '#eee', '--color-accent': '#a00', '--color-on-accent': '#fff', '--font-heading': 'A', '--font-body': 'B' }), '');
  const out = withModuleLook(page());
  assert.ok(out.includes('--color-paper:initial;'), 'written on the marked section, after the template defaults');
  assert.ok(out.indexOf('--color-paper:initial;') > out.indexOf('<style data-alloro-module-look>'));
});

test('a failing primary gets readable text on marked sections only', () => {
  const html = page({ head: SHELL + LAYER(LAYER_CSS(TOKENS('#0084D5', '#FFFFFF', '--color-paper:#FBF8F3;--color-ink:#292724;'))) });
  const out = withModuleLook(html);
  assert.ok(out.includes('--color-on-primary:#000000;}}'));
  const passing = withModuleLook(page());
  assert.ok(!passing.includes('--color-on-primary:#000000;'));
});
