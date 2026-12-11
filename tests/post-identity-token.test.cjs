const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { renderPostBlockHtml, escapeHtml } = require('../dist/utils/shortcodes');
const { getPaginationScript } = require('../dist/utils/pagination-client');

const ID = '3e6de6d2-8513-4e25-a5aa-fa3b451c925b';
const LINK = '<a href="/nonprofit-inquiry?consultant={{post.id}}">Ask</a>';
const post = id => ({ ...(id === undefined ? {} : { id }), title: 'Consultant', slug: 'consultant', url: '/staff/consultant',
  content: '', excerpt: '', featured_image: null, custom_fields: {}, categories: '', tags: '', created_at: '', updated_at: '', published_at: '' });

function paginationRenderer() {
  const script = getPaginationScript(), start = script.indexOf('function esc('), end = script.indexOf('function fetchPage(');
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(`${script.slice(start, end)}\nrenderItem;`);
}

test('native identity fills the inquiry link in both SSR and browser pagination', () => {
  const expected = `<a href="/nonprofit-inquiry?consultant=${ID}">Ask</a>`;
  assert.equal(renderPostBlockHtml(LINK, post(ID)), expected);
  assert.equal(paginationRenderer()(LINK, post(ID), 'post'), expected);
});

test('native identity is escaped literally without HTML or dollar-pattern expansion', () => {
  const value = 'id"<tag>& $$ $& $\' $`';
  const expected = `<a href="/nonprofit-inquiry?consultant=${escapeHtml(value)}">Ask</a>`;
  assert.equal(renderPostBlockHtml(LINK, post(value)), expected);
  assert.equal(paginationRenderer()(LINK, post(value), 'post'), expected);
});

test('legacy callers with no native identity render a safe empty token', () => {
  const expected = '<a href="/nonprofit-inquiry?consultant=">Ask</a>';
  assert.equal(renderPostBlockHtml(LINK, post()), expected);
  assert.equal(paginationRenderer()(LINK, post(), 'post'), expected);
});
