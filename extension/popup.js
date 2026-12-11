// The toolbar button's popup: Snorkle's ⋯ → Block This Site and Focus
// Block This Site (ui/chrome/modes.js, focus.js), and Menu → Start Focus
// Mode… (Focus Mode Until 3:45 PM… while it is on).
'use strict';

const { api, $, invoke, errorText, focusOn } = UI;
const B = Blocker;

let blocked = null;
let tab = null;
let site = null;

function say(text) {
  $('msg').textContent = text;
}

function render() {
  const on = focusOn(blocked);
  $('site').textContent = site || 'This page';
  $('site-note').textContent = site ? '' : 'Only web pages can be blocked by site.';
  $('block-site').disabled = !site;
  $('focus-block-site').disabled = !site;
  $('focus-btn').querySelector('.label').textContent = on ? `Focus Mode Until ${B.focusTime(blocked.focus_until_ms)}…` : 'Start Focus Mode…';
  if (!$('focus-panel').hidden) chooser.render();
}

function load() {
  return invoke('get_blocked').then((b) => { blocked = b; render(); });
}

// A confirmation in place of Snorkle's dialog.
let confirmAction = null;
function askConfirm(text, ok, action) {
  closeFocusPanel();
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  confirmAction = action;
  $('confirm').hidden = false;
  $('confirm-ok').focus();
}
function closeConfirm() {
  confirmAction = null;
  $('confirm').hidden = true;
}
$('confirm-cancel').addEventListener('click', closeConfirm);
$('confirm-ok').addEventListener('click', () => {
  const action = confirmAction;
  closeConfirm();
  if (action) action();
});

// Block This Site: the site and its subdomains, into Blocked. Asked first,
// since only the passage undoes it.
$('block-site').addEventListener('click', () => {
  if (!site || !tab) return;
  say('');
  askConfirm(`Block ${site}? Unblocking it later means typing out a passage in Settings → Blocked.`, 'Block', () => {
    invoke('block_site', { tabId: tab.id })
      .then(() => { say(`Blocked ${site}.`); return load(); })
      .catch((e) => say(errorText(e)));
  });
});

// Focus Block This Site: added at once; while focus mode is on it is
// blocked at once too (and only the passage undoes that), so asked first.
$('focus-block-site').addEventListener('click', () => {
  if (!site || !tab) return;
  say('');
  const add = () => invoke('focus_block_site', { tabId: tab.id })
    .then(() => load())
    .then(() => say(focusOn(blocked) ? `Blocked ${site} until ${B.focusTime(blocked.focus_until_ms)}.` : `${site} is blocked while focus mode is on.`))
    .catch((e) => say(errorText(e)));
  if (!focusOn(blocked)) { add(); return; }
  askConfirm(`Block ${site} until focus mode ends (${B.focusTime(blocked.focus_until_ms)})? Unblocking it earlier means typing out a passage.`, 'Block', add);
});

// Focus mode: the chooser, in the popup.
const chooser = FocusUI.createFocusChooser({
  getBlocked: () => blocked,
  onStarted: (b) => {
    blocked = b;
    closeFocusPanel();
    render();
    say(`Focus mode is on until ${B.focusTime(b.focus_until_ms)}.`);
  },
  onCancel: () => closeFocusPanel(),
  // The passage is long: typed out in the options page.
  onEndEarly: () => openOptions('#end-focus'),
});
$('focus-panel').append(chooser.box);

function closeFocusPanel() {
  $('focus-panel').hidden = true;
  $('focus-btn').setAttribute('aria-expanded', 'false');
}
$('focus-btn').addEventListener('click', () => {
  if (!$('focus-panel').hidden) { closeFocusPanel(); return; }
  closeConfirm();
  say('');
  chooser.reset();
  $('focus-panel').hidden = false;
  $('focus-btn').setAttribute('aria-expanded', 'true');
  chooser.focusFirst();
  load();
});

function openOptions(hash) {
  const url = api.runtime.getURL('options.html' + (hash || ''));
  api.tabs.create({ url }).then(() => window.close(), () => api.runtime.openOptionsPage());
}
$('settings-btn').addEventListener('click', () => openOptions(''));

// The active tab, and the site Block This Site would block (worked out by
// the background script, from the tab's own address).
api.tabs.query({ active: true, currentWindow: true })
  .then((tabs) => {
    tab = tabs[0] || null;
    return tab ? invoke('site_for_tab', { tabId: tab.id }) : { site: null };
  })
  .then((r) => { site = r.site; })
  .catch(() => { site = null; })
  .then(load)
  .catch((e) => say(errorText(e)));
