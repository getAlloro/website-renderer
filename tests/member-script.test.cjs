const assert = require('node:assert/strict');
const { test } = require('node:test');
const { withMemberFrame, withMemberScript } = require('../dist/utils/member-script');

const base = 'https://app.example.test/';
const src = base + 'api/imports/alloro-members-v1.js';
const script = '<script src="' + src + '" defer></script>';
const login = '<section class="alloro-members"><div data-alloro-members="sign-in"></div></section>';
const page = content => '<html><head></head><body>' + content + '</body></html>';

test('native sign-in and ordinary headers on enabled sites get a single deferred import without a saved wrapper', () => {
  for (const content of [login, '<header><nav>Home</nav></header>', '<article>Lesson</article>']) {
    const live = withMemberScript(page(content), true, base);
    assert.equal(live, page(content + script));
    assert.equal(withMemberScript(live, true, base), live);
    assert.equal(withMemberScript(content, true, base), content + script);
  }
});

test('initial private loading styles precede public chrome and expire independently of the runtime', () => {
  const html = page('<header>Public</header>' + script);
  const result = withMemberFrame(html);
  assert.match(result, /<html data-member-page><head><style data-member-loading>/);
  assert.match(result, /scripting:enabled/);
  assert.match(result, /data-camp-pending/);
  assert.match(result, /member-wait 0s 8s backwards/);
  assert.equal(withMemberFrame(html.replace('<html>', '<html data-alloro-preview>')), html.replace('<html>', '<html data-alloro-preview>'));
  assert.doesNotMatch(withMemberFrame(page('No runtime')), /data-member-loading/);
});

test('honors already wired native scripts including legacy versioned and local imports', () => {
  for (const existing of [script, "<script defer src='" + src + "?v=12'></script>",
    '<SCRIPT SRC = "/api/imports/alloro-members-v1.js/v/7" defer></SCRIPT>',
    '<script src=/api/imports/alloro-members-v1.js></script>']) {
    const live = page(login + existing);
    assert.equal(withMemberScript(live, true, base), live);
  }
});

test('a portal alone, a comment and mentions of the filename do not provide sign-in', () => {
  for (const other of ['<script src="/api/imports/alloro-member-portal-v1.js"></script>',
    '<!--' + script + '-->', '<template>' + script + '</template>',
    '<script data-src="' + src + '"></script>', '<script>var name = "' + src + '"</script>',
    '<script src="/example.js?next=' + src + '"></script>', '<p>' + src + '</p>']) {
    assert.equal(withMemberScript(page(other), true, base), page(other + script));
  }
});

test('no fallback while disabled, in preview or with an unusable configured origin', () => {
  for (const value of [undefined, null, false, 1, 'true']) {
    assert.equal(withMemberScript(page(login), value, base), page(login));
  }
  const preview = '<html lang="en" data-alloro-preview><body>' + login + '</body></html>';
  assert.equal(withMemberScript(preview, true, base), preview);
  for (const url of ['', '/local', 'file:///home', 'https://user@example.test', 'https://bad"host.test']) {
    assert.equal(withMemberScript(login, true, url), login);
  }
  assert.equal(withMemberScript(login, true, 'http://localhost:3124'), login + script.replace(base, 'http://localhost:3124/'));
});

test('real page route follows the site switch, without changing preview assembly or the saved project', async t => {
  const { siteRoute, assembleHtml } = require('../dist/routes/site');
  const project = { id: 'site', generated_hostname: 'one', wrapper: '', members_enabled: true, domain_verified_at: '2026-01-01' };
  const entry = { id: 'login', path: '/member-login', status: 'published', sections: [{ name: 'main', content: login }] };
  t.mock.method(require('../dist/lib/apiBaseUrl'), 'getApiBaseUrl', () => base);
  t.mock.method(require('../dist/services/project.service'), 'getProjectByHostname', async () => project);
  let decision = 'open';
  t.mock.method(require('../dist/services/member-access.service'), 'resolveMemberGate', async () => ({ decision }));
  t.mock.method(require('../dist/services/redirect.service'), 'resolveRedirect', async () => null);
  const pages = require('../dist/services/page.service');
  t.mock.method(pages, 'hasPublishedPages', async () => true);
  t.mock.method(pages, 'getPageToRender', async () => entry);
  t.mock.method(require('../dist/lib/redis'), 'getRedis', () => ({ get: async () => null, set: async () => undefined }));
  t.mock.method(require('../dist/lib/db'), 'getDb', () => () => ({
    where() { return this; }, select() { return this; }, orderBy() { return []; }, whereIn() { return []; },
  }));
  const render = async () => {
    let body;
    const res = { locals: { hostname: 'one' }, type() { return this; }, set() { return this; }, vary() { return this; }, send(html) { body = html; } };
    await siteRoute({ path: entry.path, originalUrl: entry.path, headers: {}, query: {} }, res);
    return body;
  };
  assert.equal((await render()).split(script).length, 2);
  assert.equal(project.wrapper, '');
  assert.equal((await assembleHtml(project, entry, 'one.sites.getalloro.com')).includes(script), false);
  project.wrapper = page('{{slot}}');
  entry.path = '/member-book-your-session';
  entry.sections[0].content = '<section data-booking data-alloro-members-only="true"></section>';
  project.member_base_camp_enabled = true;
  assert.doesNotMatch(await render(), /data-member-page/, 'a private block on a public page is not a private page');
  decision = 'allow';
  assert.match(await render(), /<html data-member-page/);
  assert.match(await render(), /data-member-loading/);
  assert.doesNotMatch(await assembleHtml(project, entry, 'one.sites.getalloro.com'), /data-member-page/);
  project.member_base_camp_enabled = false;
  assert.doesNotMatch(await render(), /data-member-page/);
  assert.doesNotMatch(await render(), /data-member-loading/);
  project.members_enabled = false;
  assert.equal((await render()).includes(script), false);
});
