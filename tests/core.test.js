// The tests of Snorkle's `snorkle_core::blocklist` (blocklist/tests.rs),
// `blocking::site_key` and `text::sanitize_page_text`, ported to the
// JavaScript core, plus what the port adds (refused syntax, the suffix
// list). Run with `npm test` (node --test).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const B = require('../extension/core.js');
const { PublicSuffixList } = require('../extension/psl.js');
const { BlockList, BlockError, UNBLOCK_PASSAGE, DEFAULT_MESSAGE, MAX_PATTERN_LEN, MAX_PATTERNS } = B;

const psl = new PublicSuffixList(fs.readFileSync(path.join(__dirname, '..', 'extension', 'public_suffix_list.dat'), 'utf8'));
const registrable = (h) => psl.registrable(h);

function list(patterns) {
  return BlockList.fromSettings({ patterns, message: '' });
}

function kind(fn) {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof BlockError, `expected a BlockError, got ${e}`);
    return e.kind;
  }
  return 'ok';
}

test('matches host and path without scheme', () => {
  const l = list(['reddit\\.com', 'youtube\\.com/shorts', '(^|\\.)x\\.com/']);
  assert.ok(l.matches('https://www.reddit.com/r/rust'));
  assert.ok(l.matches('http://REDDIT.com/'));
  assert.ok(l.matches('https://www.youtube.com/shorts/abc'));
  assert.ok(!l.matches('https://www.youtube.com/watch?v=1'));
  assert.ok(l.matches('https://x.com/home'));
  assert.ok(l.matches('https://mobile.x.com/'));
  assert.ok(!l.matches('https://netflix.com/'));
  // The query is not matched: a search for the site is not blocked.
  assert.ok(!l.matches('https://www.google.com/search?q=reddit.com'));
  // Only web addresses.
  assert.ok(!l.matches('about:blank'));
  assert.equal(l.matchingPattern('https://old.reddit.com/'), 'reddit\\.com');
});

test('empty list blocks nothing', () => {
  const l = new BlockList();
  assert.ok(!l.matches('https://example.com/'));
  assert.equal(l.message(), DEFAULT_MESSAGE);
});

test('subject shape', () => {
  assert.equal(B.subject('https://user:pw@Example.com.:8443/a/b?c#d'), 'example.com:8443/a/b');
  assert.equal(B.subject('https://example.com'), 'example.com/');
  assert.equal(B.subject('data:text/html,x'), null);
  assert.equal(B.subject('not a url'), null);
});

test('patterns are cleaned and validated', () => {
  assert.equal(B.cleanPattern('  https://reddit.com/ '), 'reddit.com/');
  assert.equal(B.cleanPattern('HTTP://a.b'), 'a.b');
  assert.equal(kind(() => B.cleanPattern('  ')), 'Empty');
  assert.equal(kind(() => B.cleanPattern('(unclosed')), 'Invalid');
  assert.equal(kind(() => B.cleanPattern('a'.repeat(MAX_PATTERN_LEN + 1))), 'TooLong');
  assert.equal(kind(() => B.cleanPattern('a\nb')), 'Invalid');
  // Where Rust's slicing of "https://" panicked on a multi-byte character.
  assert.equal(B.cleanPattern('https:/é'), 'https:/é');
});

test('syntax Rust\'s regex crate refuses is refused here too', () => {
  for (const p of ['(a)\\1', '(?<n>a)\\k<n>', 'foo(?=bar)', 'foo(?!bar)', '(?<=a)b', '(?<!a)b']) {
    assert.equal(kind(() => B.cleanPattern(p)), 'Invalid', p);
  }
  // Inside a class, or escaped, these are plain characters.
  for (const p of ['[\\1]', 'a\\(?=b', '[(?=]x', 'x\\.com']) {
    assert.equal(kind(() => B.cleanPattern(p)), 'ok', p);
  }
  assert.match(new BlockError('Invalid', 'x').message, /^Not a valid pattern: x$/);
});

test('adding is free but duplicates and bad patterns are refused', () => {
  const l = new BlockList();
  assert.equal(l.add('reddit\\.com'), 'reddit\\.com');
  assert.equal(kind(() => l.add('reddit\\.com')), 'Duplicate');
  assert.equal(kind(() => l.add('[z-a]')), 'Invalid');
  assert.deepEqual(l.patterns(), ['reddit\\.com']);
  assert.ok(l.matches('https://reddit.com/'));
});

test('the list holds at most MAX_PATTERNS', () => {
  const l = list(Array.from({ length: MAX_PATTERNS + 5 }, (_, i) => `a${i}\\.com`));
  assert.equal(l.patterns().length, MAX_PATTERNS);
  assert.equal(kind(() => l.add('one-more\\.com')), 'TooMany');
});

