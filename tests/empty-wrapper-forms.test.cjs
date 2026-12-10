const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { renderPage, injectSeoMeta } = require('../dist/utils/renderer');

// Blank projects reach renderPage as {{slot}}. Exercise the built renderer, then
// execute its actual sender like form-photo-upload.test.cjs; no DB or network.
const PROJECT = 'empty-wrapper-project';
const API = 'https://dev-api.example.test/$$dev';
const FORM_ID = '11111111-1111-4111-8111-111111111111';
const FORM = `<form data-form-id="${FORM_ID}"><input name="Name"><button type="submit">Send</button></form>`;
const FOOTER = '<footer>Powered by Alloro</footer>';
const SCRIPT = /<script data-alloro-form-handler>([\s\S]*?)<\/script>/;
const count = (html, value) => html.split(value).length - 1;

function render(wrapper, snippets = []) {
  return renderPage(wrapper, '<header>Header</header>', FOOTER,
    [{ name: 'contact', content: FORM }], snippets, 'page-1', PROJECT, API);
}

for (const wrapper of ['{{slot}}', ' \n\t{{slot}}\r\n ']) {
  test(`slot-only fallback ${JSON.stringify(wrapper)} provides the document and one form sender`, () => {
    const html = render(wrapper);
    assert.match(html, /^<!doctype html>/i);
    for (const tag of ['html', 'head', 'body']) {
      assert.equal((html.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi')) || []).length, 1);
      assert.equal(count(html, `</${tag}>`), 1);
    }
    assert.match(html, /<meta charset="utf-8">/i);
    assert.equal(count(html, '<meta name="viewport" content="width=device-width, initial-scale=1">'), 1);
    assert.equal(count(html, FORM), 1);
    assert.ok(html.indexOf('<body>') < html.indexOf('<header>Header</header>'));
    assert.ok(html.indexOf(FORM) < html.indexOf(FOOTER));
    assert.ok(html.indexOf(FOOTER) < html.indexOf('<script data-alloro-form-handler>'));
    assert.ok(html.indexOf('<script data-alloro-form-handler>') < html.indexOf('</body>'));
    assert.equal(count(html, '<script data-alloro-form-handler>'), 1);
    assert.equal(count(html, `var API='${API}';`), 1, 'configured dev API and literal dollars survive');
    assert.equal(count(html, `var PID='${PROJECT}';`), 1);

    const withSeo = injectSeoMeta(html, { meta_title: 'Contact QA', meta_description: 'A synthetic contact page' });
    assert.equal(count(withSeo, '<title>Contact QA</title>'), 1);
    assert.ok(withSeo.indexOf('<title>Contact QA</title>') < withSeo.indexOf('</head>'));
    assert.ok(withSeo.indexOf('name="description"') < withSeo.indexOf('</head>'));
  });
}

test('fallback snippets reach each head/body location once with dollar patterns unchanged', () => {
  const snippets = [
    ['head_start', '<meta name="start" content="$$ $& $\' $1">'],
    ['head_end', '<style>/* $$ $& $\' $1 */</style>'],
    ['body_start', '<noscript>$$ $& $\' $1</noscript>'],
    ['body_end', '<script>window.literal="$$ $& $\' $1";</script>'],
  ].map(([location, code]) => ({ location, code, is_enabled: true, page_ids: ['page-1'], order_index: 0 }));
  const html = render('{{slot}}', snippets);
  for (const snippet of snippets) {
    assert.equal(count(html, snippet.code), 1, snippet.location);
    const opening = snippet.location.startsWith('head') ? '<head>' : '<body>';
    const closing = snippet.location.startsWith('head') ? '</head>' : '</body>';
    assert.ok(html.indexOf(snippet.code) > html.indexOf(opening));
    assert.ok(html.indexOf(snippet.code) < html.indexOf(closing));
  }
  assert.ok(html.indexOf(snippets[2].code) < html.indexOf(FORM));
  assert.ok(html.indexOf(snippets[3].code) > html.indexOf(FOOTER));
  assert.equal(count(html, '<script data-alloro-form-handler>'), 1);
});

function element(tag, attrs = {}, properties = {}) {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(), nodeType: 1, type: '', value: '', style: {}, children: [], ...properties,
    getAttribute: (name) => Object.hasOwn(attrs, name) ? attrs[name] : null,
    setAttribute(name, value) { attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    insertBefore(child) { child.parentNode = this; return child; },
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    fire(type, event) { for (const listener of listeners[type] || []) listener(event); },
  };
}

for (const membersOnly of [false, true]) {
  test(`fallback form sends once through ${membersOnly ? 'the relative member door' : 'the configured dev API'}`, () => {
    const html = render(' \n{{slot}}\n ');
    const script = html.match(SCRIPT);
    assert.ok(script, 'the fallback must carry the actual form sender');
    const form = element('form', {
      'data-form-id': FORM_ID,
      'data-form-name': 'Contact QA',
      ...(membersOnly ? { 'data-alloro-members-only': 'true' } : {}),
    });
    element('section').appendChild(form);
    form.appendChild(element('input', { name: 'Name' }, { type: 'text', value: 'QA Member' }));
    form.querySelectorAll = (selector) => selector === 'input,select,textarea' ? form.children : [];
    form.querySelector = () => null;
    const ready = [];
    const document = {
      referrer: '',
      addEventListener: (type, listener) => { if (type === 'DOMContentLoaded') ready.push(listener); },
      querySelectorAll: () => [form],
      createElement: (tag) => element(tag),
      createElementNS: (_namespace, tag) => element(tag),
    };
    const window = {
      location: { search: '', pathname: '/contact', href: '' },
      sessionStorage: { getItem: () => null, setItem: () => {} },
      getComputedStyle: () => ({ backgroundColor: 'rgb(255,255,255)' }),
    };
    const sent = [];
    vm.runInNewContext(script[1], {
      window, document, setTimeout,
      fetch: (url, options) => { sent.push({ url, options }); return new Promise(() => {}); },
    });
    assert.equal(ready.length, 1, 'only one sender registers');
    ready.forEach((listener) => listener());
    let prevented = 0;
    form.fire('submit', { preventDefault: () => { prevented++; } });
    assert.equal(prevented, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, membersOnly ? '/_members/forms/submit' : `${API}/api/websites/form-submission`);
    assert.equal(sent[0].options.method, 'POST');
    assert.equal(sent[0].options.headers['Content-Type'], 'application/json');
    const payload = JSON.parse(sent[0].options.body);
    assert.equal(payload.formId, FORM_ID);
    assert.deepEqual(payload.contents, { Name: 'QA Member' });
    assert.equal(payload.projectId, membersOnly ? undefined : PROJECT);
    assert.equal(Object.hasOwn(payload, '_hp'), !membersOnly);
  });
}

test('configured wrappers keep their exact document bytes around existing assembly', () => {
  const wrapper = '\n<!DOCTYPE html><html lang="en"><head data-client="head"><title>Client</title></head><body class="client">\n<!--before-->{{slot}}<!--after-->\n</body></html>\n';
  const html = renderPage(wrapper, '<header>H</header>', FOOTER, [{ name: 'body', content: FORM }]);
  assert.equal(html, wrapper.replace('{{slot}}', () => `<header>H</header>\n${FORM}\n${FOOTER}`));
  assert.doesNotMatch(html, /name="viewport"|charset=|data-alloro-form-handler/);
});

test('a configured partial layout is not mistaken for the exact slot-only fallback', () => {
  const wrapper = ' \n<main class="client">{{slot}}</main>\n ';
  const html = renderPage(wrapper, '', FOOTER, [{ name: 'body', content: FORM }]);
  assert.equal(html, wrapper.replace('{{slot}}', () => `\n${FORM}\n${FOOTER}`));
  assert.doesNotMatch(html, /<html|<head|<body|name="viewport"|charset=/);
});

for (const wrapper of ['', '<html><head></head><body>Configured without a slot</body></html>']) {
  test(`missing-slot wrapper ${JSON.stringify(wrapper)} retains the configuration error`, () => {
    const html = render(wrapper);
    assert.match(html, /Configuration Error/);
    assert.match(html, /missing the <code>\{\{slot\}\}<\/code> placeholder/);
    assert.doesNotMatch(html, /data-alloro-form-handler|data-form-id/);
  });
}
