// The options page: Snorkle's Settings → Blocked (ui/chrome/settings.js)
// and Focus Blocked with focus mode (ui/chrome/focus.js).
//
// The lists live in the background script (background.js, on top of
// core.js), which keeps matching pages from loading. Adding a pattern is
// immediate. Changing or removing one first asks for a passage, typed out
// in full each time; the background refuses the change unless it receives
// the passage exactly.
//
// Addresses: options.html#focus opens the focus modal, #end-focus the
// passage for ending focus mode early (both from the popup).
'use strict';

const { api, $, el, invoke, errorText, toast, focusOn } = UI;
const B = Blocker;

let blocked = { patterns: [], message: '', default_message: '', passage: '', focus_patterns: [], focus_until_ms: null, max_focus_ms: B.MAX_FOCUS_MS };

function loadBlocked() {
  return invoke('get_blocked').then((b) => { blocked = b; renderBlocked(); return b; }).catch((e) => toast(errorText(e)));
}

function patternRow(p, onEdit) {
  const li = el('li');
  li.append(el('span', 'pattern mono-inline', p));
  const edit = el('button', 'button blocked-edit', 'Edit…');
  edit.setAttribute('aria-label', `Edit or remove ${p}`);
  edit.addEventListener('click', onEdit);
  li.append(edit);
  return li;
}

function renderBlocked() {
  const list = $('blocked-list');
  list.replaceChildren();
  if (!blocked.patterns.length) list.append(el('li', 'empty muted small', 'Nothing is blocked.'));
  for (const p of blocked.patterns) list.append(patternRow(p, () => openUnblock(p)));
  const m = $('blocked-message');
  if (document.activeElement !== m) m.value = blocked.message;
  m.placeholder = blocked.default_message;
  renderFocus();
}

// ---- Blocked -----------------------------------------------------------------

function addBlocked() {
  const input = $('blocked-input');
  const pattern = input.value.trim();
  if (!pattern) return;
  invoke('add_blocked', { pattern })
    .then((b) => { blocked = b; input.value = ''; $('blocked-msg').textContent = ''; renderBlocked(); })
    .catch((e) => { $('blocked-msg').textContent = errorText(e); });
}
$('blocked-add').addEventListener('click', addBlocked);
$('blocked-input').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addBlocked(); } });
$('blocked-input').addEventListener('input', () => { $('blocked-msg').textContent = ''; });
$('blocked-message').addEventListener('change', () => {
  invoke('set_blocked_message', { message: $('blocked-message').value })
    .then((b) => { blocked = b; renderBlocked(); $('blocked-message-state').textContent = 'Saved.'; })
    .catch((e) => { $('blocked-message-state').textContent = errorText(e); });
});
$('blocked-message').addEventListener('input', () => { $('blocked-message-state').textContent = ''; });

// ---- the passage modal ---------------------------------------------------------
//
// What has been typed is kept here, not in the textarea: every change is
// checked against it, and only one character added at the end or the last
// one deleted is accepted, so pasting, dropping, dictation, predictive
// text and moving the caret change nothing.
// `kind`: 'list' (Blocked), 'focus' (Focus Blocked: the passage only while
// focus mode is on) or 'end-focus' (ending focus mode early: the passage,
// then it ends).
let unblock = null; // { pattern, typed, passage, kind }
const UNBLOCK_ALLOWED = new Set(['insertText', 'deleteContentBackward']);

function openUnblock(pattern, kind = 'list') {
  closeFocusModal();
  unblock = { pattern, typed: '', passage: blocked.passage, kind };
  const ending = kind === 'end-focus';
  $('unblock-for-label').textContent = ending ? 'Focus mode ' : 'Pattern ';
  $('unblock-pattern').textContent = pattern;
  $('unblock-go').textContent = ending ? 'End Focus Mode' : 'Edit/Remove URL';
  $('unblock-step-type').hidden = false;
  $('unblock-step-edit').hidden = true;
  $('unblock-msg').textContent = '';
  $('unblock-msg-type').textContent = '';
  const text = $('unblock-text');
  text.replaceChildren();
  for (const ch of unblock.passage) text.append(el('span', '', ch));
  const input = $('unblock-input');
  input.value = '';
  renderUnblock();
  $('unblock-modal').hidden = false;
  // Focus Blocked while focus mode is off: no passage.
  if (kind === 'focus' && !focusOn(blocked)) {
    unblock.typed = unblock.passage = '';
    showUnblockEdit();
    return;
  }
  input.focus();
}