test('editing and removing need the exact passage', () => {
  const l = list(['reddit\\.com', 'news\\.ycombinator\\.com']);
  const almost = UNBLOCK_PASSAGE.replace(/\.$/, '');
  assert.equal(kind(() => l.edit('reddit\\.com', null, almost)), 'Passage');
  assert.equal(kind(() => l.edit('reddit\\.com', null, '')), 'Passage');
  assert.equal(kind(() => l.edit('reddit\\.com', null, UNBLOCK_PASSAGE.toLowerCase())), 'Passage');
  assert.ok(l.matches('https://reddit.com/'));

  l.edit('reddit\\.com', 'old\\.reddit\\.com', UNBLOCK_PASSAGE);
  assert.ok(!l.matches('https://www.reddit.com/'));
  assert.ok(l.matches('https://old.reddit.com/'));
  assert.equal(kind(() => l.edit('old\\.reddit\\.com', 'news\\.ycombinator\\.com', UNBLOCK_PASSAGE)), 'Duplicate');
  assert.equal(kind(() => l.edit('old\\.reddit\\.com', '(', UNBLOCK_PASSAGE)), 'Invalid');
  assert.equal(kind(() => l.edit('missing', null, UNBLOCK_PASSAGE)), 'NotFound');

  l.edit('old\\.reddit\\.com', null, UNBLOCK_PASSAGE);
  assert.deepEqual(l.patterns(), ['news\\.ycombinator\\.com']);
  assert.ok(!l.matches('https://old.reddit.com/'));
});

test('stored lists are cleaned on load', () => {
  const l = BlockList.fromSettings({
    patterns: ['a\\.com', '(', 'a\\.com', ' https://b.com ', 42],
    message: 'Not now.\u202E\n',
  });
  assert.deepEqual(l.patterns(), ['a\\.com', 'b.com']);
  assert.equal(l.message(), 'Not now.');
  // Nothing stored, or something else entirely.
  assert.deepEqual(BlockList.fromSettings(undefined).settings(), { patterns: [], message: '', focus_patterns: [], focus_until_ms: 0 });
  assert.equal(BlockList.fromSettings({ focus_until_ms: -5 }).settings().focus_until_ms, 0);
});

test('site pattern blocks the site and its subdomains only', () => {
  const p = B.sitePattern('https://www.reddit.com/r/x', registrable);
  assert.equal(p, '(^|\\.)reddit\\.com(:|/)');
  const l = list([p]);
  assert.ok(l.matches('https://reddit.com/'));
  assert.ok(l.matches('https://old.reddit.com/r/rust'));
  assert.ok(!l.matches('https://notreddit.com/'));
  assert.ok(!l.matches('https://reddit.com.evil.example/'));
  // Rust's regex::escape escapes '-' too; still a valid pattern here.
  const dash = B.sitePattern('https://a.my-site.co.uk/', registrable);
  assert.equal(dash, '(^|\\.)my\\-site\\.co\\.uk(:|/)');
  assert.ok(list([dash]).matches('https://my-site.co.uk/x'));
});

test('site keys (blocking.rs)', () => {
  const k = (s) => B.siteKey(s, registrable);
  assert.equal(k('https://www.news.co.uk/a'), 'news.co.uk');
  assert.equal(k('https://user.github.io/'), 'user.github.io');
  assert.equal(k('http://192.168.1.1/'), '192.168.1.1');
  assert.equal(k('https://xn--mnchen-3ya.de/'), 'xn--mnchen-3ya.de');
  assert.equal(k('https://münchen.de/'), 'xn--mnchen-3ya.de');
  assert.equal(k('about:blank'), null);
  assert.equal(k('https://[::1]/'), null);
  assert.equal(k('http://localhost:3000/'), 'localhost');
});

test('normalise_site', () => {
  assert.equal(B.normaliseSite(' Example.COM. '), 'example.com');
  assert.equal(B.normaliseSite('bad"]}regex('), null);
  assert.equal(B.normaliseSite('-a.com'), null);
  assert.equal(B.normaliseSite(''), null);
});

test('sanitize_page_text', () => {
  assert.equal(B.sanitizePageText('Pay\u202Elapyap\u202C\n\tnow\u0000', 100), 'Paylapyap now');
  assert.equal(B.sanitizePageText('  a   b  ', 100), 'a b');
  assert.equal(B.sanitizePageText('abcdef', 3), 'abc…');
  assert.equal(B.cleanMessage('x'.repeat(600)).length, 501);
});

// ---- focus mode -----------------------------------------------------------------

const HOUR = 60 * 60 * 1000;
const T0 = 1_800_000_000_000;

function focusList(patterns) {
  return BlockList.fromSettings({ focus_patterns: patterns });
}

