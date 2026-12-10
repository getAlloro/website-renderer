const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');

// Photos on a form (getAlloro/alloro plans/12102026-form-photo-upload). The sender used to post JSON
// for every form, so a file field sent the browser's fake path ("C:\fakepath\photo.jpg") and no photo.
// Now a form with a chosen photo sends multipart; every other form still sends the same JSON.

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
    style: {}, children: [], parentNode: null, textContent: '', ...props,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    setAttribute(name, value) { attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    insertBefore(child) { child.parentNode = this; return child; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire(type, event) { (listeners[type] || []).forEach((fn) => fn(event)); },
  };
}

function photo(name, size = 1000) { return { name, size }; }

function fileField(files) {
  return element('input', { type: 'file', value: files.length ? 'C:\\fakepath\\' + files[0].name : '', files }, { name: 'Photos of your floor', 'data-label': 'Photos of your floor' });
}

class FakeFormData {
  constructor() { this.entries = []; }
  append(key, value, filename) { this.entries.push(filename === undefined ? [key, value] : [key, value, filename]); }
}

// Builds a page around `fields`, runs the sender, submits, and returns what it sent and any note it showed.
function submit(fields, formAttrs = {}) {
  const section = element('section');
  const form = element('form', {}, { 'data-form-name': 'Contact', ...formAttrs });
  section.appendChild(form);
  form.querySelectorAll = (selector) => (selector === 'input,select,textarea' ? form.children.filter((c) => c.tagName !== 'A' && c.tagName !== 'P') : []);
  form.querySelector = (selector) => (selector === '[data-alloro-form-note]' ? form.children.find((c) => c.getAttribute('data-alloro-form-note') !== null) || null : null);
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
    location: { search: '', href: '', pathname: '/' },
    sessionStorage: { getItem: (k) => storage[k] || null, setItem: (k, v) => { storage[k] = v; } },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
  };
  const fetch = (url, options) => { sent.push({ url, options }); return new Promise(() => {}); };
  vm.runInNewContext(senderScript(), { window, document, fetch, setTimeout, FormData: FakeFormData });

  ready.forEach((fn) => fn());
  form.fire('submit', { preventDefault() {} });
  const note = form.children.find((c) => c.getAttribute('data-alloro-form-note') !== null);
  return { sent, note: note ? note.textContent : null };
}

test('a form with no photo still sends JSON, exactly as before', () => {
  const { sent } = submit([element('input', { type: 'text', value: 'Pat Lee' }, { name: 'Name' }), fileField([])]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.example.test/api/websites/form-submission');
  assert.equal(sent[0].options.headers['Content-Type'], 'application/json');
  const body = JSON.parse(sent[0].options.body);
  assert.deepEqual(body.contents, { Name: 'Pat Lee' }, 'an empty file field adds nothing to the answers');
});

test('a form with photos sends multipart: answers in contents, each photo under files, no fake path', () => {
  const photos = [photo('floor-1.jpg'), photo('floor-2.heic')];
  const { sent } = submit([element('input', { type: 'text', value: 'Pat Lee' }, { name: 'Name' }), fileField(photos)]);
  assert.equal(sent.length, 1);
  const { options } = sent[0];
  assert.equal(options.headers, undefined, 'the browser sets the multipart boundary itself');
  assert.ok(options.body instanceof FakeFormData);
  const entries = options.body.entries;
  const contents = JSON.parse(entries.find(([k]) => k === 'contents')[1]);
  assert.deepEqual(contents, { Name: 'Pat Lee' });
  assert.ok(!JSON.stringify(contents).includes('fakepath'));
  const files = entries.filter(([k]) => k === 'files');
  assert.deepEqual(files.map(([, f, name]) => [f, name]), photos.map((p) => [p, p.name]));
  assert.equal(entries.find(([k]) => k === 'projectId')[1], 'test-project-id');
  assert.equal(entries.find(([k]) => k === 'formName')[1], 'Contact');
});

test('more than 5 photos are not sent; the visitor sees why', () => {
  const photos = [1, 2, 3, 4, 5, 6].map((n) => photo(`p${n}.jpg`));
  const { sent, note } = submit([fileField(photos)]);
  assert.equal(sent.length, 0);
  assert.match(note, /up to 5 photos/);
});

test('a photo over 10 MB is not sent; the visitor sees why', () => {
  const { sent, note } = submit([fileField([photo('big.jpg', 10 * 1024 * 1024 + 1)])]);
  assert.equal(sent.length, 0);
  assert.match(note, /10 MB/);
});

test('photos on a members-only form are not sent, rather than silently dropped', () => {
  const { sent, note } = submit([fileField([photo('a.jpg')])], { 'data-alloro-members-only': 'true' });
  assert.equal(sent.length, 0);
  assert.match(note, /members form/);
});

// The drawn photo picker (Rev 2): the browser's own file control is hidden, so the sender writes the
// chosen names beside "Add photos" and rings the picker box for keyboard focus.
function pickerPage() {
  const input = element('input', { type: 'file', files: [], matches: () => true }, { name: 'Photos of your floor' });
  const button = element('span', { textContent: 'Add photos' }, { 'aria-hidden': 'true' });
  const names = element('span', { textContent: 'No photos chosen' }, { 'data-file-names': '' });
  const pick = element('label', {}, { 'data-file-picker': '' });
  pick.querySelector = (selector) => ({ 'input[type="file"]': input, '[data-file-names]': names, 'span[aria-hidden="true"]': button }[selector] || null);
  const section = element('section');
  const form = element('form', {}, { 'data-form-name': 'Contact' });
  section.appendChild(form);
  form.appendChild(pick);
  form.querySelectorAll = (selector) => (selector === '[data-file-picker]' ? [pick] : selector === 'input,select,textarea' ? [input] : []);
  form.querySelector = () => null;
  const ready = [];
  const document = {
    referrer: '',
    addEventListener: (type, fn) => { if (type === 'DOMContentLoaded') ready.push(fn); },
    querySelectorAll: () => [form],
    createElement: (tag) => element(tag),
    createElementNS: (_ns, tag) => element(tag),
  };
  const window = {
    location: { search: '', href: '', pathname: '/' },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
  };
  vm.runInNewContext(senderScript(), { window, document, fetch: () => new Promise(() => {}), setTimeout, FormData: FakeFormData });
  ready.forEach((fn) => fn());
  return { input, button, names, form, pick };
}

test('the drawn picker shows the chosen photo names, and goes back to empty with none', () => {
  const { input, names } = pickerPage();
  input.files = [photo('floor-1.jpg')];
  input.fire('change', {});
  assert.equal(names.textContent, 'floor-1.jpg');
  input.files = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
  input.fire('change', {});
  assert.equal(names.textContent, '3 photos chosen');
  input.files = [];
  input.fire('change', {});
  assert.equal(names.textContent, 'No photos chosen');
});

test('the drawn picker rings its box while the hidden input has keyboard focus', () => {
  const { input, pick } = pickerPage();
  input.fire('focus', {});
  assert.equal(pick.style.outline, '3px solid currentColor');
  input.fire('blur', {});
  assert.equal(pick.style.outline, '');
});
