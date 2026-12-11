// Focus mode's chooser: for how long (hours and minutes), or until when (a
// time of day), at most 12 hours ahead. Snorkle's focus modal
// (ui/chrome/focus.js); here one builder serves the options page (in a
// modal) and the popup (inline). The background script keeps the end and
// refuses what is not allowed (start_focus); this only proposes it.
(function (root) {
  'use strict';
  const { el, invoke, errorText, pref, setPref, focusOn } = root.UI;
  const B = root.Blocker;

  /**
   * opts:
   * - getBlocked(): the current BlockedState;
   * - onStarted(state): focus mode started or extended;
   * - onCancel(): Cancel pressed;
   * - onEndEarly(): End Early… pressed (focus mode on).
   */
  function createFocusChooser(opts) {
    const box = el('div', 'focus-chooser');
    const state = el('p', 'muted small');
    const seg = el('div', 'seg focus-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'How to set the end');
    const forBtn = el('button', '', 'For');
    const untilBtn = el('button', '', 'Until');
    seg.append(forBtn, untilBtn);

    const num = (label, min, max) => {
      const i = el('input', 'focus-num');
      Object.assign(i, { type: 'text', inputMode: 'numeric', autocomplete: 'off', maxLength: 2 });
      i.dataset.min = String(min);
      i.dataset.max = String(max);
      i.setAttribute('aria-label', label);
      return i;
    };
    const hours = num('Hours', 0, 12);
    const minutes = num('Minutes', 0, 59);
    minutes.placeholder = '0';
    const forRow = el('div', 'focus-row');
    forRow.append(hours, el('span', '', 'hours'), minutes, el('span', '', 'minutes'));

    const clockH = num('Hour', 1, 12);
    const clockM = num('Minute', 0, 59);
    const ampm = el('div', 'seg');
    ampm.setAttribute('role', 'group');
    ampm.setAttribute('aria-label', 'AM or PM');
    const am = el('button', '', 'AM');
    const pm = el('button', '', 'PM');
    ampm.append(am, pm);
    const untilRow = el('div', 'focus-row');
    untilRow.append(clockH, el('span', 'focus-colon', ':'), clockM, ampm);

    const ends = el('p', 'focus-ends');
    ends.setAttribute('aria-live', 'polite');
    const warn = el('p', 'muted small');
    const msg = el('p', 'muted small blocked-msg');
    msg.setAttribute('role', 'status');
    const actions = el('div', 'actions');
    const endBtn = el('button', 'button', 'End Early…');
    const cancel = el('button', 'button', 'Cancel');
    const go = el('button', 'button primary', 'Start');
    actions.append(endBtn, el('span', 'spacer'), cancel, go);
    box.append(state, seg, forRow, untilRow, ends, warn, msg, actions);

    const m = { mode: 'for', pm: false };
    const setMode = (mode) => {
      m.mode = mode;
      render();
      (mode === 'for' ? hours : clockH).focus();
    };
    forBtn.addEventListener('click', () => setMode('for'));
    untilBtn.addEventListener('click', () => setMode('until'));
    am.addEventListener('click', () => { m.pm = false; render(); });
    pm.addEventListener('click', () => { m.pm = true; render(); });
    for (const i of [hours, minutes, clockH, clockM]) {
      i.addEventListener('input', () => {
        const digits = i.value.replace(/\D/g, '').slice(0, 2);
        if (digits !== i.value) i.value = digits;
        msg.textContent = '';
        render();
      });
      i.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          start();
        }
      });
    }
    cancel.addEventListener('click', () => opts.onCancel && opts.onCancel());
    go.addEventListener('click', () => start());
    endBtn.addEventListener('click', () => opts.onEndEarly && opts.onEndEarly());

    const clampField = (i) => {
      if (i.value === '') return 0;
      const n = parseInt(i.value, 10);
      return Number.isFinite(n) ? n : NaN;
    };

    // The end chosen (ms since the epoch), or a reason it cannot be used.
    function choice() {
      const blocked = opts.getBlocked();
      const now = Date.now();
      const max = (blocked && blocked.max_focus_ms) || B.MAX_FOCUS_MS;
      if (m.mode === 'for') {
        const h = clampField(hours);
        const mi = clampField(minutes);
        if (!(h >= 0 && h <= 12 && mi >= 0 && mi <= 59)) return { error: 'Hours from 0 to 12, minutes from 0 to 59.' };
        const ms = (h * 60 + mi) * 60000;
        if (ms < 60000) return { error: 'Choose at least a minute.' };
        if (ms > max) return { error: 'Focus mode lasts at most 12 hours.' };
        return { until: now + ms, last: `${h}:${mi}` };
      }
      const h = parseInt(clockH.value, 10);
      const mi = clockM.value === '' ? 0 : parseInt(clockM.value, 10);
      if (!(h >= 1 && h <= 12 && mi >= 0 && mi <= 59)) return { error: 'Enter a time such as 3:30.' };
      const d = new Date(now);
      d.setHours((h % 12) + (m.pm ? 12 : 0), mi, 0, 0);
      // The next time the clock shows it: today, or tomorrow.
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      const until = d.getTime();
      if (until - now < 60000) return { error: 'Choose a time at least a minute away.' };
      if (until - now > max) return { error: 'That is more than 12 hours away.' };
      return { until };
    }

    function render() {
      const blocked = opts.getBlocked();
      const on = focusOn(blocked);
      state.textContent = on
        ? `On until ${B.focusTime(blocked.focus_until_ms)}. It can be extended; ending it early means typing out the passage.`
        : 'Sites in Focus Blocked do not open until it ends: at most 12 hours from now.';
      forBtn.setAttribute('aria-pressed', String(m.mode === 'for'));
      untilBtn.setAttribute('aria-pressed', String(m.mode === 'until'));
      forRow.hidden = m.mode !== 'for';
      untilRow.hidden = m.mode !== 'until';
      am.setAttribute('aria-pressed', String(!m.pm));
      pm.setAttribute('aria-pressed', String(m.pm));
      const c = choice();
      const shorter = on && c.until && c.until < blocked.focus_until_ms;
      ends.textContent = c.error ? c.error
        : shorter ? `That ends before ${B.focusTime(blocked.focus_until_ms)}: focus mode can only be extended.`
        : `Ends at ${B.focusTime(c.until)}.`;
      ends.classList.toggle('bad', !!(c.error || shorter));
      warn.textContent = blocked && blocked.focus_patterns.length ? ''
        : 'Focus Blocked is empty: add sites with Focus Block This Site (the toolbar button), or in Settings.';
      go.textContent = on ? 'Extend' : 'Start';
      go.disabled = !!(c.error || shorter);
      endBtn.hidden = !on;
    }

    // Fresh values each time it is shown: the last duration chosen (or an
    // hour), and the next full hour after an hour from now.
    function reset() {
      msg.textContent = '';
      const last = pref('focusLast') || '';
      const [h, mi] = /^\d+:\d+$/.test(last) ? last.split(':') : ['1', '0'];
      hours.value = h;
      minutes.value = mi === '0' ? '' : mi;
      const at = new Date(Date.now() + 3600000);
      const h24 = at.getMinutes() ? (at.getHours() + 1) % 24 : at.getHours();
      clockH.value = String(h24 % 12 || 12);
      clockM.value = '00';
      m.pm = h24 >= 12;
      render();
    }

    function focusFirst() {
      (m.mode === 'for' ? hours : clockH).focus();
    }

    function start() {
      const c = choice();
      if (c.error) {
        msg.textContent = c.error;
        return;
      }
      invoke('start_focus', { untilMs: c.until })
        .then((b) => {
          if (c.last) setPref('focusLast', c.last);
          opts.onStarted(b);
        })
        .catch((e) => { msg.textContent = errorText(e); });
    }

    return { box, render, reset, focusFirst };
  }

  root.FocusUI = { createFocusChooser };
})(globalThis);
