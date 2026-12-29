const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const bindings = require('../dist/services/organization-app.service');
const access = require('../dist/services/member-access.service');
const { organizationAppRoute, organizationAppCertificate } = require('../dist/routes/organization-app');

const APP = 'camp.example.test';
const SITE = 'site.example.test';
const TOKEN = 'synthetic_member_token_LLtNk23';
let server, app, upstream, user;
const forwarded = [];

before(async () => {
  upstream = http.createServer((req, res) => {
    forwarded.push(req.headers);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, data: { signedIn: true }, error: null }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  process.env.API_BASE_URL = 'http://127.0.0.1:' + upstream.address().port;
  process.env.SITE_MEMBERS_RENDERER_SECRET = 'renderer-synthetic-secret';
  const site = express();
  site.get('/verify-domain', organizationAppCertificate);
  site.use(organizationAppRoute);
  site.use((_req, res) => res.status(200).send('ordinary website'));
  server = site.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(async () => {
  for (const listener of [server, upstream]) {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
  }
});

beforeEach(() => {
  delete process.env.ALLORO_WORKTREE_TEST_MODE;
  forwarded.length = 0;
  user = { memberId: 'member', groupIds: [] };
  app = { appHost: true, appId: 'app', organizationId: 1, projectId: 'project', mode: 'app',
    generation: 4, displayName: 'App <script>', hostname: APP, settings: {}, modules: { guided: true },
    ready: true, certificate: true, guardianApplication: '/ask-guardian', adultApplication: '/member-apply' };
  bindings.appBindingForHost = async host => {
    if (host === app.hostname) return app;
    if ([SITE, 'www.' + SITE, 'alias.test', 'demo.sites.getalloro.com'].includes(host)) return { ...app, appHost: false };
    return null;
  };
  access.getPageAccess = async (_id, path) => path === '/events/private' ? { groupIds: [] } : null;
  access.listGatedPosts = async () => [{ typeSlug: 'courses', postSlug: 'private' }];
  access.getMemberForSession = async (project, token, scope) => {
    assert.equal(project, app.projectId);
    assert.equal(token, access.hashSessionToken(TOKEN));
    assert.deepEqual(scope, { id: app.appId, generation: 4, organizationId: 1 });
    return user;
  };
});

function request(host, path, method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, method, path, headers: { host, ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', value => { text += value; });
      res.on('end', () => resolve({ text, status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

const signedIn = { cookie: 'alloro_member=' + TOKEN };
function checkPrivacy(response) {
  assert.match(response.headers['cache-control'], /private, no-store/);
  assert.match(response.headers['x-robots-tag'], /noindex/);
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
}

test('retired website paths, aliases and native private pages redirect without forwarding credentials', async () => {
  for (const host of [SITE, 'www.' + SITE, 'alias.test', 'demo.sites.getalloro.com']) {
    for (const path of ['/members', '/member-login', '/member-home', '/member-apply', '/member-billing',
      '/events/private', '/courses/private', '/ask-guardian']) {
      const result = await request(host, path + '?next=https://outside.test&code=sensitive', 'GET', signedIn);
      assert.equal(result.status, 302);
      checkPrivacy(result);
      assert.match(result.headers.location, /^https:\/\/camp\.example\.test\/(member-login|member-home|member-apply|ask-guardian)$/);
      assert.match(result.headers['set-cookie'][0], /Max-Age=0/);
    }
  }
  assert.equal((await request(SITE, '/member-login', 'HEAD')).status, 302);
  assert.equal((await request(SITE, '/member-login', 'POST')).status, 405);
  for (const path of ['/_members/code', '/_members/verify', '/_members/session', '/_members/files/secret']) {
    for (const method of ['GET', 'POST']) {
      const response = await request(SITE, path, method, signedIn);
      assert.equal(response.status, 404);
      assert.equal(response.headers.location, undefined);
      checkPrivacy(response);
    }
  }
  assert.equal(forwarded.length, 0);
});

test('public events, forms and unrelated sites stay public, paused policies stay closed, rollback restores the website', async () => {
  for (const path of ['/events/open', '/contact', '/donate', '/']) assert.equal((await request(SITE, path)).text, 'ordinary website');
  assert.equal((await request('other.test', '/member-login')).text, 'ordinary website');
  app.ready = false;
  app.mode = 'closed';
  assert.equal((await request(APP, '/member-login')).status, 404);
  assert.equal((await request(SITE, '/member-login')).status, 503);
  assert.equal((await request(SITE, '/events/open')).text, 'ordinary website');
  app.mode = 'website';
  assert.equal((await request(SITE, '/member-login')).text, 'ordinary website');
  assert.equal((await request(APP, '/member-home')).status, 404);
});

test('login, application and home use the app document, no website wrapper or cached member markup', async () => {
  const login = await request(APP, '/member-login');
  assert.match(login.text, /data-alloro-members="sign-in"/);
  assert.match(login.text, /App &lt;script&gt;/);
  assert.doesNotMatch(login.text, /ordinary website|<header|<footer/);
  checkPrivacy(login);
  assert.equal((await request(APP, '/')).headers.location, '/member-login?next=%2Fmember-home');
  assert.equal((await request(APP, '/member-home', 'GET', signedIn)).status, 200);
  assert.match((await request(APP, '/member-home', 'GET', signedIn)).text, /data-alloro-community="home"/);
  assert.match((await request(APP, '/ask-guardian')).text, /alloro-member-application-v1[.]js/);
  for (const url of ['/marketing', '/api/fake/reviews', '/sitemap.xml', '/_members/unknown']) {
    assert.equal((await request(APP, url)).status, 404);
  }
  user = null;
  const stale = await request(APP, '/member-home', 'GET', signedIn);
  assert.equal(stale.status, 302);
  assert.match(stale.headers['set-cookie'][0], /Max-Age=0/);
  user = { groupIds: [] };
  access.getPageAccess = async () => ({ groupIds: ['another'] });
  assert.equal((await request(APP, '/member-home', 'GET', signedIn)).status, 403);
});

test('only the trusted Host reaches the private member transport', async () => {
  const response = await request(APP, '/_members/session', 'GET', { ...signedIn, 'x-alloro-site-host': SITE,
    'x-forwarded-host': 'evil.test', 'x-alloro-renderer-secret': 'spoofed', 'x-alloro-member-token': 'spoofed' });
  assert.equal(response.status, 200);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0]['x-alloro-site-host'], APP);
  assert.equal(forwarded[0]['x-alloro-member-token'], TOKEN);
  assert.equal(forwarded[0]['x-alloro-renderer-secret'], process.env.SITE_MEMBERS_RENDERER_SECRET);
  assert.equal(forwarded[0].cookie, undefined);
  assert.equal((await request('demo.sites.invalid', '/member-home')).status, 404);
  assert.equal((await request('camp.example.test,site.test', '/member-home')).status, 404);
});

test('TLS ask, ownership, ambiguity and localhost use the server socket port', async () => {
  assert.equal((await request('ask.test', '/verify-domain?domain=' + APP)).status, 200);
  app.certificate = false;
  assert.equal((await request('ask.test', '/verify-domain?domain=' + APP)).status, 404);
  assert.equal((await request(APP, '/member-login')).status, 404);
  app.hostname = 'camp.localhost';
  app.certificate = true;
  assert.equal((await request(SITE, '/members')).status, 503);
  process.env.ALLORO_WORKTREE_TEST_MODE = 'true';
  assert.equal((await request(SITE + ':444', '/members')).headers.location,
    'http://camp.localhost:' + server.address().port + '/member-home');
  bindings.appBindingForHost = async () => { throw new Error('ambiguous'); };
  const failed = await request(SITE, '/member-login');
  assert.equal(failed.status, 503);
  checkPrivacy(failed);
});
