const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const http = require('node:http');
const { once } = require('node:events');
const express = require('express');
const bindings = require('../dist/services/organization-app.service');
const access = require('../dist/services/member-access.service');
const pages = require('../dist/services/page.service');
const posts = require('../dist/services/singlepost.service');
const forwarding = require('../dist/routes/member-forwarding');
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
  app = { appHost: true, templateKey: 'base-camp', templateVersion: 17, appId: 'app', organizationId: 1, projectId: 'project', mode: 'app',
    generation: 4, displayName: 'App <script>', hostname: APP, settings: {}, modules: { guided: true },
    ready: true, certificate: true, guardianApplication: '/ask-guardian', adultApplication: '/member-apply' };
  bindings.appBindingForHost = async host => {
    if (host === app.hostname) return app;
    if ([SITE, 'www.' + SITE, 'alias.test', 'demo.sites.getalloro.com'].includes(host)) return { ...app, appHost: false };
    return null;
  };
  access.getPageAccess = async (_id, path) => path === '/events/private' ? { groupIds: [] } : null;
  access.resolvePostGate = async () => ({ access: null, decision: 'open' });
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
      assert.equal(result.headers.location, 'https://' + APP + (path === '/members' ? '/member-home' : path));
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

test('only live app hosts serve the app bundle and every document gets a fresh CSP nonce', async () => {
  const prefix = '/app-assets/base-camp/v17/';
  for (const extension of ['js', 'css']) {
    const path = prefix + 'app.' + extension;
    const file = await request(APP, path);
    assert.equal(file.status, 200);
    checkPrivacy(file);
    assert.match(file.headers['content-type'], extension === 'js' ? /javascript/ : /text\/css/);
    assert.equal((await request(SITE, path)).text, 'ordinary website');
    assert.equal((await request(APP, path, 'POST')).status, 405);
  }
  assert.equal((await request(APP, prefix + 'index.html')).status, 404);
  const nonces = [];
  for (const path of ['/member-login', '/member-home']) {
    const page = await request(APP, path, 'GET', signedIn);
    const [, nonce] = page.headers['content-security-policy'].match(/script-src 'nonce-([^']+)'/);
    assert.match(page.text, /data-alloro-app="base-camp"/);
    assert.ok(page.text.includes('/api/imports/apps/base-camp/v17/alloro-members-v1.js'));
    assert.ok(!page.text.includes('/api/imports/alloro-members-v1.js'));
    if (path === '/member-home') assert.match(page.text, /data-member-loading/);
    assert.ok(page.text.includes('nonce="' + nonce + '" src="' + prefix + 'app.js"'));
    assert.ok(page.text.includes('href="' + prefix + 'app.css"'));
    nonces.push(nonce);
  }
  assert.notEqual(...nonces);
  app.ready = false;
  assert.equal((await request(APP, prefix + 'app.js')).status, 404);
});

test('member events take only scoped content, preserving the widget and dropping source scripts and wrappers', async t => {
  app.sourceHost = SITE;
  const getPage = t.mock.method(pages, 'getPublishedPage', async (project, path) => {
    assert.equal(project, app.projectId);
    assert.equal(path, '/events/private');
    return { sections: [{content:
      '<header>old</header><footer>old</footer><style>externalRule{}</style><script>externalFn()</script>' +
      '<div data-events data-events-api="https://hostile.invalid"><a href="/events">Back</a>' +
      '<img src="/images/head.webp" onerror="intruder()"><a href="javascript:intruder()">bad</a>' +
      '<iframe src="https://hostile.invalid"></iframe><form action="https://hostile.invalid"></form></div>'}] };
  });
  assert.equal((await request(APP, '/events/private')).status, 302);
  assert.equal((await request(APP, '/events/public', 'GET', signedIn)).status, 404);
  assert.equal(getPage.mock.callCount(), 0);
  const result = await request(APP, '/events/private', 'GET', signedIn);
  assert.equal(result.status, 200);
  assert.match(result.text, /href="\/member-events"/);
  assert.match(result.text, /alloro-events-v2\.js/);
  assert.ok(result.text.includes('data-events-api="' + process.env.API_BASE_URL + '"'));
  assert.ok(result.text.includes('src="https://' + SITE + '/images/head.webp"'));
  assert.doesNotMatch(result.text, /externalRule|externalFn|intruder|hostile[.]invalid|<header|<footer|<iframe/);
  user.guardianRestricted = true;
  assert.equal((await request(APP, '/events/private', 'GET', signedIn)).status, 403);
  assert.equal(getPage.mock.callCount(), 1);
});

