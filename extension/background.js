// The background script: Snorkle's core for this extension. It owns every
// change to the block lists (the options page and the popup ask it, as
// Snorkle's chrome asks Rust; content scripts cannot), stores them, ends
// focus mode on time, and sends blocked navigations to the blocked page.
//
// Enforcement, in the order it usually happens (Safari offers no blocking
// webRequest, and the redirect target is an extension page):
// 1. webNavigation.onBeforeNavigate (main frame): the tab is sent to
//    blocked.html before the page loads.
// 2. The content script (content.js) checks the address at document_start
//    and when it changes in the page (single-page apps: Safari has no
//    webNavigation.onHistoryStateUpdated), and replaces the page itself.
// 3. tabs.onUpdated and list changes: open tabs whose address is now
//    blocked are asked to replace themselves, or are sent there from here.
// Frames inside pages are not affected, as in Snorkle.
//
// Manifest v3 background pages are not persistent in Safari: every
// listener is registered at the top level, and nothing is kept between
// wakes except in storage.
'use strict';

const api = globalThis.browser ?? globalThis.chrome;
const B = globalThis.Blocker;
const KEY = 'blocked';

// ---- the stored list ----------------------------------------------------------

let cached = null; // BlockList, kept in step with storage (onChanged below)

async function storedList() {
  const got = await api.storage.local.get(KEY);
  return B.BlockList.fromSettings(got[KEY]);
}

/** The list as stored, given the time. */
async function listNow() {
  if (!cached) cached = await storedList();
  const l = cached.clone();
  l.setClock(Date.now());
  return l;
}

/** What the options page and the popup are given (Snorkle's BlockedState). */
function blockedState(list) {
  return {
    patterns: list.patterns(),
    message: list.settings().message,
    default_message: B.DEFAULT_MESSAGE,
    passage: B.UNBLOCK_PASSAGE,
    focus_patterns: list.focusPatterns(),
    // Ms since the Unix epoch; null while focus mode is off.
    focus_until_ms: list.focusUntilMs(),
    max_focus_ms: B.MAX_FOCUS_MS,
  };
}

// Changes run one at a time, each on the list as last stored.
let chain = Promise.resolve();
function serial(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

/**
 * Applies `f` to the stored list (given the time first) and stores the
 * result. Open pages that are now blocked are sent away by the storage
 * change (content scripts and `onStored` below); blocked pages whose focus
 * mode is over return to their address (blocked.js).
 */
function changeBlocked(f) {
  return serial(async () => {
    const list = await storedList();
    const now = Date.now();
    const before = JSON.stringify(list.settings());
    list.setClock(now);
    const value = f(list, now);
    if (JSON.stringify(list.settings()) !== before) {
      await api.storage.local.set({ [KEY]: list.settings() });
    }
    cached = list.clone();
    scheduleFocusEnd(list);
    return { value, state: blockedState(list) };
  });
}

// ---- focus mode's end ------------------------------------------------------------

const FOCUS_ALARM = 'focus-end';

function scheduleFocusEnd(list) {
  const until = list.focusUntilMs();
  if (!api.alarms) return;
  if (until) api.alarms.create(FOCUS_ALARM, { when: until + 500 });
  else api.alarms.clear(FOCUS_ALARM);
}

// The alarm clears the stored end once it has passed (as Snorkle's
// `set_clock` does). Blocking itself stops on time without it: every check
// gives the list the time.
if (api.alarms) {
  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === FOCUS_ALARM) changeBlocked(() => {}).catch((e) => console.error('[404] focus mode end:', e));
  });
}

// At launch and install: the stored list cleaned and given the time (focus
// mode may have ended while Safari was closed), its end watched.
function settle() {
  changeBlocked(() => {}).catch((e) => console.error('[404] loading the block list:', e));
}
api.runtime.onStartup.addListener(settle);
api.runtime.onInstalled.addListener(settle);

// ---- enforcement -------------------------------------------------------------------

function blockedPageUrl(url) {
  return api.runtime.getURL(B.blockedPagePath(url));
}

function isBlockedPage(url) {
  return typeof url === 'string' && url.startsWith(api.runtime.getURL('blocked.html'));
}

// The last redirect per tab: the same one again within a moment (two
// events for one navigation) would add a second blocked page to the tab's
// history.
const recent = new Map(); // tabId -> { url, at }
const REPEAT_MS = 2000;

function redirectTab(tabId, url) {
  const now = Date.now();
  const last = recent.get(tabId);
  if (last && last.url === url && now - last.at < REPEAT_MS) return Promise.resolve();
  recent.set(tabId, { url, at: now });
  return api.tabs.update(tabId, { url: blockedPageUrl(url) }).catch((e) => console.warn('[404] redirect failed:', e));
}

api.tabs.onRemoved.addListener((tabId) => recent.delete(tabId));

/** The tab's address if the list blocks it now (and it is not the blocked page already). */
async function blockedTabUrl(tabId) {
  const tab = await api.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.url || isBlockedPage(tab.url)) return null;
  const list = await listNow();
  return list.matches(tab.url) ? tab.url : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A tab showing a blocked address. A page with the content script handles
// its own address: it replaces itself, which keeps the blocked address out
// of the tab's history (or, if it is a page still being left, the next
// page's content script does). Without one, the tab is looked at again a
// moment later (a page that was leaving has gone to the blocked page by
// then) and sent there from here.
async function enforceTab(tabId) {
  if (!(await blockedTabUrl(tabId))) return;
  const reply = await api.tabs.sendMessage(tabId, { type: 'enforce' }).catch(() => null);
  if (reply) return;
  await sleep(400);
  const url = await blockedTabUrl(tabId);
  if (url) redirectTab(tabId, url);
}

