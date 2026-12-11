const assert = require('node:assert/strict');
const { test } = require('node:test');
const { injectSeoMeta } = require('../dist/utils/renderer');

const literal = "Profile $$ $& $` $' <img src=x onerror=unsafe>";
const escaped = literal.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tags = [
  '<title>Old title</title>',
  '<meta name="description" content="old">',
  '<meta property="og:title" content="old">',
  '<meta property="og:description" content="old">',
  '<link rel="canonical" href="https://old.example/">',
];
for (const existing of [true, false]) {
  test(`SEO ${existing ? 'replacement' : 'injection'} preserves profile text literally and keeps one document`, () => {
    const html = `<html><head>${existing ? tags.join('') : ''}</head><body><p>BODY_SENTINEL</p></body></html>`;
    const result = injectSeoMeta(html, {
      meta_title: literal,
      meta_description: literal,
      og_title: literal,
      og_description: literal,
      canonical_url: 'https://example.test/profile/$$-$&-$`',
    });
    assert.ok(result.includes(`<title>${escaped}</title>`));
    assert.ok(result.includes(`<meta name="description" content="${escaped}">`));
    assert.ok(result.includes(`<meta property="og:title" content="${escaped}">`));
    assert.ok(result.includes(`<meta property="og:description" content="${escaped}">`));
    assert.ok(result.includes('<link rel="canonical" href="https://example.test/profile/$$-$&amp;-$`">'));
    assert.equal(result.split('BODY_SENTINEL').length - 1, 1);
    assert.equal(result.split('<body>').length - 1, 1);
    assert.ok(!result.includes('<img src=x onerror=unsafe>'));
  });
}
test('self-derived canonical/og URL keep literal dollar patterns in the request path', () => {
  const result = injectSeoMeta('<html><head></head><body>ONLY_BODY</body></html>', null,
    { host: 'example.test', path: '/staff/profile-$$-$&-$`' });
  assert.ok(result.includes('<link rel="canonical" href="https://example.test/staff/profile-$$-$&amp;-$`">'));
  assert.ok(result.includes('<meta property="og:url" content="https://example.test/staff/profile-$$-$&amp;-$`">'));
  assert.equal(result.split('ONLY_BODY').length - 1, 1);
});