test('deep links carry only display options and keep native outline restrictions for ungated lessons', async t => {
  const lesson = '/lessons/welcome';
  const path = lesson + '?course=basics';
  const untrusted = path + '&token=secret&next=//outside.test';
  app.coursesEnabled = true;
  app.templateId = 'template';
  assert.equal((await request(APP, untrusted)).headers.location, '/member-login?next=' + encodeURIComponent(path));
  assert.equal((await request(SITE, '/member-courses?course=basics&code=secret')).headers.location,
    'https://' + APP + '/member-courses?course=basics');
  assert.equal((await request(SITE, '/member-community?board=a&topic=b&token=secret')).headers.location,
    'https://' + APP + '/member-community?board=a&topic=b');
  let locked = true;
  const data = t.mock.method(posts, 'getSinglePostData', async (project, template, type, slug, options) => {
    assert.deepEqual([project, template, type, slug, options], [app.projectId, app.templateId, 'lessons', 'welcome', {skipCache:true}]);
    return { post: {id: 'id', title: 'Start <now>', content: '<p>Read this</p>'} };
  });
  t.mock.method(forwarding, 'callApp', async call => {
    assert.equal(call.host, APP);
    assert.equal(call.path, '/courses/outline');
    assert.equal(call.token, TOKEN);
    assert.equal(call.body.slug,'basics');
    return {status:200, envelope:{success:true, error:null, data:{course:{slug:'basics'}, lessons:[{href:lesson,locked}]}}};
  });
  for (const url of [lesson, untrusted, '/pages/public?course=basics']) {
    assert.equal((await request(APP, url, 'GET', signedIn)).status, 404);
  }
  assert.equal(data.mock.callCount(),0);
  locked = false;
  const result = await request(APP, untrusted, 'GET', signedIn);
  assert.equal(result.status, 200);
  assert.match(result.text,/Start &lt;now&gt;/);
  assert.match(result.text,/data-alloro-courses="lesson"/);
  access.resolvePostGate = async () => ({ access: {postId:'id'}, decision:'forbid' });
  assert.equal((await request(APP, path, 'GET', signedIn)).status,403);
  assert.equal(data.mock.callCount(),1);
});

test('safe login resume keeps only approved navigation values and never replays return URLs, codes or tokens', async () => {
  const login = 'https://' + APP + '/member-login';
  const requestLink = async next => (await request(SITE, '/member-login?token=private&next=' + encodeURIComponent(next))).headers.location;
  const options = [
    ['/member-courses','/member-courses'],
    ['/member-courses?course=help&code=sensitive&token=discard', '/member-courses?course=help'],
    ['/member-courses?course=one&course=two', '/member-courses'],
    ['/member-community?topic=xyz&board=help&code=discard', '/member-community?board=help&topic=xyz'],
    ['/events/private?email=sample', '/events/private'],
    ['/courses/private?course=main&email=discard', '/courses/private?course=main'],
  ];
  for (const [input, expected] of options)
    assert.equal(await requestLink(input), login + '?next=' + encodeURIComponent(expected));
  for (const path of ['/member-login', '/member-apply', '/ask-guardian', '/_members/session', '/events/open',
    '/store', '//other.test', 'https://other.test/', '/%2fother.test', '/member-courses/../other', '/member-home#token'])
    assert.equal(await requestLink(path), login);
  assert.equal((await request(SITE,'/member-login?dashboard=1&next=/member-home&token=drop')).headers.location,login+'?dashboard=1');
});

test('only managed entry points and gated pages or posts retire, even on closed or restored aliases', async () => {
  const paths = ['/members','/member-login','/member-apply','/member-home','/member-profile','/member-schedule',
    '/member-events','/member-agreements','/member-forms','/member-workspaces','/member-courses','/member-community',
    '/member-check-in','/member-assets','/member-book','/member-book-your-session','/member-guide','/member-next-steps',
    '/member-brand','/member-studio','/member-give-back','/member-billing','/member-plans','/member-join/annual',
    '/members/assigned_form','/protected.v1','/courses/private'];
  access.getPageAccess = async (_, path) => ['/members/assigned_form','/protected.v1'].includes(path) ? {groupIds:[]} : null;
  for (const path of paths) {
    const result = await request('alias.test', path + '/?code=remove');
    assert.equal(result.status, 302, path);
    assert.equal(result.headers.location, 'https://' + APP + (path === '/members' ? '/member-home' : path));
  }
  assert.equal((await request(SITE,'/MEMBER-LOGIN/')).headers.location, 'https://' + APP + '/member-login');
  assert.equal((await request(SITE,'/courses//private')).headers.location, 'https://' + APP + '/member-home');
  app.ready = false;
  app.mode = 'closed';
  for (const path of paths) assert.equal((await request(SITE,path)).status,503,path);
  for (const path of ['/member-stories','/member-discount','/members/meetup','/events/open','/book','/store','/contact'])
    assert.equal((await request(SITE,path)).text,'ordinary website',path);
  app.mode = 'website';
  for (const path of paths) assert.equal((await request(SITE,path)).text,'ordinary website',path);
});

