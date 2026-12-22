const assert = require('node:assert/strict');
const { test } = require('node:test');

const { renderPage } = require('../dist/utils/renderer');
const fsl = require('../dist/utils/firstScreenLoading');

const WRAPPER = '<html><head><title>Practice</title></head><body>{{slot}}</body></html>';
const HEADER = '<header><img src="https://cdn.test/logo.png" alt="Logo"></header>';
const FOOTER = '<footer><img src="https://cdn.test/badge.png" alt="Badge"></footer>';
// The hero is a CSS background on the first section.
const HERO_BG = `<section class="hero" style="background-image: linear-gradient(rgba(0,0,0,.5),rgba(0,0,0,.5)), url('https://cdn.test/hero.webp')"><h1>Your best smile</h1></section>`;
// The hero is an <img> in the first section.
const HERO_IMG = '<section class="hero"><img src="https://cdn.test/hero-img.webp" alt="Hero"><h1>Root canals</h1></section>';
const BELOW = '<section><img src="https://cdn.test/team.webp" alt="Team"><img loading="eager" src="https://cdn.test/keep.webp" alt="Keep"></section>';

function render(first, env) {
  const prior = process.env.FIRST_SCREEN_LOADING_ENABLED;
  if (env === undefined) delete process.env.FIRST_SCREEN_LOADING_ENABLED;
  else process.env.FIRST_SCREEN_LOADING_ENABLED = env;
  try {
    return renderPage(WRAPPER, HEADER, FOOTER, [{ name: 'hero', content: first }, { name: 'team', content: BELOW }]);
  } finally {
    if (prior === undefined) delete process.env.FIRST_SCREEN_LOADING_ENABLED;
    else process.env.FIRST_SCREEN_LOADING_ENABLED = prior;
  }
}

test('switch absent or not exactly "true": the page is byte-identical to before', () => {
  const off = render(HERO_BG, undefined);
  assert.equal(render(HERO_BG, 'TRUE'), off);
  assert.equal(render(HERO_BG, '1'), off);
  assert.ok(!off.includes('loading="lazy"'));
  assert.ok(!off.includes('rel="preload"'));
});

test('CSS-background hero: preloaded from <head>, before </head>', () => {
  const html = render(HERO_BG, 'true');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.includes('<link rel="preload" as="image" href="https://cdn.test/hero.webp" fetchpriority="high">'));
});

test('<img> hero: high priority, never lazy', () => {
  const html = render(HERO_IMG, 'true');
  assert.ok(html.includes('<img fetchpriority="high" src="https://cdn.test/hero-img.webp"'));
  assert.ok(!/<img[^>]*loading="lazy"[^>]*hero-img/.test(html));
});

test('below the first section and the footer: lazy; an explicit loading choice is kept', () => {
  const html = render(HERO_BG, 'true');
  assert.ok(html.includes('<img loading="lazy" decoding="async" src="https://cdn.test/team.webp"'));
  assert.ok(html.includes('<img loading="lazy" decoding="async" src="https://cdn.test/badge.png"'));
  assert.ok(html.includes('<img loading="eager" src="https://cdn.test/keep.webp"'));
  assert.ok(!html.includes('loading="lazy" decoding="async" loading='));
});

test('header logo is left alone', () => {
  const html = render(HERO_BG, 'true');
  assert.ok(html.includes('<header><img src="https://cdn.test/logo.png" alt="Logo"></header>'));
});

test('a hero URL cannot break out of the preload attribute', () => {
  const out = fsl.injectHeroPreload('<head></head>', 'https://cdn.test/a"onload="x.webp');
  assert.ok(out.includes('href="https://cdn.test/a&quot;onload=&quot;x.webp"'));
});

test('no background and no <img> in the first section: nothing injected', () => {
  const html = render('<section><h1>Text only</h1></section>', 'true');
  assert.ok(!html.includes('rel="preload"'));
});
