const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { compile, optimize } = require('@tailwindcss/node');

const { extractCandidates } = require('../dist/utils/tailwind');

// The renderer's own compiler setup, built here so the compile checks need no Redis: the module's
// compile path always goes through the cache. Keep in sync with getCompiler + compileCss in
// src/utils/tailwind.ts. A fresh compiler per call: build() is cumulative inside one compiler, so a
// shared one would carry rules from an earlier call into a later one and hide a real difference.
async function compileCss(candidates) {
  const compiler = await compile('@import "tailwindcss";', {
    base: path.dirname(require.resolve('tailwindcss/package.json')),
    onDependency: () => {},
  });
  return optimize(compiler.build(candidates), { minify: true }).code;
}

// The scan before this fix: it stopped at the first quote of either kind.
const OLD_CLASS_ATTR_RE = /(?:class|className)\s*=\s*["']([^"']+)["']/gi;
function oldExtractCandidates(html) {
  const candidates = new Set();
  let match;
  while ((match = OLD_CLASS_ATTR_RE.exec(html)) !== null) {
    for (const cls of match[1].split(/\s+/)) {
      if (cls.trim()) candidates.add(cls.trim());
    }
  }
  OLD_CLASS_ATTR_RE.lastIndex = 0;
  return Array.from(candidates);
}

const QUOTED_FONT_CLASS =
  `<p class="font-['DM_Sans',sans-serif] text-[0.8rem] max-w-[360px] text-right">We are committed to responding.</p>`;

test('a single quote inside a double-quoted class keeps every class after it', () => {
  const candidates = extractCandidates(QUOTED_FONT_CLASS);
  assert.deepEqual(candidates, ["font-['DM_Sans',sans-serif]", 'text-[0.8rem]', 'max-w-[360px]', 'text-right']);
  assert.ok(!candidates.includes('font-['));
});

test('a double quote inside a single-quoted class keeps every class after it', () => {
  assert.deepEqual(extractCandidates(`<span class='content-["x"] p-4'></span>`), ['content-["x"]', 'p-4']);
});

test('plain class and className attributes read as before; an empty class gives nothing', () => {
  assert.deepEqual(extractCandidates('<div className="a b"></div>'), ['a', 'b']);
  assert.deepEqual(extractCandidates('<div class="a b"></div>'), ['a', 'b']);
  assert.deepEqual(extractCandidates("<div class='a b'></div>"), ['a', 'b']);
  assert.deepEqual(extractCandidates('<div class=""></div>'), []);
});

test('two attributes in one string read in full, and a second call gives the same result', () => {
  const html = `<div class="flex gap-2"><p class='text-sm font-bold'>x</p></div>`;
  const expected = ['flex', 'gap-2', 'text-sm', 'font-bold'];
  assert.deepEqual(extractCandidates(html), expected);
  assert.deepEqual(extractCandidates(html), expected);
});

test('the compiled CSS for the quoted-font class has its width, alignment and font', async () => {
  const css = await compileCss(extractCandidates(QUOTED_FONT_CLASS));
  assert.match(css, /max-width:360px/);
  assert.match(css, /text-align:right/);
  assert.match(css, /DM Sans/);
});

test('site chrome whose inline script builds class strings compiles to the same CSS as before', async () => {
  const chrome = [
    '<header class="flex items-center p-4"><nav class="gap-2">Menu</nav></header>',
    '<div class="vc-cal"></div>',
    '<script>',
    "  cell.innerHTML = '<span class=\"x-day' + (a?' is-today':'') + '\">' + d + '</span>';",
    "  row.innerHTML = '<td class=\"vc-cal__day' + (iso(dt)===iso(today)?' is-today':'') + '\"></td>';",
    '</script>',
    '<footer class="mt-8 text-sm">Footer</footer>',
  ].join('\n');
  const oldCandidates = oldExtractCandidates(chrome);
  const newCandidates = extractCandidates(chrome);
  // The candidate sets differ (the new scan reads the script's tokens), but Tailwind makes no CSS from them.
  assert.notDeepEqual([...newCandidates].sort(), [...oldCandidates].sort());
  assert.equal(await compileCss(newCandidates), await compileCss(oldCandidates));
});
