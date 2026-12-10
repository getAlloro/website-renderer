const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const vm = require('node:vm');
const express = require('express');

// Code Manager snippets and the form script are spliced into the page with
// String.prototype.replace. A STRING replacement reads $$, $&, $' and $1 as
// patterns, so a snippet holding "$$(" was served as "$(". Every splice passes
// a function instead; these tests fail on the string form.

const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const artifacts = require('../dist/services/artifact.service');
const originals = {
  getDb: database.getDb,
  getRedis: redis.getRedis,
  fetchArtifactIndexHtml: artifacts.fetchArtifactIndexHtml,
};

const SNIPPET = "<script>window.alloroSnippet = \"$$(x) $& $' $1\";</script>";
const OTHER = { head_start: "<meta name=\"hs\" content=\"$$(hs) $& $' $1\">", head_end: "<style>/* $$(he) $& $' $1 */</style>", body_start: "<noscript>$$(bs) $& $' $1</noscript>" };

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function snippet(location, code, extra = {}) {
  return { id: `s-${location}`, name: location, location, code, is_enabled: true, page_ids: [], order_index: 0, ...extra };
}

function assertBeforeBodyClose(html) {
  assert.equal(count(html, SNIPPET), 1, 'body_end snippet must appear byte for byte, exactly once');
  assert.equal(count(html, '</body>'), 1);
  assert.ok(html.indexOf(SNIPPET) < html.indexOf('</body>'), 'body_end snippet must sit before </body>');
  assert.ok(html.indexOf(SNIPPET) > html.indexOf('<body'), 'body_end snippet must sit inside <body>');
}

const { renderPage } = require('../dist/utils/renderer');

test('page renderer: a body_end snippet with $$(x) $& $\' $1 appears verbatim, once, before </body>', () => {
  const html = renderPage(
    '<html><head><title>T</title></head><body class="site">{{slot}}</body></html>',
    '<header>H</header>',
    '<footer>F</footer>',
    [{ name: 'content', content: '<main>Body</main>' }],
    [
      snippet('head_start', OTHER.head_start),
      snippet('head_end', OTHER.head_end),
      snippet('body_start', OTHER.body_start),
      snippet('body_end', SNIPPET),
    ],
    'page-1',
    'project-1',
    'https://api.test'
  );

  assertBeforeBodyClose(html);
  for (const code of Object.values(OTHER)) assert.equal(count(html, code), 1, code);
  assert.ok(html.indexOf(OTHER.head_start) > html.indexOf('<head>'));
  assert.ok(html.indexOf(OTHER.head_end) < html.indexOf('</head>'));
  assert.ok(html.indexOf(OTHER.body_start) > html.indexOf('<body class="site">'));
  assert.equal(count(html, '<body class="site">'), 1, 'body attributes stay on the body tag');
  assert.ok(html.indexOf(SNIPPET) < html.indexOf('<script data-alloro-form-handler>'), 'form script still follows the snippets');
});

test('page renderer: the form script is spliced verbatim even when its values hold $ patterns', () => {
  const apiBase = 'https://api.test/$$x';
  const html = renderPage('<html><head></head><body>{{slot}}</body></html>', '', '', [{ name: 'c', content: '<p>c</p>' }], [], 'page-1', 'project-1', apiBase);

  assert.equal(count(html, `var API='${apiBase}';`), 1);
  assert.equal(count(html, '<script data-alloro-form-handler>'), 1);
  assert.equal(count(html, '</body>'), 1);
});

