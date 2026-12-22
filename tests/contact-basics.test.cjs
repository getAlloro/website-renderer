const assert = require('node:assert/strict');
const { test } = require('node:test');

const cb = require('../dist/utils/contactBasics');
const { serializeJsonLd } = require('../dist/utils/renderer');

const PAGE = '<html><head><title>Biz</title></head><body><main>Hi</main></body></html>';
const LD = /<script type="application\/ld\+json" data-alloro-contact-basics-schema>([\s\S]*?)<\/script>/g;
const ld = (html) => [...html.matchAll(LD)].map((m) => JSON.parse(m[1]));

const LOCATION = cb.locationFromBusinessData({
  name: 'Smith Dental',
  phone: '(555) 123-4567',
  categories: ['Endodontist'],
  address: { street: '1 Main St', suite: 'Ste 2', city: 'Springfield', state: 'IL', zip: '62701', country: 'US' },
  hours: { monday: { open: '08:00', close: '17:00' }, sunday: null },
});
const FACTS = { businessName: 'Smith Dental', locations: [LOCATION], contactPath: '/contact' };

test('home page gets one LocalBusiness block with name, address, phone and hours', () => {
  const out = cb.applyContactBasics(PAGE, FACTS, { path: '/', schemaJson: [{ '@type': 'Organization', name: 'Smith Dental' }] }, 'smith.test', serializeJsonLd);
  const [node] = ld(out);
  assert.equal(node['@type'], 'Dentist');
  assert.equal(node.name, 'Smith Dental');
  assert.equal(node.address.streetAddress, '1 Main St, Ste 2');
  assert.equal(node.address.addressLocality, 'Springfield');
  assert.equal(node.telephone, '(555) 123-4567');
  assert.equal(node.url, 'https://smith.test/');
  assert.deepEqual(node.openingHoursSpecification, [
    { '@type': 'OpeningHoursSpecification', dayOfWeek: 'https://schema.org/Monday', opens: '08:00', closes: '17:00' },
  ]);
});

test('no block when the page already describes the business with an address and a phone', () => {
  const schema = [{ '@type': 'Organization', subOrganization: [{ '@type': 'Dentist', address: 'x', telephone: 'y' }] }];
  assert.equal(ld(cb.applyContactBasics(PAGE, FACTS, { path: '/', schemaJson: schema }, 'smith.test', serializeJsonLd)).length, 0);
});

test('no block on inner pages, and no address without a street address on file', () => {
  assert.equal(ld(cb.applyContactBasics(PAGE, FACTS, { path: '/about', schemaJson: [] }, 's.test', serializeJsonLd)).length, 0);
  const noStreet = { ...FACTS, locations: [{ ...LOCATION, street: null }] };
  const [node] = ld(cb.applyContactBasics(PAGE, noStreet, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd));
  assert.equal(node.address, undefined, 'the smaller node never carries a made-up address');
  assert.equal(node.telephone, '(555) 123-4567');
});

test('the bar carries a call link and a message link, before </body>, once', () => {
  const out = cb.applyContactBasics(PAGE, FACTS, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd);
  assert.match(out, /<a class="alloro-cb__call" href="tel:\+15551234567" aria-label="Call \(555\) 123-4567">Call<span class="alloro-cb__num">&nbsp;\(555\) 123-4567<\/span><\/a>/);
  assert.match(out, /<a class="alloro-cb__msg" href="\/contact">Send a message<\/a><\/nav>\n<\/body>/);
  assert.equal(cb.applyContactBasics(out, FACTS, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd), out);
});

test('no message link on the contact page itself; a phone already on the page is used when none is on file', () => {
  const facts = { businessName: 'X', category: 'Plumber', locations: [], contactPath: '/contact' };
  const page = PAGE.replace('Hi', '<a href="tel:+18005550100">call</a>');
  const out = cb.applyContactBasics(page, facts, { path: '/contact', schemaJson: [] }, 's.test', serializeJsonLd);
  assert.match(out, /href="tel:\+18005550100" aria-label="Call \(800\) 555-0100"/);
  assert.doesNotMatch(out, /Send a message/);
});

test('nothing real to link to: no bar, and only the name-level schema', () => {
  const facts = { businessName: 'X', locations: [], contactPath: null };
  const out = cb.applyContactBasics(PAGE, facts, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd);
  assert.ok(!out.includes('alloro-cb'));
  assert.deepEqual(ld(out).map((n) => n['@type']), ['Organization']);
  assert.equal(cb.applyContactBasics(PAGE, { businessName: null, locations: [], contactPath: null }, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd), PAGE);
});

test('a stored name cannot close the script element or break the bar markup', () => {
  const hostile = { ...FACTS, businessName: 'A</script><b>"x', locations: [{ ...LOCATION, name: 'A</script><b>"x' }] };
  const out = cb.applyContactBasics(PAGE, hostile, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd);
  assert.equal((out.match(/<\/script>/g) || []).length, 1);
  assert.match(out, /aria-label="Contact A&lt;\/script&gt;&lt;b&gt;&quot;x"/);
});

test('a mistyped tel: link never breaks the page: no Call button, the contact link still shows', () => {
  assert.equal(cb.phoneFromHtml('<a href="tel:+1%2">Call</a>'), null);
  const page = PAGE.replace('Hi', '<a href="tel:+1%2">Call</a>');
  const facts = { ...FACTS, locations: [{ ...LOCATION, phone: null }] };
  const out = cb.applyContactBasics(page, facts, { path: '/', schemaJson: [] }, 's.test', serializeJsonLd);
  assert.ok(!out.includes('class="alloro-cb__call"'));
  assert.match(out, /class="alloro-cb__msg" href="\/contact"/);
});
