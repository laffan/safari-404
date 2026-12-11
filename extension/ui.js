// Shared by the options page and the popup: the extension API, element
// helpers, asking the background script (as Snorkle's chrome invokes the
// core), toasts and small preferences. Every string shown is set with
// textContent.
(function (root) {
  'use strict';
  const api = root.browser ?? root.chrome;

  const $ = (id) => document.getElementById(id);

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  /** Runs a background command (background.js, COMMANDS); rejects with its error. */
  function invoke(cmd, args) {
    return api.runtime.sendMessage({ cmd, args: args || {} }).then((r) => {
      if (!r) throw new Error('The extension did not answer. Try again.');
      if (!r.ok) throw new Error(r.error);
      return r.value;
    });
  }

  const errorText = (e) => (e && e.message ? e.message : String(e));

  let toastTimer = 0;
  function toast(text) {
    let t = document.querySelector('.toast');
    if (!t) {
      t = el('div', 'toast');
      t.setAttribute('role', 'status');
      document.body.append(t);
    }
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  // UI preferences (the last focus duration chosen), in the page's own storage.
  function pref(k) {
    try {
      return localStorage.getItem('404.' + k);
    } catch (e) {
      return null;
    }
  }
  function setPref(k, v) {
    try {
      localStorage.setItem('404.' + k, v);
    } catch (e) {
      // Not kept.
    }
  }

  /** Whether focus mode is on, from a BlockedState. */
  function focusOn(blocked) {
    return !!(blocked && blocked.focus_until_ms && blocked.focus_until_ms > Date.now());
  }

  root.UI = { api, $, el, invoke, errorText, toast, pref, setPref, focusOn };
})(globalThis);
