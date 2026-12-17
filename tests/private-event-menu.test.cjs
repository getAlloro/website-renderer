const assert = require('node:assert/strict');
const { beforeEach, after, test } = require('node:test');
const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');

const SITE = { id: 'site-a', members_enabled: true, custom_domain: 'synthetic.test', custom_domain_alt: 'www.synthetic.test', generated_hostname: 'synthetic' };
const PRIVATE = '/events/private-workshop';
let cache, rules, reads, failure, rawItems;
const link = (id, url, label = id, parent_id = null) => ({ id, menu_id: 'menu-a', parent_id, label, url, target: '_self', order_index: 0, item_type: 'link' });
const candidate = () => link('private', PRIVATE, 'PRIVATE_EVENT_SENTINEL');
const control = () => link('control', '/events/public-workshop', 'PUBLIC_CONTROL_SENTINEL');
function query(expression) {
  const table = expression.replace(/^website_builder\./, '');
  let rows = { site_page_access: rules, site_post_access: [], menus: [{ id: 'menu-a', project_id: SITE.id, slug: 'main' }], menu_items: rawItems }[table] || [];
  reads.push({ table, filters: [] }); const read = reads.at(-1);
  const chain = {
    where(column, value) {
      const filters = typeof column === 'object' ? column : { [column]: value };
      for (const [key, expected] of Object.entries(filters)) { read.filters.push([key, expected]); rows = rows.filter(row => row[key] === expected); }
      return chain;
    },
    join: () => chain, orderBy: () => chain, select: () => chain,
    first: async () => rows[0],
    then(resolve, reject) {
      if (table === 'site_page_access' && failure) return Promise.reject(failure).then(resolve, reject);
      return Promise.resolve(rows).then(resolve, reject);
    },
  };
  for (const method of ['insert', 'update', 'delete', 'del']) chain[method] = () => { throw new Error('renderer write forbidden'); };
  return chain;
}
const originalDb = database.getDb, originalRedis = redis.getRedis;
database.getDb = () => query;
redis.getRedis = () => ({ get: async key => cache.get(key) ?? null, set: async (key, value) => cache.set(key, value) });
const { resolveMenus } = require('../dist/services/menu.service');
after(() => { database.getDb = originalDb; redis.getRedis = originalRedis; });
beforeEach(() => {
  cache = new Map(); rules = []; reads = []; failure = null; rawItems = [];
  cache.set(`menu:${SITE.id}:main:cv0`, JSON.stringify([candidate(), control()]));
});
const { prepareSiteCache, runInCacheScope } = require('../dist/lib/cacheVersion');
// A render runs in a request cache scope (cgen missing = 0): keys end in :cv0 / :tv0.
const render = (site = SITE, shortcode = "{{ menu id='main' }}") => runInCacheScope(async () => {
  await prepareSiteCache(site.id, 'template-a', false);
  return resolveMenus(shortcode, site, 'template-a');
});
const restrict = () => rules.push({ project_id: SITE.id, path: PRIVATE });

test('a warmed ordinary menu loses the newly private title and link on its first next render, without mutating the cache', async () => {
  const before = await render(); assert.ok(before.includes('PRIVATE_EVENT_SENTINEL')); assert.ok(before.includes(PRIVATE));
  const rawCache = cache.get(`menu:${SITE.id}:main:cv0`); restrict();
  const after = await render(); assert.ok(!after.includes('PRIVATE_EVENT_SENTINEL')); assert.ok(!after.includes(PRIVATE));
  assert.ok(after.includes('PUBLIC_CONTROL_SENTINEL')); assert.equal(cache.get(`menu:${SITE.id}:main:cv0`), rawCache);
  assert.deepEqual(reads.filter(read => read.table === 'site_page_access').map(read => read.filters), [[['project_id', SITE.id]], [['project_id', SITE.id]]]);
});

for (const members_enabled of [false, undefined]) test(`Members=${members_enabled} never memoizes an empty event ACL`, async () => {
  const site = { ...SITE, members_enabled }; assert.ok((await render(site)).includes(PRIVATE)); restrict();
  assert.ok(!(await render(site)).includes(PRIVATE));
});

test('private rows and their descendants disappear before custom template rendering; unrelated owner copy stays verbatim', async () => {
  cache.set(`menu:${SITE.id}:main:cv0`, JSON.stringify([candidate(), link('child', '/about-child', 'PRIVATE_CHILD_SENTINEL', 'private'),
    link('grandchild', '/about-grandchild', 'PRIVATE_GRANDCHILD_SENTINEL', 'child'), control(), link('fees', '/fees', "Fees $$ and $' more")]));
  cache.set('mt:template-a:header:tv0', JSON.stringify({ sections: [{ content: '<nav>BEFORE{{start_menu_loop}}<a href="{{menu_item.url}}">{{menu_item.label}}</a>{{menu_item.children}}{{end_menu_loop}}AFTER</nav>' }] }));
  restrict(); const html = await render(SITE, "{{ menu id='main' template='header' }}");
  assert.ok(!html.includes('PRIVATE_')); assert.ok(html.includes('PUBLIC_CONTROL_SENTINEL'));
  assert.ok(html.includes('Fees $$ and $&#39; more')); assert.ok(html.includes('BEFORE')); assert.ok(html.includes('AFTER'));
});

