const assert = require('node:assert/strict');
const vm = require('node:vm');

// Reference: form-photo-upload/empty-wrapper-forms. Run the real compiled sender
// against the actual SSR form attributes and an ordinary public contact form.
function element(tag, attrs = {}, properties = {}) {
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(), nodeType: 1, type: '', value: '', style: {}, children: [], ...properties,
    getAttribute: name => Object.hasOwn(attrs, name) ? attrs[name] : null,
    setAttribute(name, value) { attrs[name] = String(value); },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    insertBefore(child) { child.parentNode = this; return child; },
    addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) || []), listener]); },
    submit() {
      let prevented = false;
      for (const listener of listeners.get('submit') || []) listener({ preventDefault: () => { prevented = true; } });
      return prevented;
    },
    querySelectorAll(selector) { return selector === 'input,select,textarea' ? this.children : []; },
    querySelector() { return null; },
  };
}

function nativeFilterAndPublicInquiry(html) {
  const opening = html.match(/<form\b[^>]*class="alloro-category-filter"[^>]*>/);
  assert.ok(opening, 'use the real SSR specialty form');
  const attrs = Object.fromEntries([...opening[0].replace(/^<form\s*|>$/g, '')
    .matchAll(/([^\s=]+)(?:\s*=\s*"([^"]*)")?/g)].map(match => [match[1], match[2] || '']));
  assert.equal(attrs.method, 'get');
  const filter = element('form', attrs);
  filter.appendChild(element('select', { name: 'specialty' }, {
    options: [{ value: 'fundraising', textContent: 'Fundraising' }], selectedIndex: 0,
  }));
  const inquiry = element('form', { 'data-form-id': 'public-inquiry', 'data-form-name': 'Inquiry' });
  inquiry.appendChild(element('input', { name: 'Message' }, { type: 'text', value: 'Synthetic public question' }));
  for (const form of [filter, inquiry]) element('section').appendChild(form);
  const ready = [], calls = [];
  const document = {
    referrer: '',
    addEventListener(type, listener) { if (type === 'DOMContentLoaded') ready.push(listener); },
    querySelectorAll(selector) {
      const omittedAttribute = selector.match(/^form:not\(\[([^\]]+)\]\)$/);
      assert.ok(omittedAttribute, 'the native sender scans forms with its attribute exclusion');
      return [filter, inquiry].filter(form => form.getAttribute(omittedAttribute[1]) === null);
    },
    createElement: tag => element(tag),
    createElementNS: (_namespace, tag) => element(tag),
  };
  const window = {
    location: { search: '', pathname: '/directory', href: '' },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255,255,255)' }),
  };
  const sender = html.match(/<script data-alloro-form-handler>([\s\S]*?)<\/script>/);
  assert.ok(sender, 'execute the actual sender injected in this SSR response');
  vm.runInNewContext(sender[1], { window, document, setTimeout,
    fetch(url, options) { calls.push({ url, options }); return new Promise(() => {}); },
  });
  assert.equal(ready.length, 1);
  ready.forEach(listener => listener());
  const filterPrevented = filter.submit(), filterRequests = calls.length;
  const inquiryPrevented = inquiry.submit(), inquiryRequests = calls.slice(filterRequests);
  return { filterPrevented, filterRequests, inquiryPrevented, inquiryRequests };
}

module.exports = { nativeFilterAndPublicInquiry };
