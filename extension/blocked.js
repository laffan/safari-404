// The blocked page: Snorkle's `user_blocked` notice (render.js). Its
// address carries the blocked address (`?u=`); what it shows comes from
// the stored list, read here.
//
// As in Snorkle:
// - focus mode's notices go once it is off (ended early, or its time is
//   past): the page returns to its address, unless the main list blocks
//   that one, which then shows its own message;
// - the main list's notices stay when the pattern is removed, until the
//   page is reloaded (a reload checks again and opens the address if it is
//   no longer blocked).
(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const B = globalThis.Blocker;
  const $ = (id) => document.getElementById(id);

  const target = new URLSearchParams(location.search).get('u') || '';
  // Only web addresses are ever opened from here.
  const openable = B.subject(target) !== null;
  let list = null;
  let shown = null; // 'list' | 'focus' | null
  let timer = 0;

  function open() {
    if (openable) location.replace(target);
  }

  function render(initial) {
    clearTimeout(timer);
    const now = Date.now();
    list.setClock(now);
    const by = list.blockedBy(target);
    if (initial || shown === null) {
      // Loaded (or reloaded): blocked now, or opened.
      if (!by && openable) return open();
      shown = by || 'list';
    } else if (shown === 'focus' && !list.focusActive()) {
      // Focus mode is over: the page, or the main list's notice.
      if (!by && openable) return open();
      shown = 'list';
    }
    // Otherwise the notice stays as it is (Snorkle keeps a notice until
    // the page is reloaded; only focus mode's go by themselves).
    const title = $('notice-title');
    const body = $('notice-body');
    if (shown === 'focus') {
      const until = list.focusUntilMs();
      title.textContent = B.FOCUS_MESSAGE;
      body.textContent = until ? `This site is blocked until ${B.focusTime(until)}.` : 'Focus mode has ended.';
      // Ask again just after it ends.
      if (until) timer = setTimeout(() => render(false), Math.min(until - now + 500, 2 ** 31 - 1));
    } else {
      title.textContent = list.message();
      body.textContent = '';
    }
    $('notice-detail').textContent = B.shownUrl(target);
    document.title = shown === 'focus' ? 'Focus mode' : 'Blocked';
  }

  function load(initial) {
    return api.storage.local.get('blocked').then((got) => {
      list = B.BlockList.fromSettings(got.blocked);
      render(initial);
    });
  }

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.blocked) return;
    list = B.BlockList.fromSettings(changes.blocked.newValue);
    render(false);
  });

  // Go Back skips other entries of this same block in the tab's history
  // (left when the page and the background script both sent the tab here):
  // an entry reached by going back from one moments ago goes back again.
  const BACK_KEY = '404.back';
  function goBack() {
    try {
      sessionStorage.setItem(BACK_KEY, JSON.stringify({ u: target, at: Date.now() }));
    } catch (e) {
      // Not kept: a duplicate entry then takes one more Back.
    }
    history.back();
  }
  function keepGoingBack() {
    let b = null;
    try {
      b = JSON.parse(sessionStorage.getItem(BACK_KEY) || 'null');
      sessionStorage.removeItem(BACK_KEY);
    } catch (e) {
      return false;
    }
    if (!b || b.u !== target || Date.now() - b.at > 3000) return false;
    goBack();
    return true;
  }
  const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
  if (nav && nav.type === 'back_forward' && keepGoingBack()) return;
  // Restored from the back/forward cache: no load, the same question.
  addEventListener('pageshow', (ev) => { if (ev.persisted) keepGoingBack(); });

  // A tab opened straight onto a blocked address has nowhere to go back
  // to, and offers to close instead.
  const back = $('notice-secondary');
  if (history.length > 1) {
    back.addEventListener('click', goBack);
  } else {
    back.textContent = 'Close Tab';
    back.addEventListener('click', () => {
      api.tabs.getCurrent().then((t) => t && api.tabs.remove(t.id)).catch(() => window.close());
    });
  }

  load(true).catch((e) => {
    $('notice-title').textContent = B.DEFAULT_MESSAGE;
    $('notice-body').textContent = String(e);
  });
})();