function closeUnblock() {
  unblock = null;
  $('unblock-input').value = '';
  $('unblock-modal').hidden = true;
}

function renderUnblock() {
  const { typed, passage } = unblock;
  const spans = $('unblock-text').children;
  let correct = 0;
  while (correct < typed.length && typed[correct] === passage[correct]) correct++;
  for (let i = 0; i < spans.length; i++) {
    const c = i < correct ? 'ok' : i < typed.length ? 'bad' : i === typed.length ? 'cur' : '';
    if (spans[i].className !== c) spans[i].className = c;
  }
  const done = typed === passage;
  $('unblock-go').disabled = !done;
  $('unblock-count').textContent = done
    ? 'Done.'
    : correct < typed.length ? 'A letter is wrong: delete back to it.' : `${passage.length - typed.length} letters to go`;
}

const unblockInput = $('unblock-input');
unblockInput.addEventListener('beforeinput', (ev) => {
  if (!unblock) { ev.preventDefault(); return; }
  const one = ev.inputType === 'insertText' && ev.data && [...ev.data].length === 1;
  if (!UNBLOCK_ALLOWED.has(ev.inputType) || (ev.inputType === 'insertText' && !one)) ev.preventDefault();
});
unblockInput.addEventListener('input', () => {
  if (!unblock) return;
  const v = unblockInput.value;
  const t = unblock.typed;
  if (v.length === t.length + 1 && v.startsWith(t) && t.length < unblock.passage.length && v[t.length] !== '\n') {
    unblock.typed = v;
  } else if (v.length === t.length - 1 && t.startsWith(v)) {
    unblock.typed = v;
  }
  if (unblockInput.value !== unblock.typed) unblockInput.value = unblock.typed;
  unblockInput.setSelectionRange(unblock.typed.length, unblock.typed.length);
  renderUnblock();
});
for (const type of ['paste', 'drop', 'dragover']) unblockInput.addEventListener(type, (ev) => ev.preventDefault());
unblockInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    if (!$('unblock-go').disabled) $('unblock-go').click();
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    closeUnblock();
  } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) {
    ev.preventDefault();
  }
});
// The caret always stays at the end.
const keepCaret = () => { if (unblock) unblockInput.setSelectionRange(unblock.typed.length, unblock.typed.length); };
unblockInput.addEventListener('select', keepCaret);
unblockInput.addEventListener('click', keepCaret);
$('unblock-text').addEventListener('click', () => unblockInput.focus());
$('unblock-cancel').addEventListener('click', closeUnblock);
$('unblock-cancel2').addEventListener('click', closeUnblock);
$('unblock-go').addEventListener('click', () => {
  if (!unblock || unblock.typed !== unblock.passage) return;
  if (unblock.kind === 'end-focus') {
    invoke('end_focus', { passage: unblock.typed })
      .then((b) => { blocked = b; closeUnblock(); renderBlocked(); toast('Focus mode ended.'); })
      .catch((e) => { $('unblock-msg-type').textContent = errorText(e); });
    return;
  }
  showUnblockEdit();
});
function showUnblockEdit() {
  $('unblock-step-type').hidden = true;
  $('unblock-step-edit').hidden = false;
  const edit = $('unblock-edit');
  edit.value = unblock.pattern;
  edit.focus();
}
function finishUnblock(replacement) {
  if (!unblock) return;
  const args = { pattern: unblock.pattern, replacement, passage: unblock.typed };
  invoke(unblock.kind === 'focus' ? 'edit_focus_blocked' : 'edit_blocked', args)
    .then((b) => { blocked = b; closeUnblock(); renderBlocked(); })
    .catch((e) => { $('unblock-msg').textContent = errorText(e); });
}
$('unblock-save').addEventListener('click', () => {
  const v = $('unblock-edit').value.trim();
  if (!v) { $('unblock-msg').textContent = 'Enter a pattern, or choose Remove.'; return; }
  finishUnblock(v);
});
$('unblock-edit').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') { ev.preventDefault(); $('unblock-save').click(); }
  else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeUnblock(); }
});
$('unblock-remove').addEventListener('click', () => finishUnblock(null));