test('form badge reads "Powered by Alloro® Protect"', () => {
  const html = renderPage('<html><head></head><body>{{slot}}</body></html>', '', '', [{ name: 'c', content: '<p>c</p>' }], [], 'page-1', 'project-1', 'https://api.test');
  const match = html.match(/lbl\.textContent=('[^']*');/);
  assert.ok(match, 'badge label assignment moved; update this test');
  assert.equal(vm.runInNewContext(match[1]), 'Powered by Alloro® Protect');
  assert.doesNotMatch(html, /\\u2122/);
});

// Artifact pages (uploaded app builds) splice snippets in src/routes/site.ts.
const rows = {};
function query(table) {
  const name = table.replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  let result = rows[name] || [];
  const filter = (column, value) => {
    const criteria = typeof column === 'string' ? { [column]: value } : column;
    result = result.filter((row) => Object.entries(criteria).every(([key, expected]) => row[key] === expected));
  };
  const chain = {
    where: (column, value) => {
      if (typeof column === 'function') {
        const conditions = [];
        const group = {
          where: (key, expected) => { conditions.push([key, expected]); return group; },
          orWhere: (key, expected) => { conditions.push([key, expected]); return group; },
        };
        column.call(group);
        result = result.filter((row) => conditions.some(([key, expected]) => row[key] === expected));
      } else {
        filter(column, value);
      }
      return chain;
    },
    whereIn: (column, values) => { result = result.filter((row) => values.includes(row[column])); return chain; },
    whereNull: (column) => { result = result.filter((row) => row[column] == null); return chain; },
    whereNotNull: (column) => { result = result.filter((row) => row[column] != null); return chain; },
    leftJoin: () => chain,
    select: () => chain,
    orderBy: () => chain,
    orderByRaw: () => { result = [...result].sort((left, right) => right.path.length - left.path.length); return chain; },
    first: async () => result[0],
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}
query.raw = () => '1';

let server;
before(async () => {
  database.getDb = () => query;
  redis.getRedis = () => ({ get: async () => null, set: async () => undefined });
  artifacts.fetchArtifactIndexHtml = async () => '<html><head><title>App</title></head><body class="app"><div id="root"></div></body></html>';
  const { extractSubdomain } = require('../dist/middleware/subdomain');
  const { siteRoute } = require('../dist/routes/site');
  const app = express();
  app.use(extractSubdomain);
  app.get('*', (req, res, next) => { siteRoute(req, res).catch(next); });
  app.use((error, _req, res, _next) => { res.status(500).send(`Renderer failure: ${error && error.message}`); });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

beforeEach(() => {
  rows.projects = [{
    id: 'project-1', generated_hostname: 'practice', custom_domain: 'practice.test', custom_domain_alt: null,
    domain_verified_at: '2026-10-06', archived_at: null, status: 'LIVE', template_id: null,
    wrapper: '<html><head></head><body>{{slot}}</body></html>', header: '', footer: '',
  }];
  rows.pages = [{
    id: 'artifact-page', project_id: 'project-1', path: '/', status: 'published', page_type: 'artifact',
    artifact_s3_prefix: 'app-build', sections: [], seo_data: null,
  }];
  rows.header_footer_code = [
    snippet('head_start', OTHER.head_start, { project_id: 'project-1' }),
    snippet('head_end', OTHER.head_end, { project_id: 'project-1' }),
    snippet('body_start', OTHER.body_start, { project_id: 'project-1' }),
    snippet('body_end', SNIPPET, { project_id: 'project-1' }),
  ];
  rows.website_integrations = [];
  rows.redirects = [];
  rows.site_page_access = [];
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  database.getDb = originals.getDb;
  redis.getRedis = originals.getRedis;
  artifacts.fetchArtifactIndexHtml = originals.fetchArtifactIndexHtml;
});

function request(host, path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path, headers: { host } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
  });
}

test('artifact page route: a body_end snippet with $$(x) $& $\' $1 appears verbatim, once, before </body>', async () => {
  const response = await request('practice.test', '/');
  assert.equal(response.status, 200, response.body.slice(0, 300));
  const html = response.body;

  assertBeforeBodyClose(html);
  for (const code of Object.values(OTHER)) assert.equal(count(html, code), 1, code);
  assert.equal(count(html, '<body class="app">'), 1, 'body attributes stay on the body tag');
  assert.ok(html.indexOf(OTHER.body_start) > html.indexOf('<body class="app">'));
});
