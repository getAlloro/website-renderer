const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const http = require('node:http');
const express = require('express');
const catalog = require('../dist/services/organization-app-releases');
const access = require('../dist/services/member-access.service');
const db = require('../dist/lib/db');
const { organizationAppRoute } = require('../dist/routes/organization-app');

test('production renderer ships one immutable release and no alternate test package', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.RENDERER_RELEASES)), [
    { key: 'base-camp', version: 17, packageRef: 'base-camp/v17', kind: 'base-camp' },
  ]);
  assert.ok(Object.isFrozen(catalog.RENDERER_RELEASES));
  assert.ok(Object.isFrozen(catalog.RENDERER_RELEASES[0]));
  assert.equal(catalog.appRelease('base-camp', 18), undefined);
  assert.equal(catalog.appRelease('resource-directory', 1), undefined);
});

test('isolated pins select only their own page, scripts and styles, preserving v17 concurrently', async t => {
  const { releases } = require('./fixtures/install-app-releases.cjs');
  assert.deepEqual(releases, [
    { key: 'base-camp', version: 18, packageRef: 'base-camp/v18', kind: 'base-camp' },
    { key: 'resource-directory', version: 1, packageRef: 'resource-directory/v1', kind: 'directory' },
  ]);
  const [camp, successor, directory] = catalog.RENDERER_RELEASES;
  const hosts = new Map([['v17.example.test', camp], ['v18.example.test', successor], ['list.example.test', directory]]);
  t.mock.method(db, 'getDb', () => ({
    raw: async (sql, [host]) => {
      assert.match(sql, /a.template_key AS "templateKey", a.template_version AS "templateVersion"/);
      const release = hosts.get(host);
      return { rows: release ? [{
        appHost: true, appId: host, organizationId: 1, projectId: 'site', mode: 'app',
        generation: 1, displayName: 'Example <studio>', hostname: host, settings: {}, modules: {},
        ready: true, certificate: true, templateKey: release.key, templateVersion: release.version,
      }] : [] };
    },
  }));
  t.mock.method(access, 'getPageAccess', async () => null);
  t.mock.method(access, 'getMemberForSession', async (_project, _token, scope) => {
    assert.ok(hosts.has(scope.id));
    return { memberId: 'test', groupIds: [] };
  });
  process.env.API_BASE_URL = 'http://127.0.0.1';
  const site = express();
  site.use(organizationAppRoute);
  const server = site.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const request = (host, path, signedIn = true) => new Promise((resolve, reject) => {
    const headers = signedIn ? { host, cookie: 'alloro_member=synthetic_member_token_2359' } : { host };
    http.get({ hostname:'127.0.0.1', port:server.address().port, path, headers }, response => {
      let text = '';
      response.on('data', part => { text += part; });
      response.on('end', () => resolve({ text, status: response.statusCode, headers: response.headers }));
    }).on('error', reject);
  });
  for (const [host, release] of hosts) {
    const { packageRef } = release;
    const root = '/app-assets/' + packageRef + '/';
    const guest = await request(host, '/member-home', false);
    assert.equal(guest.headers.location, '/member-login?next=%2Fmember-home');
    const page = await request(host, '/member-home');
    assert.equal(page.status, 200);
    assert.match(page.headers['cache-control'], /private, no-store/);
    assert.ok(page.text.includes(root + 'app.css'));
    assert.ok(page.text.includes(root + 'app.js'));
    assert.ok(page.text.includes('Example &lt;studio&gt;'));
    const css = await request(host, root + 'app.css');
    const js = await request(host, root + 'app.js');
    assert.equal(css.status, 200);
    assert.equal(js.status, 200);
    for (const other of hosts.values()) {
      if (other === release) continue;
      assert.ok(!page.text.includes(other.packageRef));
      assert.equal((await request(host, '/app-assets/' + other.packageRef + '/app.js')).status, 404);
    }
    if (release.kind === 'directory') {
      assert.match(page.text, /<h2>Resource directory<\/h2>/);
      assert.doesNotMatch(page.text, /base-camp|interview|builder|handoff|\/api\/imports/i);
      assert.match(js.text, /directoryReady/);
      assert.match(css.text, /17372e/);
      for (const path of ['/_members/builder', '/_members/home', '/member-apply', '/member-community', '/member-plans']) {
        assert.equal((await request(host, path)).status, 404);
      }
    } else {
      assert.ok(page.text.includes('/api/imports/apps/' + packageRef + '/alloro-members-v1.js'));
      assert.match(page.text, /data-member-loading/);
      assert.equal(css.text.includes('--sample-release'), release === successor);
      assert.equal(js.text.includes('dataset.sampleVersion'), release === successor);
    }
  }
});