test('agreements, billing, workspace and native enrollment retain only published control hooks', async t => {
  const hooks = {
    '/member-agreements': '<div data-alloro-members="agreements"></div>',
    '/member-workspaces': '<div data-alloro-members="client-work"></div>',
    '/member-billing': '<div data-alloro-memberships="manage"></div>',
    '/member-plans': '<div data-alloro-memberships="plans"></div>',
    '/member-join/annual': '<div data-alloro-memberships="join" data-plan-id="plan"></div>',
  };
  access.getPageAccess = async (_, path) => ['/member-agreements','/member-workspaces'].includes(path) ? {groupIds:[]} : null;
  t.mock.method(pages,'getPublishedPage',async (_,path) => ({ sections:[{ content:hooks[path] || '<p>Not a plan</p>' }] }));
  for (const [path,hook] of Object.entries(hooks)) {
    const open = path === '/member-plans' || path.startsWith('/member-join/');
    assert.equal((await request(APP,path)).status,open ? 200 : 302);
    const response = await request(APP, path, 'GET', signedIn);
    assert.equal(response.status,200,path);
    assert.ok(response.text.includes(hook),path);
    checkPrivacy(response);
  }
  assert.equal((await request(APP,'/member-join/missing')).status,404);
});

test('a retired host denies every registered native method before forwarding, including dynamic child routes', async t => {
  const { membersRouter } = require('../dist/routes/members');
  function collect(router) {
    return router.stack.flatMap(({ handle, route }) => {
      if (handle.stack) return collect(handle);
      if (!route || route.methods._all) return []; // family fallback denials
      assert.equal(typeof route.path, 'string');
      assert.match(route.path, /^\/_members\//);
      return Object.keys(route.methods).map(method => ({ method: method.toUpperCase(), path: route.path }));
    });
  }
  const routes = collect(membersRouter);
  assert.ok(routes.some(route => route.path === '/_members/session'));
  assert.ok(routes.some(route => route.path.startsWith('/_members/workspaces/')));
  for (const { method, path } of routes) {
    const address = path.replace(/:[a-zA-Z]+/g, '00000000-0000-4000-8000-000000000001');
    const result = await request(SITE, address, method, signedIn);
    assert.equal(result.status, 404, method + ' ' + path);
    checkPrivacy(result);
    assert.equal(result.headers.location, undefined);
    assert.equal(result.text, '');
  }
  assert.equal(forwarded.length, 0);
  t.diagnostic('Verified ' + routes.length + ' method registrations across ' + new Set(routes.map(r => r.path)).size + ' native paths');
});

test('closed website sign-in provides private accessible guidance only for HTML visitors', async () => {
  app.mode = 'closed';
  app.ready = false;
  for (const path of ['/member-login','/members']) {
    const page = await request(SITE,path+'?email=sentinel&code=sentinel&next=//sentinel','GET',{accept:'text/html'});
    assert.equal(page.status,503);
    assert.equal(page.headers.location, undefined);
    checkPrivacy(page);
    assert.match(page.text, /<main><h1>Member sign-in is temporarily unavailable/);
    assert.match(page.text, /contact your membership team/i);
    assert.doesNotMatch(page.text, /sentinel|<script|<form|href=|src=/i);
    assert.equal((await request(SITE,path,'GET',{accept:'application/json'})).text,'');
    assert.equal((await request(SITE,path,'HEAD')).text,'');
    assert.equal((await request(SITE,path,'POST')).status,405);
  }
  assert.equal((await request(SITE,'/member-home')).text,'');
  assert.equal((await request(SITE,'/_members/session')).status,404);
  assert.equal((await request(SITE,'/')).text,'ordinary website');
});

test('unknown app releases cannot get certificates, member traffic or old package assets', async () => {
  for (const [templateKey, templateVersion] of [['base-camp', 18], ['base-camp', '17'], ['other', 17], [null, null]]) {
    Object.assign(app, { templateKey, templateVersion });
    assert.equal((await request('ask.test', '/verify-domain?domain=' + APP)).status, 404);
    for (const path of ['/member-login','/member-home','/_members/session','/app-assets/base-camp/v17/app.js']) {
      assert.equal((await request(APP, path, 'GET', signedIn)).status, 404);
    }
    assert.equal((await request(SITE, '/member-home')).status, 503);
    assert.equal((await request(SITE, '/')).text, 'ordinary website');
    assert.equal(forwarded.length, 0);
  }
});
