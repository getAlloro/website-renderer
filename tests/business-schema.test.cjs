const assert = require('node:assert/strict');
const { test } = require('node:test');

const cb = require('../dist/utils/contactBasics');
const { serializeJsonLd } = require('../dist/utils/renderer');

const PAGE = '<html><head><title>Biz</title></head><body><main>Hi</main></body></html>';
const LD = /<script type="application\/ld\+json" data-alloro-contact-basics-schema>([\s\S]*?)<\/script>/g;
const ld = (html) => [...html.matchAll(LD)].map((m) => JSON.parse(m[1]));
const apply = (facts, schemaJson = null, path = '/', html = PAGE) =>
  cb.applyBusinessSchema(html, facts, { path, schemaJson }, 'biz.test', serializeJsonLd);

test('the switch is on only for the exact string "true"', () => {
  assert.equal(cb.isBusinessSchemaEnabled({}), false);
  assert.equal(cb.isBusinessSchemaEnabled({ SITE_BUSINESS_SCHEMA_ENABLED: '1' }), false);
  assert.equal(cb.isBusinessSchemaEnabled({ SITE_BUSINESS_SCHEMA_ENABLED: 'true' }), true);
});

test('a business with an address gets the full block and never the bar', () => {
  const loc = cb.locationFromBusinessData({ name: 'Smith Dental', phone: '555-123-4567', categories: ['Orthodontist'], address: { street: '1 Main St', city: 'Springfield' } });
  const out = apply({ businessName: 'Smith Dental', locations: [loc], contactPath: '/contact' });
  const [node] = ld(out);
  assert.equal(node['@type'], 'Dentist');
  assert.equal(node.address.streetAddress, '1 Main St');
  assert.ok(!out.includes('data-alloro-contact-basics"') && !out.includes('alloro-cb'), 'schema only, no visible bar');
});

test('⛔ a service-area business with no address gets type, name and its real phone, and no address', () => {
  const loc = cb.locationFromBusinessData({ name: 'Example Endo', phone: '(555) 222-3333', categories: ['Endodontist'] });
  const [node] = ld(apply({ businessName: 'Example Endo', locations: [loc], contactPath: null }));
  assert.deepEqual(node, { '@context': 'https://schema.org', '@type': 'Dentist', name: 'Example Endo', url: 'https://biz.test/', telephone: '(555) 222-3333' });
});

test('⛔ an author or brand with no category is an Organization, never a made-up LocalBusiness', () => {
  const [node] = ld(apply({ businessName: 'Example Author', category: null, locations: [], contactPath: null }));
  assert.equal(node['@type'], 'Organization');
  assert.equal(node.address, undefined);
  assert.equal(node.telephone, undefined);
});

test('a phone the owner already put on the page is used; a junk one is not', () => {
  const html = PAGE.replace('Hi', '<a href="tel:+15554445555">Call</a>');
  assert.equal(ld(apply({ businessName: 'X', locations: [], contactPath: null }, null, '/', html))[0].telephone, '+15554445555');
  const junk = PAGE.replace('Hi', '<a href="tel:12">Call</a>');
  assert.equal(ld(apply({ businessName: 'X', locations: [], contactPath: null }, null, '/', junk))[0].telephone, undefined);
});

test('categories map to the right type', () => {
  assert.equal(cb.businessType('Plumber'), 'Plumber');
  assert.equal(cb.businessType('Flooring contractor'), 'HomeAndConstructionBusiness');
  assert.equal(cb.businessType('Retaining wall supplier'), 'HomeAndConstructionBusiness');
  assert.equal(cb.businessType('Software company'), 'Organization');
  assert.equal(cb.businessType('Florist'), 'LocalBusiness');
  assert.equal(cb.businessType(null), 'Organization');
});

test('nothing is added off the home page, when the page already names the business, or with no name at all', () => {
  const facts = { businessName: 'X', locations: [], contactPath: null };
  assert.equal(apply(facts, null, '/about'), PAGE);
  assert.equal(apply(facts, [{ '@type': 'Organization', name: 'X Inc' }]), PAGE);
  assert.equal(apply({ businessName: null, locations: [], contactPath: null }), PAGE);
});

test('running twice adds one block, not two', () => {
  const facts = { businessName: 'X', locations: [], contactPath: null };
  assert.equal(ld(apply(facts, null, '/', apply(facts))).length, 1);
});

test('a block the template already put in the page counts, so nothing is duplicated', () => {
  const html = PAGE.replace('</head>', '<script type="application/ld+json">{"@type":"Organization","name":"X"}</script></head>');
  assert.equal(apply({ businessName: 'X', locations: [], contactPath: null }, null, '/', html), html);
});

test('⛔ no call / contact bar on a nonprofit, author, online brand or product, even with the per-site switch on', () => {
  const phone = cb.locationFromBusinessData({ name: 'Brand', phone: '(555) 222-3333' });
  for (const facts of [
    { businessName: 'Example Nonprofit', category: null, locations: [phone], contactPath: '/contact' },
    { businessName: 'Example Product', category: null, locations: [], contactPath: '/contact' },
    { businessName: 'Alloro', category: 'Software company', locations: [], contactPath: '/contact' },
  ]) {
    const out = cb.applyContactBasics(PAGE, facts, { path: '/', schemaJson: null }, 'b.test', serializeJsonLd);
    assert.ok(!out.includes('alloro-cb'), facts.businessName);
  }
});
