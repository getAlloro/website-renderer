const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// Follow the shortcode test's provider seams, but apply the actual query filters:
// ignoring a status or project filter would make these privacy tests meaningless.
const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const artifacts = require('../dist/services/artifact.service');
const originals = {
  getDb: database.getDb,
  getRedis: redis.getRedis,
  fetchArtifactIndexHtml: artifacts.fetchArtifactIndexHtml,
  fetchArtifactAsset: artifacts.fetchArtifactAsset,
};
const rows = {};
const artifactReads = [];
const formCache = new Map();
const PROJECT_ID = 'synthetic-project';
const HOSTS = ['practice.test', 'practice.sites.getalloro.com', 'practice.sites.localhost'];
const DRAFT_MARKER = 'UNAPPROVED_DRAFT_CONTENT';
const PUBLISHED_MARKER = 'APPROVED_PUBLIC_CONTENT';

function matches(column, value) {
  const criteria = typeof column === 'string' ? { [column]: value } : column;
  return (row) => Object.entries(criteria).every(([key, expected]) => row[key] === expected);
}

function query(table) {
  const name = table.replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  assert.ok(Object.hasOwn(rows, name), `Unexpected query table: ${table}`);
  let result = rows[name];
  const chain = {
    join: (table, versionId, publishedVersionId) => {
      assert.equal(name, 'forms');
      assert.deepEqual([table, versionId, publishedVersionId], ['form_versions as v', 'v.id', 'f.published_version_id']);
      result = result.flatMap((form) => {
        const version = rows.form_versions.find((row) => row.id === form.published_version_id);
        if (!version) return [];
        return [{
          'f.id': form.id,
          'f.project_id': form.project_id,
          'f.status': form.status,
          id: form.id,
          rendered_html: version.rendered_html,
          send_access: form.send_access,
        }];
      });
      return chain;
    },
    where: (column, value) => {
      if (typeof column === 'function') {
        const conditions = [];
        const group = {
          where: (key, expected) => { conditions.push(matches(key, expected)); return group; },
          orWhere: (key, expected) => { conditions.push(matches(key, expected)); return group; },
        };
        column.call(group);
        result = result.filter((row) => conditions.some((condition) => condition(row)));
      } else {
        result = result.filter(matches(column, value));
      }
      return chain;
    },
    whereIn: (column, values) => {
      result = result.filter((row) => values.includes(row[column]));
      return chain;
    },
    whereNull: (column) => { result = result.filter((row) => row[column] == null); return chain; },
    whereNotNull: (column) => { result = result.filter((row) => row[column] != null); return chain; },
    leftJoin: () => chain,
    select: () => chain,
    orderBy: () => chain,
    orderByRaw: (sql) => {
      assert.equal(sql, 'LENGTH(path) DESC');
      result = [...result].sort((left, right) => right.path.length - left.path.length);
      return chain;
    },
    first: async () => result[0],
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}
query.raw = () => '1';

database.getDb = () => query;
redis.getRedis = () => ({
  get: async (key) => formCache.get(key) ?? null,
  set: async (key, value) => {
    if (key.startsWith('form:')) formCache.set(key, value);
  },
});
artifacts.fetchArtifactIndexHtml = async (prefix) => {
  artifactReads.push({ prefix, path: 'index.html' });
  return `<html><head></head><body>${prefix}</body></html>`;
};
artifacts.fetchArtifactAsset = async (prefix, path) => {
  artifactReads.push({ prefix, path });
  return { buffer: Buffer.from(`${prefix}:${path}`), contentType: 'application/javascript' };
};

const pages = require('../dist/services/page.service');
const { extractSubdomain } = require('../dist/middleware/subdomain');
const { siteRoute } = require('../dist/routes/site');
let server;

before(async () => {
  const app = express();
  app.use(extractSubdomain);
  app.get('*', (req, res, next) => { siteRoute(req, res).catch(next); });
  app.use((_error, _req, res, _next) => { res.status(500).send('Renderer failure'); });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

beforeEach(() => {
  rows.projects = [{
    id: PROJECT_ID,
    generated_hostname: 'practice',
    custom_domain: 'practice.test',
    custom_domain_alt: null,
    domain_verified_at: '2026-10-06',
    archived_at: null,
    // Even an old LIVE project flag must not expose draft content.
    status: 'LIVE',
    template_id: null,
    wrapper: '<html><head></head><body>{{slot}}</body></html>',
    header: '',
    footer: '',
  }];
  rows.pages = [];
  rows.header_footer_code = [];
  rows.website_integrations = [];
  rows.redirects = [];
  // The members-only gate asks once per site whether any path is gated; these sites have none.
  rows.site_page_access = [];
  rows.forms = [];
  rows.form_versions = [];
  formCache.clear();
  artifactReads.length = 0;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  database.getDb = originals.getDb;
  redis.getRedis = originals.getRedis;
  artifacts.fetchArtifactIndexHtml = originals.fetchArtifactIndexHtml;
  artifacts.fetchArtifactAsset = originals.fetchArtifactAsset;
});

function page(path, status = 'draft', extra = {}) {
  return {
    id: `${status}:${path}`,
    project_id: PROJECT_ID,
    path,
    status,
    page_type: 'sections',
    sections: [{ name: 'content', content: status === 'published' ? PUBLISHED_MARKER : DRAFT_MARKER }],
    seo_data: null,
    ...extra,
  };
}

async function request(host, path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path, headers: { host } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
  });
}

function assertPrivate(response) {
  assert.equal(response.status, 404);
  assert.doesNotMatch(response.body, new RegExp(DRAFT_MARKER));
}

test('page selection requires a published version of the exact project and path', async () => {
  rows.pages = [
    page('/private'),
    page('/retired', 'inactive'),
    page('/private', 'published', { project_id: 'another-project' }),
  ];
  assert.equal(await pages.getPageToRender(PROJECT_ID, '/private'), null);
  assert.equal(await pages.getPageToRender(PROJECT_ID, '/retired'), null);
  assert.equal(await pages.hasPublishedPages(PROJECT_ID), false);
  const published = page('/private', 'published');
  rows.pages.push(published);
  assert.equal(await pages.getPageToRender(PROJECT_ID, '/private'), published);
});

const { projectId: LINKED_PROJECT, formId: LINKED_FORM, linkText: LINK_TEXT, link: NOTE_LINK, note: NOTE_TEXT } =
  require('../dist/services/form-note-link.service.js').LINKED_FORM_NOTE;
const CANONICAL_HOST = 'www.practice.test';
const FORM_TOKEN = `{{ form_block id='${LINKED_FORM}' }}`;
const FORM_CACHE_KEY = `form:${LINKED_PROJECT}:${LINKED_FORM}:cv0`;

function formMarkup(version, note = NOTE_TEXT, formId = LINKED_FORM) {
  return `<div class="alloro-form-block" data-form-block="${LINKED_FORM}"><form data-form-submit data-form-name="Contact form" data-form-id="${formId}" data-form-version-id="fixture-v${version}" data-form-version="${version}" data-form-type="contact"><label>City <input name="city"></label><p class="form-note m-0">${note}</p><button type="submit">Send</button></form></div>`;
}

function setLinkedNoteFixture(projectId = LINKED_PROJECT) {
  Object.assign(rows.projects[0], {
    id: projectId,
    custom_domain: 'practice.test',
    custom_domain_alt: CANONICAL_HOST,
    generated_hostname: 'fixture-practice',
  });
  rows.pages = ['/', '/contact', '/about', '/service-areas/test'].map((path) => page(path, 'published', {
    project_id: projectId,
    sections: [{ name: 'content', content: FORM_TOKEN }],
  }));
  rows.forms = [{
    id: LINKED_FORM, project_id: projectId, status: 'active',
    published_version_id: 'fixture-v3', send_access: 'everyone',
  }];
  rows.form_versions = [{ id: 'fixture-v3', rendered_html: formMarkup(3) }];
}

function assertForm(response, expectedMarkup) {
  assert.equal(response.status, 200);
  assert.ok(response.body.includes(expectedMarkup), 'the rendered form matches the expected bytes');
}

test('only the linked page on the canonical domain links the form note, across shared cache reads and republishing', async () => {
  setLinkedNoteFixture();
  const original = formMarkup(3);
  assertForm(await request(CANONICAL_HOST, '/'), original);
  assert.equal(formCache.get(FORM_CACHE_KEY), original);

  const contact = await request(CANONICAL_HOST, '/contact?source=fixture');
  assertForm(contact, original.replace(LINK_TEXT, NOTE_LINK));
  assert.equal(contact.body.split(NOTE_LINK).length, 2);
  assert.equal(formCache.get(FORM_CACHE_KEY), original);
  for (const path of ['/', '/about', '/service-areas/test']) {
    const sharedPage = await request(CANONICAL_HOST, path);
    assertForm(sharedPage, original);
    assert.ok(!sharedPage.body.includes(NOTE_LINK));
  }
  assertForm(await request('fixture-practice.sites.getalloro.com', '/contact'), original);
  assert.equal(formCache.get(FORM_CACHE_KEY), original);
  assert.equal(rows.form_versions[0].rendered_html, original);

  const republished = formMarkup(4);
  rows.form_versions.push({ id: 'fixture-v4', rendered_html: republished });
  rows.forms[0].published_version_id = 'fixture-v4';
  // Simulate the normal form cache TTL elapsing, then let /contact fill it first.
  assert.ok(formCache.delete(FORM_CACHE_KEY));
  const freshContact = await request(CANONICAL_HOST, '/contact');
  assertForm(freshContact, republished.replace(LINK_TEXT, NOTE_LINK));
  assert.equal(formCache.get(FORM_CACHE_KEY), republished);
  assertForm(await request(CANONICAL_HOST, '/'), republished);
  assert.equal(formCache.get(FORM_CACHE_KEY), republished);
  assert.deepEqual(rows.form_versions.map((version) => version.rendered_html), [original, republished]);
});

test('the linked page keeps the form as published when the note, form or placement differs', async () => {
  setLinkedNoteFixture();
  const original = formMarkup(3);
  const cases = [
    formMarkup(3, 'No matching privacy text.'),
    formMarkup(3, 'New introductory sentence. See privacy information or contact us with questions.'),
    formMarkup(3, `${LINK_TEXT}. ${LINK_TEXT}.`),
    formMarkup(3, `<strong>${LINK_TEXT}</strong>`),
    original.replace('</form>', '<p class="form-note m-0">Second note.</p></form>'),
    formMarkup(3, NOTE_TEXT, 'different-form-id'),
  ];
  for (const markup of cases) {
    rows.form_versions[0].rendered_html = markup;
    formCache.clear();
    assertForm(await request(CANONICAL_HOST, '/contact'), markup);
    assert.equal(formCache.get(FORM_CACHE_KEY), markup);
  }
  rows.form_versions[0].rendered_html = original;
  formCache.clear();
  rows.pages.find((candidate) => candidate.path === '/contact').sections[0].content = FORM_TOKEN + FORM_TOKEN;
  assertForm(await request(CANONICAL_HOST, '/contact'), original + original);

  setLinkedNoteFixture('different-project');
  assertForm(await request(CANONICAL_HOST, '/contact'), original);
});

test('the public route adds the review default only for the resolved managed /review page', async () => {
  const managed = '<section data-section-kind="review" data-review-page><div class="container"><h1>Owner’s exact words</h1></div></section>';
  const owner = '<section><a href="https://reviews.example.invalid/owner">Google review</a></section>';
  rows.pages = [
    page('/review', 'published', {
      sections: { sections: [{ name: 'review', content: managed }] },
      seo_data: { robots: 'noindex, nofollow' },
    }),
    page('/elsewhere', 'published', { sections: [{ name: 'review', content: managed }] }),
  ];
  const response = await request(HOSTS[0], '/review?synthetic=1');
  assert.equal(response.status, 200);
  assert.match(response.body, /<head><style data-alloro-review-default>/);
  assert.match(response.body, /<meta name="robots" content="noindex, nofollow"/);
  assert.ok(response.body.includes(managed.replace('<section', '<section data-alloro-review-default-root')));
  const unrelated = await request(HOSTS[0], '/elsewhere');
  assert.equal(unrelated.status, 200);
  assert.doesNotMatch(unrelated.body, /data-alloro-review-default/);

  rows.pages[0] = page('/review', 'published', { sections: [{ name: 'review', content: owner }] });
  const custom = await request(HOSTS[0], '/review');
  assert.equal(custom.status, 200);
  assert.doesNotMatch(custom.body, /data-alloro-review-default/);
  assert.ok(custom.body.includes(owner));
});

test('artifact path and asset lookup exclude draft/inactive and other-project bundles', async () => {
  rows.pages = [
    page('/private-tool', 'draft', { page_type: 'artifact', artifact_s3_prefix: DRAFT_MARKER }),
    page('/retired-tool', 'inactive', { page_type: 'artifact', artifact_s3_prefix: DRAFT_MARKER }),
    page('/other-tool', 'published', { project_id: 'another-project', page_type: 'artifact' }),
  ];
  for (const path of ['/private-tool', '/private-tool/', '/private-tool/assets/app.js', '/retired-tool/assets/app.js', '/other-tool/assets/app.js']) {
    assert.equal(await pages.isArtifactPath(PROJECT_ID, path), false);
    assert.equal(await pages.getArtifactPageByPrefix(PROJECT_ID, path), null);
  }
});

test('published artifact selection retains longest-prefix and path-boundary behavior', async () => {
  const nested = page('/tools/calculator', 'published', { page_type: 'artifact', artifact_s3_prefix: 'approved-calculator' });
  rows.pages = [page('/tools', 'published', { page_type: 'artifact' }), nested];
  assert.equal(await pages.isArtifactPath(PROJECT_ID, '/tools/calculator/'), true);
  assert.equal(await pages.isArtifactPath(PROJECT_ID, '/toolsmith'), false);
  assert.deepEqual(await pages.getArtifactPageByPrefix(PROJECT_ID, '/tools/calculator/assets/app.js'), {
    page: nested,
    subPath: 'assets/app.js',
  });
  assert.equal(await pages.getArtifactPageByPrefix(PROJECT_ID, '/toolsmith/assets/app.js'), null);
});

test('draft-only projects return 404 without content or artifact reads on every public host', async () => {
  rows.pages = [
    page('/'),
    page('/private-tool', 'draft', { page_type: 'artifact', artifact_s3_prefix: DRAFT_MARKER }),
  ];
  for (const host of HOSTS) {
    for (const path of ['/', '/private-tool', '/private-tool/assets/app.js']) {
      assertPrivate(await request(host, path));
    }
  }
  assert.deepEqual(artifactReads, []);
});

test('a published sibling never exposes draft pages or artifact HTML/assets', async () => {
  rows.pages = [
    page('/', 'published'),
    page('/private'),
    page('/retired', 'inactive'),
    page('/private-tool', 'draft', { page_type: 'artifact', artifact_s3_prefix: DRAFT_MARKER }),
  ];
  for (const host of HOSTS) {
    for (const path of ['/private', '/retired', '/private-tool', '/private-tool/assets/app.js']) {
      assertPrivate(await request(host, path));
    }
    const published = await request(host, '/');
    assert.equal(published.status, 200);
    assert.match(published.body, new RegExp(PUBLISHED_MARKER));
    assert.doesNotMatch(published.body, new RegExp(DRAFT_MARKER));
  }
  assert.deepEqual(artifactReads, []);
});

test('a newer draft cannot replace the published version returned over HTTP', async () => {
  rows.pages = [page('/same-address'), page('/same-address', 'published')];
  for (const host of HOSTS) {
    const response = await request(host, '/same-address');
    assert.equal(response.status, 200);
    assert.match(response.body, new RegExp(PUBLISHED_MARKER));
    assert.doesNotMatch(response.body, new RegExp(DRAFT_MARKER));
  }
});

test('published artifacts still serve HTML and immutable assets on every public host', async () => {
  rows.pages = [page('/calculator', 'published', { page_type: 'artifact', artifact_s3_prefix: 'approved-bundle' })];
  for (const host of HOSTS) {
    const html = await request(host, '/calculator');
    assert.equal(html.status, 200);
    assert.match(html.body, /approved-bundle/);
    const asset = await request(host, '/calculator/assets/app.js');
    assert.equal(asset.status, 200);
    assert.equal(asset.body, 'approved-bundle:assets/app.js');
    assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.match(asset.headers['content-type'], /application\/javascript/);
  }
  assert.equal(artifactReads.length, HOSTS.length * 2);
  assert.ok(artifactReads.every((read) => read.prefix === 'approved-bundle'));
});

test('draft artifacts cannot opt out of the public trailing-slash redirect', async () => {
  rows.pages = [page('/', 'published'), page('/private-tool', 'draft', { page_type: 'artifact', artifact_s3_prefix: DRAFT_MARKER })];
  const response = await request(HOSTS[0], '/private-tool/');
  assert.equal(response.status, 301);
  assert.equal(response.headers.location, '/private-tool');
  assertPrivate(await request(HOSTS[0], response.headers.location));
  assert.deepEqual(artifactReads, []);
});
