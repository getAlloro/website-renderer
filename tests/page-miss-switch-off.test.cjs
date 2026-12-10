const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');

// With PAGE_MISS_SENSOR_ENABLED unset or anything but "true", a dead page on a
// hosted site must look and behave exactly as before the sensor: the same 404
// page, no query against website_builder.page_misses, and no flush timer.

const database = require('../dist/lib/db');
const redis = require('../dist/lib/redis');
const originals = { getDb: database.getDb, getRedis: redis.getRedis, setInterval: global.setInterval, env: process.env.PAGE_MISS_SENSOR_ENABLED };
const rows = {};
const tablesQueried = [];
const timers = [];

function query(table) {
  tablesQueried.push(table);
  const name = table.replace(/^website_builder\./, '').replace(/ as \w+$/, '');
  let result = rows[name] || [];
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
        const criteria = typeof column === 'string' ? { [column]: value } : column;
        result = result.filter((row) => Object.entries(criteria).every(([key, expected]) => row[key] === expected));
      }
      return chain;
    },
    whereIn: (column, values) => { result = result.filter((row) => values.includes(row[column])); return chain; },
    whereNull: (column) => { result = result.filter((row) => row[column] == null); return chain; },
    whereNotNull: (column) => { result = result.filter((row) => row[column] != null); return chain; },
    join: () => chain,
    leftJoin: () => chain,
    select: () => chain,
    orderBy: () => chain,
    orderByRaw: () => { result = [...result].sort((left, right) => right.path.length - left.path.length); return chain; },
    limit: () => chain,
    first: async () => result[0],
    insert: () => { throw new Error(`unexpected insert into ${table}`); },
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}
query.raw = () => '1';

const { pageNotFoundPage } = require('../dist/templates/page-not-found');
let server;

before(async () => {
  database.getDb = () => query;
  redis.getRedis = () => ({ get: async () => null, set: async () => undefined });
  global.setInterval = (fn, ms, ...rest) => { timers.push(ms); return originals.setInterval(fn, ms, ...rest); };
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
    step_gbp_scrape: { name: 'Practice Dental' },
    wrapper: '<html><head></head><body>{{slot}}</body></html>', header: '', footer: '',
  }];
  rows.pages = [{ id: 'home', project_id: 'project-1', path: '/', status: 'published', page_type: 'sections', sections: [{ name: 'c', content: '<p>Home</p>' }], seo_data: null }];
  rows.header_footer_code = [];
  rows.website_integrations = [];
  rows.redirects = [];
  rows.site_page_access = [];
  tablesQueried.length = 0;
  timers.length = 0;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  database.getDb = originals.getDb;
  redis.getRedis = originals.getRedis;
  global.setInterval = originals.setInterval;
  if (originals.env === undefined) delete process.env.PAGE_MISS_SENSOR_ENABLED;
  else process.env.PAGE_MISS_SENSOR_ENABLED = originals.env;
});

function request(path, headers = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path, headers: { host: 'practice.test', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
  });
}

const PERSON = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', referer: 'https://www.google.com/' };

for (const value of [undefined, '', 'false', '1', 'TRUE']) {
  test(`switch ${value === undefined ? 'unset' : JSON.stringify(value)}: a dead page serves the same 404, touches no page_misses table, starts no timer`, async () => {
    if (value === undefined) delete process.env.PAGE_MISS_SENSOR_ENABLED;
    else process.env.PAGE_MISS_SENSOR_ENABLED = value;

    const response = await request('/this-page-does-not-exist-12345?utm_source=x', PERSON);

    assert.equal(response.status, 404, response.body.slice(0, 300));
    assert.equal(response.body, pageNotFoundPage('Practice Dental'));
    assert.deepEqual(tablesQueried.filter((table) => /page_misses/.test(table)), []);
    assert.deepEqual(timers.filter((ms) => ms === 60_000), []);
  });
}

test('switch off: a live page is unchanged by the sensor', async () => {
  delete process.env.PAGE_MISS_SENSOR_ENABLED;
  const response = await request('/', PERSON);
  assert.equal(response.status, 200);
  assert.match(response.body, /<p>Home<\/p>/);
  assert.deepEqual(tablesQueried.filter((table) => /page_misses/.test(table)), []);
});
