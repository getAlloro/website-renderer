const assert = require('node:assert/strict');
const { beforeEach, after, test } = require('node:test');
const database = require('../dist/lib/db');
const original = database.getDb;
let rows, calls, fails;
database.getDb = () => table => {
  const call = { table, joins: [], where: [], ids: [] }; calls.push(call);
  const chain = {
    join: (...args) => { call.joins.push(args); return chain; },
    where: value => { call.where.push(value); return chain; },
    whereIn: (column, ids) => { call.ids = [column, ids]; return chain; },
    select: (...args) => { call.select = args; return chain; },
    then: (resolve, reject) => (fails ? Promise.reject(Error('synthetic schema/read failure')) : Promise.resolve(rows)).then(resolve, reject),
  };
  return chain;
};
after(() => { database.getDb = original; });
beforeEach(() => { rows = []; calls = []; fails = false; });
const { resolveBookingBlockAudience } = require('../dist/services/booking-block.service');
const project = { id: 'owned-project', organization_id: 45 };
const marker = ' data-alloro-members-only="true"';
const block = (slug = 'intro', extra = '') => `<section data-section-kind="booking-item" data-booking data-booking-service="${slug}"${extra}><h2>Literal $$ $& $\'</h2></section>`;

test('pages without Booking item roots stay byte-identical without a database read', async () => {
  const html = `<section data-booking>Public /book</section><div data-booking-service="intro">Other</div>`;
  assert.equal(await resolveBookingBlockAudience(html, project), html); assert.equal(calls.length, 0);
});
test('an old cached unmarked block switches private and back using a fresh scoped statement each time', async () => {
  const html = `<p>before $$</p>${block()}<p>after $&</p>`;
  rows = [{ slug: 'intro', audience: 'everyone' }];
  assert.equal(await resolveBookingBlockAudience(html, project), html);
  rows = [{ slug: 'intro', audience: 'members' }];
  const privateHtml = await resolveBookingBlockAudience(html, project);
  assert.equal(privateHtml, html.replace('data-booking-service="intro"', `data-booking-service="intro"${marker}`));
  rows = [{ slug: 'intro', audience: 'everyone' }];
  assert.equal(await resolveBookingBlockAudience(privateHtml, project), html);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].table, 'booking_services as service');
  assert.deepEqual(calls[0].where, [{ 'project.id': project.id, 'service.organization_id': 45 }]);
  assert.deepEqual(calls[0].ids, ['service.slug', ['intro']]);
  assert.deepEqual(calls[0].joins, [['website_builder.projects as project', 'project.organization_id', 'service.organization_id']]);
});
for (const policy of ['members', 'groups', 'future-policy', null, undefined]) {
  test(`unsupported/missing audience remains private (${policy})`, async () => {
    rows = policy === undefined ? [] : [{ slug: 'intro', audience: policy }];
    assert.equal(await resolveBookingBlockAudience(block(), project), block('intro', marker));
  });
}
test('schema/query failures and missing organization never downgrade an existing root', async () => {
  fails = true;
  assert.equal(await resolveBookingBlockAudience(block(), project), block('intro', marker));
  calls = []; fails = false; rows = [{ slug: 'intro', audience: 'everyone' }];
  assert.equal(await resolveBookingBlockAudience(block(), { ...project, organization_id: null }), block('intro', marker));
  assert.equal(calls.length, 0);
});
test('comments, raw-text mentions, quoted angle brackets and sibling markup retain their exact bytes', async () => {
  rows = [{ slug: 'intro', audience: 'members' }];
  const prefix = `<!-- ${block()} --><script>const example=${JSON.stringify(block())};</script><style>/* ${block()} */</style><textarea>${block()}</textarea><title>${block()}</title>`;
  const html = prefix + block('intro', ` title='literal > data-alloro-members-only="example"'`) + '<footer>$$</footer>';
  const expected = prefix + block('intro', ` title='literal > data-alloro-members-only="example"'${marker}`) + '<footer>$$</footer>';
  assert.equal(await resolveBookingBlockAudience(html, project), expected);
  assert.deepEqual(calls[0].ids[1], ['intro']);
});
test('only the root marker changes; malformed and repeated service identities fail private without SQL casts', async () => {
  const html = block('bad&quot;slug') + block('intro', ' data-booking-service="second"') + block('');
  const result = await resolveBookingBlockAudience(html, project);
  assert.equal((result.match(/data-alloro-members-only="true"/g) || []).length, 3); assert.equal(calls.length, 0);
});
test('all stale duplicate root markers are replaced without touching similarly named attributes', async () => {
  const html = block('intro', ` data-alloro-members-only='false' data-alloro-members-only="true" data-extra-alloro-members-only="keep"`);
  assert.equal(await resolveBookingBlockAudience(html, project), block('intro', ` data-extra-alloro-members-only="keep"${marker}`));
});
test('one bounded query handles duplicate roots; excess distinct services remain private', async () => {
  rows = Array.from({ length: 100 }, (_, i) => ({ slug: `service-${i}`, audience: 'everyone' }));
  const html = Array.from({ length: 110 }, (_, i) => block(`service-${i}`)).join('') + block('service-0');
  const result = await resolveBookingBlockAudience(html, project);
  assert.equal(calls.length, 1); assert.equal(calls[0].ids[1].length, 100);
  assert.equal((result.match(/data-alloro-members-only="true"/g) || []).length, 10);
});
