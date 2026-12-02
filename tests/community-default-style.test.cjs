const assert = require('node:assert/strict');
const { test } = require('node:test');

// The default look of the member home's community pieces (getAlloro/alloro plans/12022026-members-community,
// T7): one <style>, added only to a page that carries the community hook, first in <head> so the
// site's own rules load after it. Pure: nothing here touches a database, Redis or the app.

const {
  withCommunityDefaultStyle,
  getCommunityDefaultStyle,
  COMMUNITY_DEFAULT_STYLE_ATTRIBUTE,
  COMMUNITY_HOOK_ATTRIBUTE,
} = require('../dist/utils/community-default-style');

const STYLE = getCommunityDefaultStyle();
const HOME_HOOK = '<div data-alloro-community="home"></div>';

test('the hook attribute is the one the app publishes', () => {
  assert.equal(COMMUNITY_HOOK_ATTRIBUTE, 'data-alloro-community');
});

test('a page with the community hook gets the style right after the opening <head> tag', () => {
  const page = `<html><head lang="en"><link rel="stylesheet" href="/site.css"></head><body>${HOME_HOOK}</body></html>`;
  assert.equal(
    withCommunityDefaultStyle(page),
    `<html><head lang="en">${STYLE}<link rel="stylesheet" href="/site.css"></head><body>${HOME_HOOK}</body></html>`,
    'before the site stylesheet, so a site rule with the same selector wins'
  );
});

test('a page without the hook is unchanged, and so is the courses-only member home', () => {
  const mention = '<html><head></head><body><p>data-alloro-community is only mentioned here</p></body></html>';
  assert.equal(withCommunityDefaultStyle(mention), mention);
  const coursesHome = '<head></head><body><section class="alloro-courses alloro-courses-home"><div data-alloro-courses="list"></div></section></body>';
  assert.equal(withCommunityDefaultStyle(coursesHome), coursesHome);
});

test('a site stylesheet that only mentions the hook attribute does not count as a hook', () => {
  const page = '<head><style>[data-alloro-community=home]{padding:1rem}</style></head><body><p>Home</p></body>';
  assert.equal(withCommunityDefaultStyle(page), page);
});

test('never added twice', () => {
  const once = withCommunityDefaultStyle(`<head></head><body>${HOME_HOOK}</body>`);
  assert.equal(withCommunityDefaultStyle(once), once);
  assert.equal(once.split(COMMUNITY_DEFAULT_STYLE_ATTRIBUTE).length, 2);
});

test('a <header> is never mistaken for <head>; no head at all puts the style first', () => {
  const page = `<header>Site</header>${HOME_HOOK}`;
  assert.equal(withCommunityDefaultStyle(page), `${STYLE}${page}`);
});

test('no rule is more specific than two classes, none is !important, and none sets a colour or a font family', () => {
  const body = STYLE.replace(/^<style[^>]*>|<\/style>$/g, '');
  const rules = body.split('}').map((rule) => rule.split('{')[0]).filter(Boolean);
  assert.ok(rules.length > 10);
  for (const selectorList of rules) {
    for (const selector of selectorList.split(',')) {
      const classes = (selector.match(/\.[a-z][a-z0-9-]*/gi) || []).length + (selector.match(/\[[^\]]+\]/g) || []).length;
      assert.ok(classes <= 2, `too specific: ${selector}`);
      assert.ok(!selector.includes('#'), `no ids: ${selector}`);
    }
  }
  assert.ok(!body.includes('!important'));
  assert.ok(!/font-family/.test(body));
  assert.ok(!/(^|[;{])color:(?!inherit)/.test(body), 'text colour is always the site\'s own');
});

test('the two controls a member can press meet the 44px touch floor and show focus', () => {
  assert.match(STYLE, /button\.alloro-community-more\{min-height:2\.75rem/);
  assert.match(STYLE, /a\.alloro-community-event-link\{[^}]*min-height:2\.75rem/);
  assert.match(STYLE, /\.alloro-community-more:focus-visible,\.alloro-community-event-link:focus-visible\{outline:2px solid currentColor/);
});

test('the community block is as wide as the course block, so the two line up on the member home', () => {
  const { getCoursesDefaultStyle } = require('../dist/utils/courses-default-style');
  const box = (css, selector) => {
    const rule = new RegExp(`${selector.replace('.', '\\.')}\\{([^}]*)\\}`).exec(css);
    assert.ok(rule, `${selector} has a rule`);
    const read = (name) => (new RegExp(`(?:^|;)${name}:([^;]*)`).exec(rule[1]) || [])[1];
    const padding = (read('padding') || '').split(' ');
    return { maxWidth: read('max-width'), margin: read('margin'), side: padding[padding.length === 3 ? 1 : padding.length - 1], boxSizing: read('box-sizing') };
  };
  const community = box(STYLE, '.alloro-community');
  const courses = box(getCoursesDefaultStyle(), '.alloro-courses');
  assert.equal(community.maxWidth, courses.maxWidth);
  assert.equal(community.margin, courses.margin);
  assert.equal(community.side, courses.side);
  assert.equal(community.boxSizing, courses.boxSizing, 'neither sets its own box model');
});