if (api.webNavigation) {
  api.webNavigation.onBeforeNavigate.addListener((d) => {
    if (d.frameId !== 0 || d.tabId < 0) return;
    listNow().then((list) => {
      if (list.matches(d.url)) redirectTab(d.tabId, d.url);
    });
  });
}

api.tabs.onUpdated.addListener((tabId, info) => {
  if (!info.url || isBlockedPage(info.url)) return;
  listNow().then((list) => {
    if (list.matches(info.url)) enforceTab(tabId);
  });
});

// The list changed (here, or in another window's extension pages): pages
// open on an address that is now blocked are hidden at once, as Snorkle
// does (content scripts react too; this covers tabs without one).
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[KEY]) return;
  cached = B.BlockList.fromSettings(changes[KEY].newValue);
  onStored();
});

async function onStored() {
  const list = await listNow();
  const tabs = await api.tabs.query({}).catch(() => []);
  for (const t of tabs) {
    if (t.id !== undefined && t.url && !isBlockedPage(t.url) && list.matches(t.url)) enforceTab(t.id);
  }
}

// ---- commands from the options page and the popup ------------------------------------

function patternArg(p) {
  if (typeof p !== 'string') throw new Error('Enter an address pattern.');
  if (p.length > 4 * B.MAX_PATTERN_LEN) throw new Error('That pattern is too long.');
  return p;
}

function replacementArg(r) {
  return r === null || r === undefined ? null : patternArg(r);
}

function passageArg(p) {
  return typeof p === 'string' ? p : '';
}

let suffixes = null;
async function registrableFn() {
  if (!suffixes) suffixes = await Psl.load(api.runtime.getURL('public_suffix_list.dat'));
  return (host) => suffixes.registrable(host);
}

async function tabUrl(tabId) {
  const tab = typeof tabId === 'number' ? await api.tabs.get(tabId).catch(() => null) : null;
  if (!tab || !tab.url) throw new Error('No page to block');
  return tab.url;
}

/** The tab's site and its subdomains as a pattern, from the tab's address (not from the caller). */
async function tabSitePattern(tabId) {
  const url = await tabUrl(tabId);
  const p = B.sitePattern(url, await registrableFn());
  if (!p) throw new Error('This address cannot be blocked by site.');
  return p;
}

const COMMANDS = {
  async get_blocked() {
    return blockedState(await listNow());
  },
  // The site "Block This Site" would block, for the popup's label.
  async site_for_tab({ tabId }) {
    const url = await tabUrl(tabId).catch(() => null);
    if (!url || isBlockedPage(url)) return { site: null };
    return { site: B.siteKey(url, await registrableFn()) };
  },
  async add_blocked({ pattern }) {
    patternArg(pattern);
    return (await changeBlocked((l) => l.add(pattern))).state;
  },
  async add_focus_blocked({ pattern }) {
    patternArg(pattern);
    return (await changeBlocked((l) => l.addFocus(pattern))).state;
  },
  // "Block This Site": the tab's site and its subdomains. Returns the pattern added.
  async block_site({ tabId }) {
    const pattern = await tabSitePattern(tabId);
    return (await changeBlocked((l) => l.add(pattern))).value;
  },
  // "Focus Block This Site": the same, into Focus Blocked.
  async focus_block_site({ tabId }) {
    const pattern = await tabSitePattern(tabId);
    return (await changeBlocked((l) => l.addFocus(pattern))).value;
  },
  // Changes (`replacement`) or removes (null) a pattern. Refused unless
  // `passage` is the unblock passage, typed out in full.
  async edit_blocked({ pattern, replacement, passage }) {
    const r = replacementArg(replacement);
    return (await changeBlocked((l) => l.edit(pattern, r, passageArg(passage)))).state;
  },
  // The same for Focus Blocked: the passage is needed only while focus mode is on.
  async edit_focus_blocked({ pattern, replacement, passage }) {
    const r = replacementArg(replacement);
    return (await changeBlocked((l) => l.editFocus(pattern, r, passageArg(passage)))).state;
  },
  // Starts focus mode until `untilMs`, or extends it: at least a minute and
  // at most 12 hours from now, never earlier than an end already set.
  async start_focus({ untilMs }) {
    return (await changeBlocked((l, now) => l.startFocus(untilMs, now))).state;
  },
  // Ends focus mode early: refused unless `passage` is the unblock passage.
  async end_focus({ passage }) {
    return (await changeBlocked((l) => l.endFocus(passageArg(passage)))).state;
  },
  // The message shown on a blocked page (empty: the default).
  async set_blocked_message({ message }) {
    const m = [...String(message ?? '')].slice(0, 4 * B.MAX_MESSAGE_CHARS).join('');
    return (await changeBlocked((l) => l.setMessage(m))).state;
  },
};

function fromExtensionPage(sender) {
  return sender && sender.id === api.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(api.runtime.getURL(''));
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  // A content script whose page is blocked and could not leave by itself:
  // checked against the list here, then sent away from here.
  if (msg.type === 'leave' && sender && sender.tab && sender.tab.id !== undefined) {
    const url = sender.url || sender.tab.url;
    listNow().then((list) => {
      if (url && list.matches(url)) redirectTab(sender.tab.id, url);
    });
    return false;
  }
  if (typeof msg.cmd !== 'string' || !Object.prototype.hasOwnProperty.call(COMMANDS, msg.cmd)) return false;
  // Only the extension's own pages change the lists.
  if (!fromExtensionPage(sender)) return false;
  Promise.resolve()
    .then(() => COMMANDS[msg.cmd](msg.args || {}))
    .then(
      (value) => sendResponse({ ok: true, value }),
      (e) => sendResponse({ ok: false, error: e && e.message ? e.message : String(e) })
    );
  return true;
});