test('focus patterns block only while focus mode is on', () => {
  const l = focusList(['reddit\\.com']);
  l.setClock(T0);
  assert.ok(!l.focusActive());
  assert.ok(!l.matches('https://reddit.com/'));
  l.startFocus(T0 + HOUR, T0);
  assert.ok(l.focusActive());
  assert.equal(l.focusUntilMs(), T0 + HOUR);
  assert.equal(l.blockedBy('https://www.reddit.com/r/rust'), 'focus');
  assert.ok(!l.matches('https://example.com/'));
  // Past its end the clock turns it off and clears the end.
  assert.ok(l.setClock(T0 + HOUR));
  assert.ok(!l.focusActive());
  assert.equal(l.settings().focus_until_ms, 0);
  assert.ok(!l.matches('https://reddit.com/'));
});

test('the main list wins over focus', () => {
  const l = BlockList.fromSettings({
    patterns: ['a\\.com'],
    focus_patterns: ['a\\.com', 'b\\.com'],
    focus_until_ms: T0 + HOUR,
  });
  // Off until the time is given.
  assert.equal(l.blockedBy('https://b.com/'), null);
  l.setClock(T0);
  assert.equal(l.blockedBy('https://a.com/'), 'list');
  assert.equal(l.blockedBy('https://b.com/'), 'focus');
});

test('focus mode lasts a minute to twelve hours and only grows', () => {
  const l = focusList(['x\\.com']);
  assert.equal(kind(() => l.startFocus(T0 + 30_000, T0)), 'FocusTooShort');
  assert.equal(kind(() => l.startFocus(T0 + 12 * HOUR + 1, T0)), 'FocusTooLong');
  assert.equal(kind(() => l.startFocus(T0 - HOUR, T0)), 'FocusTooShort');
  assert.equal(kind(() => l.startFocus('soon', T0)), 'FocusTooShort');
  l.startFocus(T0 + 12 * HOUR, T0);
  assert.equal(kind(() => l.startFocus(T0 + 2 * HOUR, T0 + HOUR)), 'FocusShorter');
  // Extending: 12 hours from now at most.
  l.startFocus(T0 + 13 * HOUR, T0 + HOUR);
  assert.equal(l.focusUntilMs(), T0 + 13 * HOUR);
});

test('ending focus early and editing its list need the passage while it is on', () => {
  const l = focusList(['x\\.com', 'y\\.com']);
  l.startFocus(T0 + HOUR, T0);
  assert.equal(kind(() => l.endFocus('nope')), 'Passage');
  assert.equal(kind(() => l.editFocus('x\\.com', null, '')), 'Passage');
  assert.equal(l.addFocus('z\\.com'), 'z\\.com');
  l.editFocus('x\\.com', null, UNBLOCK_PASSAGE);
  l.endFocus(UNBLOCK_PASSAGE);
  assert.ok(!l.focusActive());
  // Off: the list is changed freely.
  l.editFocus('y\\.com', 'w\\.com', '');
  assert.deepEqual(l.focusPatterns(), ['w\\.com', 'z\\.com']);
  // The main list still always needs it.
  assert.equal(kind(() => l.edit('w\\.com', null, '')), 'Passage');
});

test('stored focus lists are cleaned on load', () => {
  const l = BlockList.fromSettings({ focus_patterns: ['a\\.com', '(', 'a\\.com'] });
  assert.deepEqual(l.focusPatterns(), ['a\\.com']);
});

test('clone keeps the clock', () => {
  const l = focusList(['x\\.com']);
  l.startFocus(T0 + HOUR, T0);
  const c = l.clone();
  assert.ok(c.focusActive());
  c.add('y\\.com');
  assert.deepEqual(l.patterns(), []);
});

test('the blocked page address carries the blocked address', () => {
  const p = B.blockedPagePath('https://a.com/x?y=1&z=2#f');
  assert.equal(new URL(p, 'https://ext.invalid/').searchParams.get('u'), 'https://a.com/x?y=1&z=2#f');
  assert.equal(B.shownUrl('https://a.com/' + 'x'.repeat(300)).length, 200);
  assert.equal(B.shownUrl('javascript:alert(1)'), 'javascript:');
});

// ---- the suffix list --------------------------------------------------------------

test('public suffix rules: exceptions, wildcards, private domains, unknown TLDs', () => {
  assert.equal(psl.registrable('www.reddit.com'), 'reddit.com');
  assert.equal(psl.registrable('com'), null);
  assert.equal(psl.registrable('github.io'), null);
  assert.equal(psl.registrable('www.ck'), 'www.ck'); // !www.ck
  assert.equal(psl.registrable('foo.bar.ck'), 'foo.bar.ck'); // *.ck
  assert.equal(psl.registrable('city.kawasaki.jp'), 'city.kawasaki.jp');
  assert.equal(psl.registrable('a.b.unknowntld'), 'b.unknowntld');
  assert.equal(psl.registrable('a..com'), null);
});
