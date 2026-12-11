// Content script (top frame of every http/https page, from
// document_start): the backstop for what the background script does not
// see in time, and Safari's only way to see a single-page app change its
// address (it has no webNavigation.onHistoryStateUpdated).
//
// When the page's address is blocked, the page is stopped and hidden at
// once and replaced with the blocked page (`location.replace`, so the
// blocked address does not stay in the tab's history). The list is read
// from storage, as the background script stores it; this script never
// changes it.
(() => {
  'use strict';
  if (window.top !== window) return;
  const api = globalThis.browser ?? globalThis.chrome;
  const B = globalThis.Blocker;

  let list = null;
  let lastHref = '';
  let leaving = false;

  function load() {
    return api.storage.local.get('blocked').then((got) => {
      list = B.BlockList.fromSettings(got.blocked);
    });
  }

  function hide() {
    const style = document.createElement('style');
    style.textContent = 'html { visibility: hidden !important; }';
    (document.head || document.documentElement).appendChild(style);
  }

  function leave() {
    if (leaving) return;
    leaving = true;
    try {
      window.stop();
    } catch (e) {
      // Nothing to stop.
    }
    hide();
    const from = location.href;
    try {
      location.replace(api.runtime.getURL(B.blockedPagePath(from)));
    } catch (e) {
      // Fall through to the background script.
    }
    // Still here: the background script sends the tab away instead.
    setTimeout(() => {
      if (location.href === from) api.runtime.sendMessage({ type: 'leave' }).catch(() => {});
    }, 1500);
  }

  /** Checks the current address; returns whether it is blocked. */
  function check() {
    lastHref = location.href;
    if (!list) return false;
    list.setClock(Date.now());
    if (!list.matches(location.href)) return false;
    leave();
    return true;
  }

  load().then(check, () => {});

  // Patterns added, or focus mode started, while the page is open.
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.blocked) return;
    list = B.BlockList.fromSettings(changes.blocked.newValue);
    check();
  });

  // In-page address changes (history.pushState, replaceState): the content
  // script's world does not see the page's calls, so the address is
  // compared twice a second; popstate and hashchange come at once.
  setInterval(() => {
    if (!leaving && location.href !== lastHref) check();
  }, 500);
  addEventListener('popstate', check);
  addEventListener('hashchange', check);
  // Back/forward cache: the page comes back without loading again.
  addEventListener('pageshow', (ev) => {
    if (ev.persisted) {
      leaving = false;
      check();
    }
  });

  // The background script asks when it sees this tab on a blocked address.
  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'enforce') return false;
    if (list) {
      sendResponse({ blocked: check(), href: location.href });
      return false;
    }
    load().then(
      () => sendResponse({ blocked: check(), href: location.href }),
      () => sendResponse({ blocked: false, href: location.href })
    );
    return true;
  });
})();
