const assert = require('node:assert/strict');
const { after, beforeEach, test } = require('node:test');

// The switches at page level: the real page assembly runs, only the database is synthetic.
const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const { assembleResolvedHtml } = require('../dist/routes/site');

const original = { getDb: database.getDb, getRedis: redis.getRedis, schema: process.env.SITE_BUSINESS_SCHEMA_ENABLED };
let tables, failing;
function query(expression) {
  const name = String(expression).replace(/ as \w+$/, '');
  tables.push(name);
  const rows = () => {
    if (failing === name) throw new Error('synthetic read failure');
    if (name === 'public.locations') return [{ business_data: { name: 'Example Dental', phone: '(555) 123-4567', categories: ['Dentist'], address: { street: '1 Main St', city: 'Springfield' } } }];
    if (name === 'pages') return [{ path: '/contact' }];
    return [];
  };
  const chain = new Proxy({}, { get: (_t, key) => {
    if (key === 'then') return (ok, fail) => Promise.resolve().then(rows).then(ok, fail);
    if (key === 'first') return async () => rows()[0];
    return () => chain;
  } });
  return chain;
}
query.raw = () => '1';
query.fn = { now: () => '2026-01-01' };
database.getDb = () => query;
redis.getRedis = () => ({ get: async () => null, set: async () => 'OK' });
beforeEach(() => { tables = []; failing = null; delete process.env.SITE_BUSINESS_SCHEMA_ENABLED; });
after(() => {
  database.getDb = original.getDb;
  redis.getRedis = original.getRedis;
  if (original.schema === undefined) delete process.env.SITE_BUSINESS_SCHEMA_ENABLED;
  else process.env.SITE_BUSINESS_SCHEMA_ENABLED = original.schema;
});

const PAGE = { id: 'page-a', path: '/', status: 'published', seo_data: null, sections: [{ name: 'main', content: '<main><h1>Hello</h1></main>' }] };
const project = (extra = {}) => ({ id: 'site-a', organization_id: 7, template_id: null, header: '<header>Top</header>', footer: '<footer>End</footer>',
  wrapper: '<!doctype html><html><head><title>Example</title></head><body>{{slot}}</body></html>', ...extra });
const render = (site, guardian) => assembleResolvedHtml(site, PAGE, 'example.test', false, undefined, guardian);
const added = (html) => /alloro-cb|data-alloro-contact-basics/.test(html);

test('switch off: the page is the same as when the column does not exist, and nothing extra is read', async () => {
  const absent = await render(project());
  assert.equal(added(absent), false);
  assert.equal(tables.includes('public.locations'), false);
  for (const value of [false, null, 'true', 1]) assert.equal(await render(project({ contact_basics_enabled: value })), absent);
});

test('switch on: the home page gains the business block and the bar', async () => {
  const html = await render(project({ contact_basics_enabled: true }));
  assert.match(html, /data-alloro-contact-basics-schema/);
  assert.match(html, /class="alloro-cb__call" href="tel:\+15551234567"/);
});

test('switch on, a read fails: the page is served exactly as with the switch off', async (t) => {
  const off = await render(project());
  t.mock.method(console, 'error', () => {});
  failing = 'public.locations';
  assert.equal(await render(project({ contact_basics_enabled: true })), off);
});

test('a restricted private page never gains the block or the bar, whichever switch is on', async () => {
  const guardian = { kind: 'application' };
  const off = await render(project(), guardian);
  tables = [];
  assert.equal(await render(project({ contact_basics_enabled: true }), guardian), off);
  process.env.SITE_BUSINESS_SCHEMA_ENABLED = 'true';
  assert.equal(await render(project(), guardian), off);
  assert.equal(tables.includes('public.locations'), false);
  assert.equal(added(await render(project())), true, 'the same switch still works on a public page');
});
