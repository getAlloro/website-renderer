const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { APP_CSS, APP_JS } = require('../dist/services/organization-app-assets');

test('app assets are self-contained and do not make a website or another app a Base Camp', () => {
  assert.doesNotMatch(APP_CSS, /@app\b|@import\b|url\(\s*['"]?https?:/i);
  assert.match(APP_CSS, /html\[data-alloro-app="base-camp"\] \.am-portal\[data-base-camp\] \{/);
  assert.doesNotMatch(APP_JS, /fetch\(|innerHTML|document\.cookie|localStorage|sessionStorage|https?:/);
  for (const alloroApp of [undefined, 'other']) {
    // Even an attempt to observe or query this unrelated page will fail the test.
    runInNewContext(APP_JS, { document: { documentElement: { dataset: { alloroApp } } } });
  }
});

function portal({ guardian, booking, guide, pageName }) {
  const slot = { addEventListener(name, action) { this[name] = action; } };
  const page = { textContent: pageName, setAttribute(name, value) { this[name] = value; } };
  const dialog = {
    links: [],
    querySelector: key => key.endsWith(".camp-link") ? { before: link => dialog.links.push(link) } : dialog.links[0],
  };
  let listener, shortcut, observed;
  const caption = {
    childElementCount: 1, querySelector: () => caption.prefix, prepend: element => { caption.prefix = element; },
  };
  const bar = {
    querySelector(field) {
      if (field === '.am-camp-location') return caption;
      if (field === '.am-help-slot' && guide && !slot.moved) return slot;
      if (field === '.v17-book') return shortcut;
      return null;
    },
    insertBefore(element) { assert.equal(shortcut, undefined); shortcut = element; },
  };
  const side = {
    append: el => { el.moved = true; },
    querySelector(field) {
      if (field === '.am-camp-identity strong') return { textContent: 'Studio' };
      if (pageName && field.includes('/member-guide')) return page;
      if (booking && field.includes('/member-book')) return { href: '/member-book', textContent: 'Meet us' };
      return null;
    },
  };
  const frame = {
    hasAttribute: () => false,
    querySelector(field) {
      if (field === '.am-camp-side') return side;
      if (field === '.am-camp-bar') return bar;
      if (field === '.am-welcome') return {};
      if (field === '.camp-guide-panel[open]') return dialog;
      if (field.includes('[role="button"]')) return { campLayout: { guardian, guide } };
      return null;
    },
  };
  class MutationObserver {
    constructor(callback) { listener = callback; }
    observe(_, options) { observed = options.attributeFilter; }
    disconnect() { observed = undefined; }
  }
  const document = {
    documentElement: { dataset: { alloroApp: 'base-camp' } },
    createElement: tag => ({ tag }),
    querySelector: () => frame,
  };
  runInNewContext(APP_JS, { document, MutationObserver });
  assert.ok(observed.includes('data-base-camp'));
  assert.ok(observed.includes('data-camp-ready'));
  frame.hasAttribute = field => field === 'data-camp-ready';
  listener();
  assert.equal(observed, undefined);
  return { shortcut, prefix: caption.prefix, slot, page, dialog };
}

test('booking shortcut mirrors the resolved menu only, never appearing for guardians or hidden destinations', () => {
  assert.equal(portal({ booking: false }).shortcut, undefined);
  assert.equal(portal({ booking: true, guardian: {} }).shortcut, undefined);
  const { shortcut, prefix } = portal({ booking: true });
  assert.equal(shortcut.href, '/member-book');
  assert.equal(shortcut.textContent, 'Meet us');
  // The first span is reserved by native Builder navigation for its current route.
  assert.notEqual(prefix.tag, 'span');
  assert.equal(prefix.textContent, 'Studio / ');
});

test('a duplicate guide label keeps a single link in the native dialog only for permitted adults', () => {
  const guide = { name: 'Team guide' };
  for (const options of [{ guardian: {}, guide, pageName: guide.name }, { guide },
    { guide, pageName: 'Other resources' }, { pageName: guide.name }]) {
    const { slot, page } = portal(options);
    assert.equal(page['data-guide-page'], undefined);
    assert.equal(slot.click, undefined);
  }
  const { slot, page, dialog } = portal({ guide, pageName: guide.name });
  assert.equal(page['data-guide-page'], '');
  slot.click();
  slot.click();
  assert.equal(dialog.links.length, 1);
  assert.equal(dialog.links[0].href, '/member-guide');
  assert.match(APP_CSS, /:has\(\.am-help-slot \.camp-guide-button:not\(\[hidden\]\)\) \.am-nav>a\[data-guide-page\]/);
});