// ---- Focus Blocked and focus mode -------------------------------------------------

let focusEndTimer = 0;

function renderFocus() {
  const on = focusOn(blocked);
  // Ask again just after it ends (the background ends it; this updates the labels).
  clearTimeout(focusEndTimer);
  if (on) focusEndTimer = setTimeout(loadBlocked, Math.min(blocked.focus_until_ms - Date.now() + 1500, 2 ** 31 - 1));
  $('focus-status-text').textContent = on ? `Focus mode is on until ${B.focusTime(blocked.focus_until_ms)}.` : 'Focus mode is off.';
  $('focus-start').textContent = on ? 'Extend…' : 'Start…';
  $('focus-end').hidden = !on;
  const list = $('focus-list');
  list.replaceChildren();
  if (!blocked.focus_patterns.length) list.append(el('li', 'empty muted small', 'Nothing is focus blocked.'));
  for (const p of blocked.focus_patterns) list.append(patternRow(p, () => loadBlocked().then(() => openUnblock(p, 'focus'))));
  if (focusModalOpen()) chooser.render();
}

function addFocusPattern() {
  const input = $('focus-input');
  const pattern = input.value.trim();
  if (!pattern) return;
  invoke('add_focus_blocked', { pattern })
    .then((b) => { blocked = b; input.value = ''; $('focus-msg').textContent = ''; renderBlocked(); })
    .catch((e) => { $('focus-msg').textContent = errorText(e); });
}
$('focus-add').addEventListener('click', addFocusPattern);
$('focus-input').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addFocusPattern(); } });
$('focus-input').addEventListener('input', () => { $('focus-msg').textContent = ''; });
$('focus-start').addEventListener('click', () => openFocusModal());
$('focus-end').addEventListener('click', () => endFocusEarly());

function endFocusEarly() {
  closeFocusModal();
  loadBlocked().then(() => {
    if (focusOn(blocked)) openUnblock(`on until ${B.focusTime(blocked.focus_until_ms)}`, 'end-focus');
  });
}

const chooser = FocusUI.createFocusChooser({
  getBlocked: () => blocked,
  onStarted: (b) => {
    blocked = b;
    closeFocusModal();
    renderBlocked();
    toast(`Focus mode is on until ${B.focusTime(b.focus_until_ms)}.`);
  },
  onCancel: () => closeFocusModal(),
  onEndEarly: () => endFocusEarly(),
});
$('focus-chooser').append(chooser.box);
$('focus-modal').addEventListener('pointerdown', (ev) => { if (ev.target === $('focus-modal')) closeFocusModal(); });
$('focus-modal').addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeFocusModal(); });

function focusModalOpen() { return !$('focus-modal').hidden; }

function openFocusModal() {
  chooser.reset();
  $('focus-modal').hidden = false;
  chooser.focusFirst();
  loadBlocked();
}

function closeFocusModal() {
  $('focus-modal').hidden = true;
}

// ---- website access ------------------------------------------------------------------

const ORIGINS = { origins: ['http://*/*', 'https://*/*'] };

function checkAccess() {
  if (!api.permissions || !api.permissions.contains) return;
  api.permissions.contains(ORIGINS).then((ok) => { $('access').hidden = ok; }).catch(() => {});
}
$('access-grant').addEventListener('click', () => {
  if (!api.permissions || !api.permissions.request) return;
  api.permissions.request(ORIGINS)
    .then((ok) => {
      $('access-msg').textContent = ok ? '' : 'Not allowed. Use the steps above.';
      checkAccess();
    })
    .catch((e) => { $('access-msg').textContent = errorText(e); });
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkAccess(); loadBlocked(); } });

// ---- start ----------------------------------------------------------------------------

// Another page (the popup, another window) changed the lists.
api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.blocked) loadBlocked();
});

checkAccess();
loadBlocked().then(() => {
  if (location.hash === '#focus') openFocusModal();
  else if (location.hash === '#end-focus') endFocusEarly();
  if (location.hash) history.replaceState(null, '', location.pathname);
});
