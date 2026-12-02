// The site's own content column, copied onto module containers (src/utils/module-look-column.ts). Synthetic markup only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { headerClasses, columnDeclarations, columnRulesFor, siteColumnCss } = require('../dist/utils/module-look-column');

const T = ':where([data-alloro-module-look] .container)';
const SHELL_CSS = '.wrap{max-width:1120px;margin:0 auto;padding:0 40px;box-sizing:border-box}.hdr{display:flex}@media (max-width:820px){.wrap{padding:0 22px}.nav{display:none}}';
const PAGE = '<html><body><header class="site-header"><div class="wrap hdr"><a class="logo">L</a></div></header><main></main></body></html>';

test('the header\'s classes are read in order', () => {
  assert.deepEqual(headerClasses(PAGE), ['site-header', 'wrap', 'hdr', 'logo']);
  assert.deepEqual(headerClasses('<main class="x"></main>'), []);
});

test('only box declarations are copied, shorthands split to the sides', () => {
  assert.equal(columnDeclarations('max-width:1120px;margin:0 auto;padding:0 40px;box-sizing:border-box;display:flex;color:red'),
    'max-width:1120px;margin-inline:auto auto;padding-inline:40px 40px;box-sizing:border-box');
  assert.equal(columnDeclarations('width:100%;margin:0'), '', 'a full width and no auto margin say nothing about a column');
  assert.equal(columnDeclarations('width:min(1280px,calc(100% - 96px));margin:auto'), 'width:min(1280px,calc(100% - 96px));margin-inline:auto auto');
});

test('the column rules follow the site into its media queries', () => {
  assert.equal(columnRulesFor(SHELL_CSS, 'wrap', T),
    `${T}{max-width:1120px;margin-inline:auto auto;padding-inline:40px 40px;box-sizing:border-box}@media (max-width:820px){${T}{padding-inline:22px 22px}}`);
  assert.equal(columnRulesFor(SHELL_CSS, 'hdr', T), '');
});

test('a site that insets its container or pads its sections gets no column of ours', () => {
  assert.ok(siteColumnCss(PAGE, SHELL_CSS, T, false).startsWith(`${T}{max-width:1120px`));
  assert.equal(siteColumnCss(PAGE, SHELL_CSS, T, true), '');
  assert.equal(siteColumnCss(PAGE, `${SHELL_CSS}section{padding:100px 28px}`, T, false), '');
  assert.equal(siteColumnCss(PAGE, '.hdr{display:flex}', T, false), '', 'no header class sets a width');
  assert.equal(siteColumnCss(PAGE, '@media (max-width:900px){.wrap{padding:0}}', T, false), '', 'a media condition is not a width');
});

test('a ported shell that keeps its CSS in @layer components still gives its column (Tester round 3, A4)', () => {
  const layered = `@layer theme, base, components, utilities;\n@layer components {\n${SHELL_CSS}\n}`;
  assert.equal(columnRulesFor(layered, 'wrap', T), columnRulesFor(SHELL_CSS, 'wrap', T));
  assert.equal(columnRulesFor('@import url(x.css);.wrap{max-width:900px}', 'wrap', T), `${T}{max-width:900px}`, 'a statement before is not a prelude');
  assert.ok(siteColumnCss(PAGE, layered, T, false).startsWith(`${T}{max-width:1120px`));
  assert.equal(siteColumnCss(PAGE, `@layer components{section{padding:0 28px}${SHELL_CSS}}`, T, false), '', 'section padding first in a layer still counts');
});

test('the site column sits outside the components layer, so compiled Tailwind utilities cannot outweigh it', () => {
  const { deriveModuleCss } = require('../dist/utils/module-look-css');
  const col = `${T}{max-width:1120px}`;
  const css = deriveModuleCss('@scope ([data-keystone]){.card{padding:1rem}}', { isLayeredSite: true, columnCss: col });
  const layerEnd = css.indexOf('}}', css.indexOf('@layer components{'));
  assert.ok(css.indexOf(col) > layerEnd, css);
});