test('relative, same-site absolute, query/hash/trailing-slash and protected child URLs use the existing path gate', async () => {
  const hidden = [PRIVATE, PRIVATE + '/?utm=qa#section', PRIVATE + '/asset', 'events/private-workshop', './events/private-workshop',
    'https://synthetic.test' + PRIVATE, 'http://www.synthetic.test' + PRIVATE, '//synthetic.sites.getalloro.com' + PRIVATE];
  cache.set(`menu:${SITE.id}:main:cv0`, JSON.stringify(hidden.map((url, index) => link('hidden-' + index, url, 'HIDDEN_' + index)).concat([
    control(), link('foreign', 'https://other.test' + PRIVATE, 'FOREIGN_CONTROL'), link('near', PRIVATE + '-other', 'NEAR_CONTROL'),
    link('hub', '/private-hub', 'LEGACY_HUB_CONTROL'), link('index', '/events', 'EVENT_LIST_CONTROL'), link('thanks', '/events/thank-you', 'THANKS_CONTROL'), link('fragment', '#section', 'FRAGMENT_CONTROL'),
  ])));
  restrict(); rules.push({ project_id: SITE.id, path: '/private-hub' });
  const html = await render(); assert.ok(!html.includes('HIDDEN_'));
  for (const sentinel of ['PUBLIC_CONTROL_SENTINEL', 'FOREIGN_CONTROL', 'NEAR_CONTROL', 'LEGACY_HUB_CONTROL', 'EVENT_LIST_CONTROL', 'THANKS_CONTROL', 'FRAGMENT_CONTROL']) assert.ok(html.includes(sentinel), sentinel);
});

test('post autofill expands before private native event paths are filtered and ordinary post entries stay visible', async () => {
  cache.set(`menu:${SITE.id}:main:cv0`, JSON.stringify([{ ...link('fill', '', ''), item_type: 'post_autofill', autofill_post_type_id: 'type-a' }, control()]));
  cache.set(`menuposts:${SITE.id}:type-a:cv0`, JSON.stringify([
    { id: 'post-a', post_type_id: 'type-a', post_type_slug: 'events', title: 'PRIVATE_AUTOFILL_SENTINEL', slug: 'private-workshop', sort_order: 0, ordered_at: '2026-12-10' },
    { id: 'post-b', post_type_id: 'type-a', post_type_slug: 'doctors', title: 'PUBLIC_POST_CONTROL', slug: 'synthetic-doctor', sort_order: 1, ordered_at: '2026-12-10' },
  ]));
  restrict(); const html = await render(); assert.ok(!html.includes('PRIVATE_AUTOFILL_SENTINEL')); assert.ok(html.includes('PUBLIC_POST_CONTROL'));
});

for (const code of ['42P01', '42703', 'ECONNRESET']) test(`ACL failure ${code} closes native details only`, async () => {
  failure = Object.assign(new Error('synthetic ACL failure'), { code });
  cache.set(`menu:${SITE.id}:main:cv0`, JSON.stringify([candidate(), control(), link('external', 'https://other.test' + PRIVATE, 'EXTERNAL_CONTROL'), link('about', '/about', 'ABOUT_CONTROL'), link('index', '/events', 'LIST_CONTROL')]));
  const html = await render(); assert.ok(!html.includes('PRIVATE_EVENT_SENTINEL')); assert.ok(!html.includes('PUBLIC_CONTROL_SENTINEL'));
  for (const sentinel of ['EXTERNAL_CONTROL', 'ABOUT_CONTROL', 'LIST_CONTROL']) assert.ok(html.includes(sentinel));
});

test('cache-miss rows are stored raw and filtered afterward; another site rule never hides this site event', async () => {
  cache.clear(); rawItems = [candidate(), control()];
  rules = [{ project_id: 'site-b', path: PRIVATE }]; assert.ok((await render()).includes(PRIVATE));
  const rawCache = cache.get(`menu:${SITE.id}:main:cv0`); assert.ok(rawCache.includes('PRIVATE_EVENT_SENTINEL')); restrict();
  assert.ok(!(await render()).includes(PRIVATE)); assert.equal(cache.get(`menu:${SITE.id}:main:cv0`), rawCache);
});
