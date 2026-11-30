const assert = require('node:assert/strict');
const { test } = require('node:test');

// The default look of the member sign-in and application pages (getAlloro/alloro
// plans/11152026-site-members-core): one <style>, added only to a page that carries the members
// section the app publishes, first in <head> so the site's own rules load after it. Pure: nothing
// here touches a database, Redis or the app. Mirrors tests/courses-default-style.test.cjs.

const { withMembersDefaultStyle, getMembersDefaultStyle, MEMBERS_DEFAULT_STYLE_ATTRIBUTE } = require('../dist/utils/members-default-style');

const STYLE = getMembersDefaultStyle();
// The exact markup the app publishes on /member-login (service.members-pages.ts).
const SIGN_IN = '<section class="alloro-members alloro-members-sign-in"><h1>Member sign-in</h1><p>Enter your email.</p><div data-alloro-members="sign-in"></div></section>';
const APPLY = '<section class="alloro-members alloro-members-apply"><h1>Apply</h1></section>';

test('the sign-in page gets the style right after the opening <head> tag', () => {
  const page = `<html><head lang="en"><link rel="stylesheet" href="/site.css"></head><body>${SIGN_IN}</body></html>`;
  assert.equal(
    withMembersDefaultStyle(page),
    `<html><head lang="en">${STYLE}<link rel="stylesheet" href="/site.css"></head><body>${SIGN_IN}</body></html>`,
    'before the site stylesheet, so a site rule with the same selector wins'
  );
});

test('the application page gets it too, wider than sign-in', () => {
  assert.ok(withMembersDefaultStyle(`<head></head><body>${APPLY}</body>`).startsWith(`<head>${STYLE}</head>`));
  assert.match(STYLE, /\.alloro-members-apply\{max-width:44rem\}/);
  assert.ok(STYLE.indexOf('.alloro-members-apply{') > STYLE.indexOf('.alloro-members{'), 'the wider width comes later, so it wins');
});

test('the menu account link on every page does not count', () => {
  const page = '<head></head><body><nav><a class="menu-item alloro-members-account-link" data-alloro-members="account-link">Sign in</a></nav></body>';
  assert.equal(withMembersDefaultStyle(page), page);
});

test('a stylesheet or text that only mentions the class does not count', () => {
  const page = '<head><style>.alloro-members{padding:2rem}</style></head><body><p>class="alloro-members" in text</p></body>';
  assert.equal(withMembersDefaultStyle(page), page);
});

test('a single-quoted or last-in-list class still counts', () => {
  assert.ok(withMembersDefaultStyle(`<head></head><section class='x alloro-members'></section>`).includes(MEMBERS_DEFAULT_STYLE_ATTRIBUTE));
  assert.ok(withMembersDefaultStyle(`<head></head><section class="alloro-members"></section>`).includes(MEMBERS_DEFAULT_STYLE_ATTRIBUTE));
});

test('never added twice', () => {
  const once = withMembersDefaultStyle(`<head></head><body>${SIGN_IN}</body>`);
  assert.equal(withMembersDefaultStyle(once), once);
  assert.equal(once.split(MEMBERS_DEFAULT_STYLE_ATTRIBUTE).length, 2);
});

test('a <header> is never mistaken for <head>; no head at all puts the style first', () => {
  const page = `<header>Site</header>${SIGN_IN}`;
  assert.equal(withMembersDefaultStyle(page), `${STYLE}${page}`);
});

test('a hidden form step stays hidden: every display rule on a form or action row skips [hidden]', () => {
  const rules = STYLE.replace(/^<style[^>]*>|<\/style>$/g, '').split('}').filter(Boolean);
  for (const rule of rules) {
    const [selector, body] = rule.split('{');
    if (/display:(grid|flex|block)/.test(body) && /alloro-members-(form|actions)/.test(selector)) {
      assert.match(selector, /:not\(\[hidden\]\)/, `would show a hidden step: ${selector}`);
    }
  }
});

test('no colours or fonts of its own, no !important, and no rule more specific than two classes', () => {
  assert.doesNotMatch(STYLE, /#[0-9a-f]{3,8}\b|font-family|!important/i);
  const selectors = STYLE.replace(/^<style[^>]*>|<\/style>$/g, '').split('}').map((rule) => rule.split('{')[0]).filter(Boolean);
  assert.ok(selectors.length > 10);
  for (const selectorList of selectors) {
    for (const selector of selectorList.split(',')) {
      const weight = (selector.match(/\.[a-z][a-z0-9-]*/gi) || []).length
        + (selector.match(/\[[^\]]+\]/g) || []).length
        + (selector.match(/:(?!not\()[a-z-]+/gi) || []).length;
      assert.ok(weight <= 2, `too specific: ${selector}`);
      assert.ok(!selector.includes('#'), `no ids: ${selector}`);
    }
  }
});
