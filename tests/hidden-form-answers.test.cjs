const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');

// The form sender that renderPage() injects into every live page, run against a
// small fake page. Drawn dropdowns and date pickers keep the real <select> or
// <input type="date"> underneath with tabIndex -1. The sender used to skip every
// tabIndex -1 field, so those answers never reached the owner (15 live sites,
// measured 2026-11-30). It must skip only its own spam trap.

const { renderPage } = require('../dist/utils/renderer');

const WRAPPER = '<!doctype html><html><head></head><body>{{slot}}</body></html>';
const FORM_SCRIPT = /<script data-alloro-form-handler>([\s\S]*?)<\/script>/;

function senderScript() {
  const html = renderPage(WRAPPER, '', '', [{ name: 'body', content: '<form data-form-name="Contact"></form>' }],
    undefined, undefined, 'test-project-id', 'https://api.example.test');
  const match = html.match(FORM_SCRIPT);
  assert.ok(match, 'the page carries the form sender');
  return match[1];
}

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

function dropdown(name, options, selectedIndex) {
  return element('select', { type: 'select-one', tabIndex: -1, options, selectedIndex }, { name });
}

// Builds a page around `fields`, runs the sender, submits, and returns the payload it sent.
function submit(fields, beforeSubmit = () => {}) {
  const section = element('section');
  const form = element('form', {}, { 'data-form-name': 'Contact' });
  section.appendChild(form);
  form.querySelectorAll = (selector) => (selector === 'input,select,textarea' ? form.children.filter((c) => c.tagName !== 'A') : []);
  form.querySelector = () => null;
  fields.forEach((f) => form.appendChild(f));

  const ready = [];
  const document = {
    referrer: '',
    addEventListener: (type, fn) => { if (type === 'DOMContentLoaded') ready.push(fn); },
    querySelectorAll: () => [form],
    createElement: (tag) => element(tag),
    createElementNS: (_ns, tag) => element(tag),
  };
  const sent = [];
  const storage = {};
  const window = {
    location: { search: '', href: '' },
    sessionStorage: { getItem: (k) => storage[k] || null, setItem: (k, v) => { storage[k] = v; } },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
  };
  const fetch = (url, options) => { sent.push({ url, body: JSON.parse(options.body) }); return new Promise(() => {}); };
  vm.runInNewContext(senderScript(), { window, document, fetch, setTimeout });

  ready.forEach((fn) => fn());
  const trap = form.children.find((c) => c.name === 'website_url');
  assert.ok(trap, "the sender adds its own spam trap to the form");
  beforeSubmit(trap);
  form.fire('submit', { preventDefault() {} });
  assert.equal(sent.length, 1, 'one submission is sent');
  return sent[0].body;
}

test('a drawn dropdown and a drawn date picker send their answers', () => {
  const payload = submit([
    element('input', { type: 'text', value: 'Pat Lee' }, { name: 'name' }),
    dropdown('topic', [{ value: '', textContent: 'Choose one' }, { value: 'bags', textContent: ' Bags & carry ' }], 1),
    element('input', { type: 'date', tabIndex: -1, value: '2026-12-15' }, { name: 'neededBy' }),
  ]);
  assert.equal(payload.contents.name, 'Pat Lee');
  assert.equal(payload.contents.topic, 'Bags & carry');
  assert.equal(payload.contents.neededBy, '2026-12-15');
});

test("the sender's own spam trap stays out of the lead and still reaches the spam check", () => {
  const payload = submit([element('input', { type: 'email', value: 'pat@example.com' }, { name: 'email' })],
    (trap) => { trap.value = 'https://spam.example'; });
  assert.equal(payload._hp, 'https://spam.example');
  assert.equal(Object.prototype.hasOwnProperty.call(payload.contents, 'website_url'), false);
  assert.deepEqual(Object.keys(payload.contents), ['email']);
});

test('empty answers, hidden fields and buttons are still not sent', () => {
  const payload = submit([
    dropdown('budget', [{ value: '', textContent: 'Choose one' }, { value: 'low', textContent: 'Under $5k' }], 0),
    element('input', { type: 'hidden', value: 'campaign-7' }, { name: 'ref' }),
    element('input', { type: 'submit', value: 'Send' }, { name: 'send' }),
    element('input', { type: 'text', tabIndex: -1, value: '' }, { name: 'website' }),
    element('textarea', { type: 'textarea', value: 'Hello' }, { name: 'message' }),
  ]);
  assert.deepEqual(Object.keys(payload.contents), ['message']);
});
