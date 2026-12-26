const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');

// Every public form request names the page it was sent from: the path only, never the query or the hash.
const { renderPage } = require('../dist/utils/renderer');
const { FORM_MEMBERS_ONLY_ATTRIBUTE } = require('../dist/lib/formMembersOnly');

function element(tag, attrs = {}, props = {}) {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(), nodeType: 1, type: '', value: '', style: {}, children: [], textContent: '', ...props,
    getAttribute: (name) => (Object.hasOwn(attrs, name) ? attrs[name] : null),
    setAttribute(name, value) { attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    insertBefore(child) { child.parentNode = this; return child; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    querySelectorAll(selector) { return selector === 'input,select,textarea' ? this.children : []; },
    querySelector: () => null,
    submit() { (listeners.submit || []).forEach((fn) => fn({ preventDefault() {} })); },
  };
}
class FakeFormData { constructor() { this.entries = []; } append(...entry) { this.entries.push(entry); } }

function send(address, { attrs = {}, files } = {}) {
  const html = renderPage('<!doctype html><html><head></head><body>{{slot}}</body></html>', '', '',
    [{ name: 'body', content: '<form data-form-name="Contact"></form>' }], undefined, undefined, 'test-project-id', 'https://api.example.test');
  const script = html.match(/<script data-alloro-form-handler>([\s\S]*?)<\/script>/);
  assert.ok(script, 'the page carries the form sender');
  const form = element('form', { 'data-form-name': 'Contact', ...attrs });
  form.appendChild(element('input', { name: 'Email' }, { type: 'text', value: 'visitor@example.test' }));
  if (files) form.appendChild(element('input', { name: 'Photos' }, { type: 'file', files }));
  element('section').appendChild(form);
  const ready = [], sent = [], stored = {};
  const document = { referrer: 'https://search.example.test/?q=private', addEventListener: (type, fn) => { if (type === 'DOMContentLoaded') ready.push(fn); },
    querySelectorAll: () => [form], createElement: (tag) => element(tag), createElementNS: (_ns, tag) => element(tag) };
  const window = { location: new URL(address), sessionStorage: { getItem: (k) => stored[k] || null, setItem: (k, v) => { stored[k] = v; } },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }) };
  vm.runInNewContext(script[1], { window, document, URL, URLSearchParams, setTimeout, FormData: FakeFormData,
    fetch: (url, options) => { sent.push({ url, options }); return new Promise(() => {}); } });
  ready.forEach((fn) => fn());
  form.submit();
  assert.equal(sent.length, 1);
  return sent[0];
}
const ADDRESS = 'https://www.example.test/services/repair?email=visitor%40example.test&token=abc123#phone=5551234567';

test('a request carries the path of its page, without the query or the hash', () => {
  const body = JSON.parse(send(ADDRESS).options.body);
  assert.equal(body.page_path, '/services/repair');
  assert.doesNotMatch(JSON.stringify(body), /abc123|5551234567/);
  assert.equal(JSON.parse(send('https://www.example.test/').options.body).page_path, '/');
});

test('a request with photos carries the same path', () => {
  const { entries } = send(ADDRESS, { files: [{ name: 'floor.jpg', size: 1000 }] }).options.body;
  assert.deepEqual(entries.filter(([key]) => key === 'page_path'), [['page_path', '/services/repair']]);
});

test('a members-only request stays as it was: no path', () => {
  const sent = send(ADDRESS, { attrs: { [FORM_MEMBERS_ONLY_ATTRIBUTE]: 'true', 'data-form-id': 'form-a' } });
  assert.equal(Object.hasOwn(JSON.parse(sent.options.body), 'page_path'), false);
});
