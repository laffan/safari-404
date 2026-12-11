// The block lists: a port of Snorkle's `snorkle_core::blocklist`
// (crates/snorkle-core/src/blocklist/mod.rs) to JavaScript, so the same
// rules run inside Safari.
//
// Patterns are regular expressions matched case-insensitively, anywhere,
// against a web address without its scheme, user info, query or fragment:
// `host[:port]/path`, e.g. `www.reddit.com/r/rust/`. `reddit\.com` blocks
// every Reddit page; `(^|\.)x\.com/` blocks x.com and its subdomains but
// not netflix.com; `youtube\.com/shorts` blocks only Shorts.
//
// Two lists:
// - Blocked: always blocked. Adding a pattern is free. Changing or
//   removing one requires the passage below, typed out in full: the
//   options page asks for it letter by letter (no pasting) and sends it
//   with the change, and the change is refused here unless it matches
//   exactly.
// - Focus Blocked: blocked only while focus mode is on, until a time at
//   most MAX_FOCUS_MS (12 hours) ahead. Adding a focus pattern and starting
//   or extending focus mode are free; while it is on, changing or removing
//   a focus pattern and ending it early need the passage, as the main list
//   does.
//
// The list has no clock of its own: callers give it the time
// (`setClock`) before asking it anything that depends on focus mode.
//
// This is a commitment device, not a security boundary: the list lives in
// the extension's storage, and the extension can be turned off in
// Safari's settings.
//
// Differences from the Rust original, all forced by JavaScript:
// - Patterns use JavaScript's regular expressions instead of Rust's
//   `regex` crate. The syntax the two share is the same; backreferences
//   and look-around, which Rust's crate does not have, are refused here
//   too so a list means the same thing in both. JavaScript's engine
//   backtracks, so a pathological pattern such as `(a+)+$` can be slow on
//   a long address; Rust's cannot. Snorkle's compiled-size limits have no
//   JavaScript equivalent and are not enforced.
// - Errors carry JavaScript's wording for invalid patterns.
//
// Loaded as a classic script (background, content script, pages) and as a
// CommonJS module (the tests under Node).
(function (root) {
  'use strict';

  /** What must be typed to change or remove a blocked address. */
  const UNBLOCK_PASSAGE = 'The only way to get rid of a temptation is to yield to it. Resist it, and your soul grows sick with longing for the things it has forbidden to itself, with desire for what its monstrous laws have made monstrous and unlawful.';

  const MAX_PATTERNS = 500;
  const MAX_PATTERN_LEN = 300;
  const MAX_MESSAGE_CHARS = 500;
  const DEFAULT_MESSAGE = 'You blocked this site.';
  /** The title of a page blocked by focus mode (the page adds the time). */
  const FOCUS_MESSAGE = 'Focus mode is on.';
  /** Focus mode lasts at most this long from when it is started (or extended). */
  const MAX_FOCUS_MS = 12 * 60 * 60 * 1000;
  /** And at least this long. */
  const MIN_FOCUS_MS = 60 * 1000;

  // ---- errors ---------------------------------------------------------------

  const MESSAGES = {
    Empty: () => 'Enter an address pattern.',
    TooLong: () => `That pattern is too long (at most ${MAX_PATTERN_LEN} characters).`,
    TooMany: () => `The list is full (${MAX_PATTERNS} patterns).`,
    Duplicate: () => 'That pattern is already in the list.',
    Invalid: (e) => `Not a valid pattern: ${e}`,
    NotFound: () => 'That pattern is no longer in the list.',
    Passage: () => 'The passage was not typed exactly.',
    FocusTooShort: () => 'Focus mode lasts at least a minute.',
    FocusTooLong: () => 'Focus mode lasts at most 12 hours.',
    FocusShorter: () => 'Focus mode is already on until later. It can be extended; ending it early needs the passage.',
  };

  class BlockError extends Error {
    constructor(kind, detail) {
      super(MESSAGES[kind](detail));
      this.name = 'BlockError';
      this.kind = kind;
      if (detail !== undefined) this.detail = detail;
    }
  }

  // ---- text -----------------------------------------------------------------

  // Rust's `char::is_whitespace` (the Unicode White_Space property).
  const WHITE_SPACE = /^[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]$/u;
  // Snorkle's `text::is_stripped`: control characters (Cc), bidi controls
  // and invisible characters.
  const STRIPPED = /^[\p{Cc}\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]$/u;
  const CONTROL = /\p{Cc}/u;

  /**
   * Snorkle's `text::sanitize_page_text`: control, bidi-control and
   * invisible characters removed, runs of whitespace collapsed to one
   * space, at most `maxChars` characters (an ellipsis is appended when
   * cut).
   */
  function sanitizePageText(input, maxChars) {
    let out = '';
    let count = 0;
    let pendingSpace = false;
    for (const c of String(input)) {
      if (WHITE_SPACE.test(c)) {
        pendingSpace = out.length > 0;
        continue;
      }
      if (STRIPPED.test(c)) continue;
      if (pendingSpace) {
        if (count + 1 >= maxChars) return out + '…';
        out += ' ';
        count += 1;
        pendingSpace = false;
      }
      if (count >= maxChars) return out + '…';
      out += c;
      count += 1;
    }
    return out;
  }

  function cleanMessage(m) {
    return sanitizePageText(m, MAX_MESSAGE_CHARS);
  }

  // ---- patterns ---------------------------------------------------------------

  // What Rust's `regex` crate refuses and JavaScript accepts: backreferences
  // and look-around. Returns the reason, or null.
  function unsupportedSyntax(p) {
    let inClass = false;
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (c === '\\') {
        const n = p[i + 1];
        if (!inClass && n !== undefined && (/[1-9]/.test(n) || (n === 'k' && p[i + 2] === '<'))) {
          return 'backreferences are not supported';
        }
        i++;
        continue;
      }
      if (inClass) {
        if (c === ']') inClass = false;
        continue;
      }
      if (c === '[') {
        inClass = true;
        // `[]` and `[^]` take a literal `]` first in Rust; JavaScript reads
        // them as empty classes. Either way the next `]` does not close.
        continue;
      }
      if (c === '(' && p[i + 1] === '?') {
        const rest = p.slice(i + 2, i + 4);
        if (rest[0] === '=' || rest[0] === '!' || rest === '<=' || rest === '<!') {
          return 'look-around, including look-ahead and look-behind, is not supported';
        }
      }
    }
    return null;
  }

  // An engine error without its drawing of the pattern: JavaScriptCore and
  // V8 both start with "Invalid regular expression: /…/i: ".
  function regexError(e) {
    return String((e && e.message) || e)
      .replace(/^Invalid regular expression:\s*(\/.*\/[a-z]*:\s*)?/s, '')
      .trim();
  }

  function compileOne(p) {
    return new RegExp(p, 'i');
  }

  /**
   * A pattern as stored: trimmed, and a leading `http://` or `https://`
   * dropped (addresses are matched without their scheme, so a pasted
   * address still works). Checked to compile on its own. Throws
   * BlockError.
   */
  function cleanPattern(p) {
    let t = String(p).trim();
    for (const scheme of ['https://', 'http://']) {
      if (t.slice(0, scheme.length).toLowerCase() === scheme) {
        t = t.slice(scheme.length);
        break;
      }
    }
    if (!t) throw new BlockError('Empty');
    if ([...t].length > MAX_PATTERN_LEN) throw new BlockError('TooLong');
    if (CONTROL.test(t)) throw new BlockError('Invalid', 'control characters are not allowed');
    const unsupported = unsupportedSyntax(t);
    if (unsupported) throw new BlockError('Invalid', unsupported);
    try {
      compileOne(t);
    } catch (e) {
      throw new BlockError('Invalid', regexError(e));
    }
    return t;
  }

  /** Stored patterns, cleaned: invalid ones and duplicates dropped, at most MAX_PATTERNS. */
  function cleanPatterns(stored) {
    const patterns = [];
    for (const p of Array.isArray(stored) ? stored : []) {
      if (typeof p !== 'string') continue;
      let c;
      try {
        c = cleanPattern(p);
      } catch (e) {
        continue;
      }
      if (!patterns.includes(c) && patterns.length < MAX_PATTERNS) patterns.push(c);
    }
    return patterns;
  }

  function parseUrl(url) {
    if (url instanceof URL) return url;
    try {
      return new URL(String(url));
    } catch (e) {
      return null;
    }
  }

  /**
   * The text patterns are matched against: `host[:port]/path` for http(s)
   * addresses, null for anything else.
   */
  function subject(url) {
    const u = parseUrl(url);
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null;
    const host = u.hostname.replace(/\.+$/, '');
    if (!u.hostname) return null;
    return host + (u.port ? ':' + u.port : '') + u.pathname;
  }

  // ---- the list ---------------------------------------------------------------

  function emptySettings() {
    return { patterns: [], message: '', focus_patterns: [], focus_until_ms: 0 };
  }

  function validMs(v) {
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  }

  class BlockList {
    constructor() {
      this._settings = emptySettings();
      this._set = [];
      this._focusSet = [];
      // Whether focus mode is on at the time last given (setClock); off
      // until a time is given.
      this._focusOn = false;
    }

    /**
     * Builds the list from stored settings, dropping patterns that are
     * invalid or duplicated (storage edited by hand, a newer version).
     * Focus mode is off until setClock is given the time.
     */
    static fromSettings(s) {
      s = s && typeof s === 'object' ? s : {};
      const list = new BlockList();
      list._settings = {
        patterns: cleanPatterns(s.patterns),
        message: typeof s.message === 'string' ? cleanMessage(s.message) : '',
        focus_patterns: cleanPatterns(s.focus_patterns),
        focus_until_ms: validMs(s.focus_until_ms),
      };
      list._compile(false);
      list._compile(true);
      return list;
    }

    clone() {
      const c = BlockList.fromSettings(this.settings());
      c._focusOn = this._focusOn;
      return c;
    }

    _patternsOf(focus) {
      return focus ? this._settings.focus_patterns : this._settings.patterns;
    }

    _compile(focus) {
      const set = this._patternsOf(focus).map(compileOne);
      if (focus) this._focusSet = set;
      else this._set = set;
    }

    /** What is stored: a copy. */
    settings() {
      const s = this._settings;
      return { patterns: [...s.patterns], message: s.message, focus_patterns: [...s.focus_patterns], focus_until_ms: s.focus_until_ms };
    }

    patterns() {
      return [...this._settings.patterns];
    }

    focusPatterns() {
      return [...this._settings.focus_patterns];
    }

    /** Whether focus mode is on (at the time last given). */
    focusActive() {
      return this._focusOn;
    }

    /** When focus mode ends (ms since the Unix epoch) while it is on, else null. */
    focusUntilMs() {
      return this._focusOn ? this._settings.focus_until_ms : null;
    }

    /**
     * Gives the list the time (ms since the Unix epoch). Focus mode is on
     * until its end; once past it, it is off and its end is cleared.
     * Returns whether focus mode turned on or off.
     */
    setClock(nowMs) {
      const on = this._settings.focus_until_ms > nowMs;
      if (!on) this._settings.focus_until_ms = 0;
      const changed = on !== this._focusOn;
      this._focusOn = on;
      return changed;
    }

    /**
     * Starts focus mode until `untilMs`, or extends it. Refused when the
     * end is less than a minute or more than 12 hours from `nowMs`, or
     * earlier than the end of focus mode already on.
     */
    startFocus(untilMs, nowMs) {
      this.setClock(nowMs);
      if (!(typeof untilMs === 'number' && Number.isFinite(untilMs)) || untilMs < nowMs + MIN_FOCUS_MS) {
        throw new BlockError('FocusTooShort');
      }
      if (untilMs > nowMs + MAX_FOCUS_MS) throw new BlockError('FocusTooLong');
      if (this._focusOn && untilMs < this._settings.focus_until_ms) throw new BlockError('FocusShorter');
      this._settings.focus_until_ms = Math.floor(untilMs);
      this._focusOn = true;
    }

    /** Ends focus mode early. Refused unless `passage` is exactly UNBLOCK_PASSAGE (nothing to end when it is off). */
    endFocus(passage) {
      if (this._focusOn && passage !== UNBLOCK_PASSAGE) throw new BlockError('Passage');
      this._settings.focus_until_ms = 0;
      this._focusOn = false;
    }

    /** The message for a blocked page. */
    message() {
      return this._settings.message || DEFAULT_MESSAGE;
    }

    /** Whether a visit to `url` is blocked (by either list). */
    matches(url) {
      return this.blockedBy(url) !== null;
    }

    /**
     * Which list blocks a visit to `url`, if either does (the main list
     * first): 'list', 'focus' (Focus Blocked, while focus mode is on) or
     * null.
     */
    blockedBy(url) {
      const s = subject(url);
      if (s === null) return null;
      if (this._set.some((r) => r.test(s))) return 'list';
      if (this._focusOn && this._focusSet.some((r) => r.test(s))) return 'focus';
      return null;
    }

    /** The first pattern of the main list that blocks `url`, if any. */
    matchingPattern(url) {
      const s = subject(url);
      if (s === null) return null;
      const i = this._set.findIndex((r) => r.test(s));
      return i < 0 ? null : this._settings.patterns[i];
    }

    /** Appends a pattern. Returns the pattern as stored. */
    add(pattern) {
      return this._addTo(false, pattern);
    }

    /** Appends a pattern to Focus Blocked. Returns the pattern as stored. */
    addFocus(pattern) {
      return this._addTo(true, pattern);
    }

    _addTo(focus, pattern) {
      const p = cleanPattern(pattern);
      const list = this._patternsOf(focus);
      if (list.includes(p)) throw new BlockError('Duplicate');
      if (list.length >= MAX_PATTERNS) throw new BlockError('TooMany');
      list.push(p);
      this._compile(focus);
      return p;
    }

    /**
     * Replaces `old` with `replacement`, or removes it when `replacement`
     * is null. Refused unless `passage` is exactly UNBLOCK_PASSAGE.
     */
    edit(old, replacement, passage) {
      if (passage !== UNBLOCK_PASSAGE) throw new BlockError('Passage');
      this._editIn(false, old, replacement);
    }

    /** The same for Focus Blocked: the passage is needed only while focus mode is on. */
    editFocus(old, replacement, passage) {
      if (this._focusOn && passage !== UNBLOCK_PASSAGE) throw new BlockError('Passage');
      this._editIn(true, old, replacement);
    }

    _editIn(focus, old, replacement) {
      const list = this._patternsOf(focus);
      const i = list.indexOf(old);
      if (i < 0) throw new BlockError('NotFound');
      if (replacement === null || replacement === undefined) {
        list.splice(i, 1);
      } else {
        const n = cleanPattern(replacement);
        if (n !== old && list.includes(n)) throw new BlockError('Duplicate');
        list[i] = n;
      }
      this._compile(focus);
    }

    setMessage(message) {
      this._settings.message = cleanMessage(message);
    }
  }

  // ---- sites ------------------------------------------------------------------

  /**
   * Lowercase ASCII domain made of `[a-z0-9-]` labels (or an IPv4
   * address), else null. Guarantees the value is safe to embed in a
   * regular expression.
   */
  function normaliseSite(s) {
    s = String(s).trim().replace(/\.+$/, '').replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (!s || s.length > 253) return null;
    const ok = s.split('.').every((l) => l.length > 0 && l.length <= 63 && /^[a-z0-9-]+$/.test(l) && !l.startsWith('-') && !l.endsWith('-'));
    return ok ? s : null;
  }

  const IPV4 = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

  /**
   * The site key used by "Block This Site": the registrable domain
   * (eTLD+1) of an http(s) URL, or the host when there is none (IP,
   * localhost). ASCII/punycode only. `registrable(host)` returns the
   * registrable domain or null (psl.js).
   */
  function siteKey(url, registrable) {
    const u = parseUrl(url);
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null;
    const host = u.hostname;
    if (!host) return null;
    // IPv6 literals cannot be expressed in the pattern.
    if (host.startsWith('[')) return null;
    if (IPV4.test(host)) return host;
    const d = host.replace(/\.+$/, '');
    return normaliseSite(registrable(d) || d);
  }

  // Rust's `regex::escape`: its meta characters, backslash-escaped. Every
  // escape it makes is an identity escape in JavaScript too.
  function regexEscape(s) {
    return s.replace(/[\\.+*?()|[\]{}^$#&\-~]/g, '\\$&');
  }

  /**
   * A pattern for "Block This Site": the site's registrable domain and its
   * subdomains, e.g. `(^|\.)reddit\.com(:|/)` (not `notreddit.com`).
   */
  function sitePattern(url, registrable) {
    const site = siteKey(url, registrable);
    return site === null ? null : `(^|\\.)${regexEscape(site)}(:|/)`;
  }

  // ---- shared by the pages ------------------------------------------------------

  /** The extension page shown instead of a blocked address. */
  function blockedPagePath(url) {
    return 'blocked.html?u=' + encodeURIComponent(String(url).slice(0, 8192));
  }

  /** What the blocked page shows as the address: at most 200 characters. */
  function shownUrl(url) {
    const u = parseUrl(url);
    if (!u) return '';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return u.protocol;
    return [...u.href].slice(0, 200).join('');
  }

  /** A time of day for focus mode's end (12-hour clock), with "tomorrow" when it is not today. */
  function focusTime(ms, now = Date.now()) {
    const d = new Date(ms);
    const t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    return d.toDateString() === new Date(now).toDateString() ? t : `${t} tomorrow`;
  }

  const api = {
    UNBLOCK_PASSAGE,
    MAX_PATTERNS,
    MAX_PATTERN_LEN,
    MAX_MESSAGE_CHARS,
    DEFAULT_MESSAGE,
    FOCUS_MESSAGE,
    MAX_FOCUS_MS,
    MIN_FOCUS_MS,
    BlockError,
    BlockList,
    cleanPattern,
    cleanMessage,
    sanitizePageText,
    subject,
    normaliseSite,
    siteKey,
    sitePattern,
    regexEscape,
    blockedPagePath,
    shownUrl,
    focusTime,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Blocker = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
