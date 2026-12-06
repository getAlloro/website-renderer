const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');

// The thank-you page a form leads to (plans/12042026-vv-application-form on the app side):
// drawn inside the site's wrapper, never indexed, and the form's own "Thank-you page" setting
// (data-success-path) is followed when it names a page on the same site.

const { renderPage } = require('../dist/utils/renderer');
const { thankYouPage, thankYouSectionHtml } = require('../dist/templates/thank-you-section');

const WRAPPER = '<!doctype html><html><head></head><body>{{slot}}</body></html>';
const FORM_SCRIPT = /<script data-alloro-form-handler>([\s\S]*?)<\/script>/;

function element(tag, props = {}, attrs = {}) {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(), nodeType: 1, tabIndex: 0, type: '', value: '', checked: false,
    style: {}, children: [], parentNode: null, ...props,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    insertBefore(child) { child.parentNode = this; return child; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire(type, event) { (listeners[type] || []).forEach((fn) => fn(event)); },
  };
}

// Sends one form and returns where the visitor is taken after the app answers.
async function landing(formAttrs) {
  const html = renderPage(WRAPPER, '', '', [{ name: 'body', content: '<form data-form-name="Contact"></form>' }],
    undefined, undefined, 'test-project-id', 'https://api.example.test');
  const script = html.match(FORM_SCRIPT)[1];
  const form = element('form', {}, { 'data-form-name': 'Contact', ...formAttrs });
  element('section').appendChild(form);
  form.querySelectorAll = (selector) => (selector === 'input,select,textarea' ? form.children : []);
  form.querySelector = () => null;
  form.appendChild(element('input', { type: 'email', value: 'pat@example.com' }, { name: 'email' }));
  const ready = [];
  const document = {
    referrer: '', addEventListener: (type, fn) => { if (type === 'DOMContentLoaded') ready.push(fn); },
    querySelectorAll: () => [form], createElement: (tag) => element(tag), createElementNS: (_ns, tag) => element(tag),
  };
  const storage = {};
  const window = {
    location: { search: '', href: '', origin: 'https://site.example.test' },
    sessionStorage: { getItem: (k) => storage[k] || null, setItem: (k, v) => { storage[k] = v; } },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
  };
  const fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  vm.runInNewContext(script, { window, document, fetch, setTimeout, URL });
  ready.forEach((fn) => fn());
  form.fire('submit', { preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  return window.location.href;
}

test('a form with no thank-you page of its own still lands on /success', async () => {
  assert.equal(await landing({}), '/success');
});

test("a form's own thank-you page on the same site is followed", async () => {
  assert.equal(await landing({ 'data-success-path': '/member-apply/received?x=1' }), '/member-apply/received?x=1');
});

test('a thank-you page on another site, or a protocol-relative one, is ignored', async () => {
  assert.equal(await landing({ 'data-success-path': 'https://evil.example/x' }), '/success');
  assert.equal(await landing({ 'data-success-path': '//evil.example/x' }), '/success');
});

test('the thank-you page is one section, never indexed, with a way home', () => {
  const page = thankYouPage('Victor + Valor');
  assert.equal(page.path, '/success');
  assert.equal(page.sections.length, 1);
  assert.equal(page.seo_data.robots, 'noindex, nofollow');
  assert.match(page.seo_data.meta_title, /Victor \+ Valor/);
  const html = thankYouSectionHtml();
  assert.match(html, /<h1[^>]*>Thank you<\/h1>/);
  assert.match(html, /href="\/"/);
  assert.doesNotMatch(html, /Powered by/);
  assert.match(html, /alloro-thank-you-icon svg[^{]*{fill:none!important;stroke:currentColor/);
});
