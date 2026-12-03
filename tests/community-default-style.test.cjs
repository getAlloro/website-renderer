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

test('no rule is more specific than two classes, only the one-line field\'s edge is !important, and none sets a colour or a font family', () => {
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
  // The one exception: the edge of a one-line field, which a site's own `input` rule would otherwise make too faint.
  const forced = body.split('}').filter((rule) => rule.includes('!important')).map((rule) => rule.split('{')[0]);
  assert.deepEqual(forced, ['.alloro-community-field input.alloro-community-input']);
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

// ── The Community page: boards, topics, posts and forms (getAlloro/alloro plans/12032026-members-community-boards, T7) ──

const BOARDS_HOOK = '<div data-alloro-community="boards"></div>';
const RULE_LIST = STYLE.replace(/^<style[^>]*>|<\/style>$/g, '').split('}').filter(Boolean).map((rule) => {
  const [selector, body] = rule.split('{');
  return { selector, body };
});
const ruleFor = (selector) => RULE_LIST.find((rule) => rule.selector.split(',').includes(selector));

test('the Community page gets the same one style block as the member home', () => {
  const page = `<html><head><link rel="stylesheet" href="/site.css"></head><body><section class="alloro-community alloro-community-boards"><h1>Community</h1>${BOARDS_HOOK}</section></body></html>`;
  const styled = withCommunityDefaultStyle(page);
  assert.equal(styled, page.replace('<head>', `<head>${STYLE}`));
  assert.equal(withCommunityDefaultStyle(styled), styled, 'never added twice');
});

test('the member home\'s rules are unchanged: the boards rules only follow them', () => {
  const body = STYLE.replace(/^<style[^>]*>|<\/style>$/g, '');
  const firstBoardsRule = body.indexOf('.alloro-community-boards{');
  assert.ok(firstBoardsRule > 0);
  const homeRules = body.slice(0, firstBoardsRule);
  assert.match(homeRules, /^\.alloro-community\{max-width:46rem;margin:0 auto;padding:clamp\(1\.75rem,5vw,3\.25rem\) 1\.25rem 0\}/);
  assert.ok(homeRules.endsWith('.alloro-community+.alloro-courses h2{margin:1rem 0 .75rem;font-size:1.3rem;line-height:1.25}'));
  assert.ok(!/alloro-community-(row|post|primary|quiet|input|form|pager)/.test(homeRules));
});

test('everything a member presses on the Community page meets the 44px touch floor', () => {
  for (const selector of ['a.alloro-community-row-link', 'a.alloro-community-back', '.alloro-community-primary', 'button.alloro-community-quiet', 'label.alloro-community-check']) {
    const rule = ruleFor(selector);
    assert.ok(rule, `${selector} has a rule`);
    assert.match(rule.body, /(^|;)min-height:2\.75rem(;|$)/, selector);
  }
  // A field is a little taller than the floor, and a post box is tall enough to write in.
  assert.match(ruleFor('.alloro-community-input').body, /(^|;)min-height:2\.875rem(;|$)/);
  assert.match(ruleFor('textarea.alloro-community-input').body, /(^|;)min-height:9rem(;|$)/);
});

test('every link, button and field on the Community page shows focus, and so does the post focus is moved to', () => {
  const focus = RULE_LIST.find((rule) => rule.selector.includes(':focus-visible') && rule.selector.includes('.alloro-community-boards'));
  assert.ok(focus);
  assert.deepEqual(focus.selector.split(','), ['a', 'button', 'input', 'textarea'].map((tag) => `.alloro-community-boards ${tag}:focus-visible`));
  assert.equal(focus.body, 'outline:2px solid currentColor;outline-offset:2px');
  assert.equal(ruleFor('.alloro-community-post:focus').body, 'outline:2px solid currentColor;outline-offset:2px');
  assert.ok(!/outline:(none|0)/.test(STYLE), 'no rule takes a focus outline away');
});

test('body text on the Community page is never under 16px', () => {
  assert.match(ruleFor('.alloro-community-boards').body, /(^|;)font-size:max\(1rem,16px\)(;|$)/);
  const first = RULE_LIST.findIndex((rule) => rule.selector === '.alloro-community-boards');
  for (const rule of RULE_LIST.slice(first)) {
    const size = /(?:^|;)font-size:([^;]*)/.exec(rule.body);
    if (!size) continue;
    const em = /^([0-9.]+)em$/.exec(size[1]);
    assert.ok(size[1] === 'max(1rem,16px)' || (em && Number(em[1]) >= 1), `${rule.selector} sets ${size[1]}`);
  }
  // A field's name does not shrink with a site's own `label` rule.
  assert.match(ruleFor('.alloro-community-label').body, /(^|;)font-size:1em(;|$)/);
  assert.match(ruleFor('label.alloro-community-check').body, /(^|;)font-size:1em(;|$)/);
  // A field takes the page's own size, so a phone does not zoom in when it is tapped.
  assert.match(ruleFor('.alloro-community-input').body, /(^|;)font:inherit(;|$)/);
});

test('nothing moves: no transition, no animation, no transform', () => {
  assert.ok(!/transition|animation|@keyframes|transform/.test(STYLE));
});

test('an error is marked by more than colour, and an empty error or count takes no room', () => {
  assert.match(ruleFor('.alloro-community-error').body, /font-weight:600/);
  assert.match(ruleFor('.alloro-community-error').body, /border-left:3px solid currentColor/);
  assert.equal(ruleFor('.alloro-community-error:empty').body, 'display:none');
  assert.equal(ruleFor('.alloro-community-count:empty').body, 'display:none');
});

test('borders and tints come from the text colour, so the page reads on a light or a dark site', () => {
  const first = RULE_LIST.findIndex((rule) => rule.selector === '.alloro-community-boards');
  const boards = RULE_LIST.slice(first).map((rule) => rule.body).join(';');
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(boards), 'no hex colour');
  assert.ok(!/\b(white|black)\b/.test(boards));
  for (const colour of boards.match(/rgba?\([^)]*\)/g) || []) assert.match(colour, /^rgba\(127,127,127,/, 'the only fixed colour is the neutral fallback for old browsers');
  assert.match(ruleFor('.alloro-community-input').body, /border-color:color-mix\(in srgb,currentColor 60%,transparent\)/);
});

test('every class the site script draws the Community page with has a rule, or is a plain hook on purpose', () => {
  const drawn = ['bar', 'you', 'hint', 'row', 'row-title', 'row-link', 'meta', 'posts', 'post', 'post-head', 'author', 'post-body', 'gone', 'actions', 'primary', 'quiet', 'compose', 'form', 'field', 'label', 'input', 'count', 'error', 'rules', 'confirm', 'check', 'pager', 'back', 'topic', 'reasons', 'reported', 'notice'];
  for (const name of drawn) {
    assert.ok(RULE_LIST.some((rule) => new RegExp(`\\.alloro-community-${name}(?![a-z-])`).test(rule.selector)), `alloro-community-${name}`);
  }
});

// ---------------------------------------------------------------------------
// Slice 3 (getAlloro/alloro plans/12032026-members-community-safety, T7)
// ---------------------------------------------------------------------------

test('the title and name fields take the text box\'s border by a rule a site\'s own input rule does not beat', () => {
  const base = ruleFor('.alloro-community-input');
  const line = /border:1px solid rgba\(127,127,127,\.85\);border-color:color-mix\(in srgb,currentColor 60%,transparent\)/;
  assert.match(base.body, line);
  const oneLine = ruleFor('.alloro-community-field input.alloro-community-input');
  assert.ok(oneLine, 'the one-line fields have their own rule');
  // A site's `input` rule can be any strength, so the edge is forced; it is still drawn from the text colour.
  assert.equal(oneLine.body, 'border:1px solid rgba(127,127,127,.85) !important;border-color:color-mix(in srgb,currentColor 60%,transparent) !important');
  // It comes after the base rule and changes the border only.
  assert.ok(RULE_LIST.indexOf(oneLine) > RULE_LIST.indexOf(base));
  assert.ok(!/padding|min-height|font|background/.test(oneLine.body));
});

test('the report form\'s reasons lose the browser\'s own box, and each reason is 44px tall', () => {
  assert.match(ruleFor('fieldset.alloro-community-reasons').body, /(^|;)border:0(;|$)/);
  assert.match(ruleFor('fieldset.alloro-community-reasons').body, /(^|;)min-width:0(;|$)/);
  assert.match(ruleFor('label.alloro-community-check').body, /(^|;)min-height:2\.75rem(;|$)/);
});

test('"Reported" is as tall as the button it replaced and shows the focus moved to it', () => {
  assert.match(ruleFor('.alloro-community-reported').body, /(^|;)min-height:2\.75rem(;|$)/);
  assert.equal(ruleFor('.alloro-community-reported:focus').body, 'outline:2px solid currentColor;outline-offset:2px');
});

test('closed and paused are said in a box with weight, never by colour alone', () => {
  const notice = ruleFor('.alloro-community-notice').body;
  assert.match(notice, /font-weight:600/);
  assert.match(notice, /border:1px solid/);
  assert.ok(!/(^|;)color:/.test(notice));
});
