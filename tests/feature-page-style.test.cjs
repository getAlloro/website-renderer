const assert = require('node:assert/strict');
const { test } = require('node:test');
const { withFeaturePageStyle } = require('../dist/utils/feature-page-style');

const base = 'https://app.example.test/';
const feature = '<script defer src="' + base + 'api/imports/alloro-feature-pages-v1.js"></script>';
const section = kind => '<section class="module" data-section-kind="' + kind + '"></section>';
const page = body => '<html><body>' + body + '</body></html>';

test('generated feature pages without a wrapper get only the app presentation', () => {
  for (const kind of ['store', 'store-product', 'store-thank-you', 'booking', 'event', 'events', 'event-thanks',
    'donation', 'donation-list', 'donation-thank-you', 'campaign-list', 'campaign', 'campaign-meter', 'campaign-thank-you']) {
    const body = section(kind);
    const styled = withFeaturePageStyle(page(body), base);
    assert.equal(styled, page(body + feature), kind);
    assert.equal(withFeaturePageStyle(styled, base), styled);
  }
});

test('several modules in a fragment share a single deferred script', () => {
  const html = section('booking') + section('events');
  assert.equal(withFeaturePageStyle(html, base), html + feature);
});

test('existing loaders, standalone member pages, reviews and plain pages stay byte-identical', () => {
  for (const html of [page('<script src="/api/imports/alloro-store-v2.js"></script>' + section('events')),
    section('review'), section('custom'), '<section class="alloro-members"></section>', '<h1>Shop</h1>',
    '<style>[data-section-kind="booking"]{margin:0}</style>']) {
    assert.equal(withFeaturePageStyle(html, base), html);
  }
});

test('no page-supplied origin and no unsafe or invalid configured address', () => {
  const html = section('events');
  for (const origin of ['', 'file:///tmp/foo', 'https://user@example.test', 'data:text/plain,untrusted']) {
    assert.equal(withFeaturePageStyle(html, origin), html);
  }
  assert.equal(withFeaturePageStyle(html, 'http://localhost:3456'), html + feature.replace(base, 'http://localhost:3456/'));
});
