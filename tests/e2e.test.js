// End-to-end check of the extension in Chromium (Playwright), the closest
// engine that runs headless on Linux and CI. Safari itself cannot be
// driven here: this checks the extension's own logic and pages, not
// Safari's quirks (see README → Testing).
//
// Chromium's manifest v3 wants a service worker where Safari takes
// background scripts, so the extension is copied to a temporary folder and
// its manifest adjusted (background and toolbar icon only).
//
// Sites are served by a local server; Chromium maps every *.test host to it.
// Run with `npm run e2e`.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

const SRC = path.join(__dirname, '..', 'extension');
const PASSAGE = require('../extension/core.js').UNBLOCK_PASSAGE;

function chromiumCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '404-ext-'));
  fs.cpSync(SRC, dir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'sw.js'), `importScripts(${manifest.background.scripts.map((s) => JSON.stringify(s)).join(', ')});\n`);
  manifest.background = { service_worker: 'sw.js' };
  manifest.action.default_icon = { 16: 'images/toolbar-icon-16.png', 32: 'images/toolbar-icon-32.png' };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

function serve() {
  const server = http.createServer((req, res) => {
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    const page = (title, body = '') => `<!doctype html><title>${title}</title><h1 id="h">${title}</h1>${body}`;
    res.setHeader('content-type', 'text/html');
    if (req.url === '/spa') {
      res.end(page('spa', `<button id="go" onclick="history.pushState({}, '', '/shorts/1')">go</button>`));
    } else if (req.url === '/links') {
      res.end(page('links', `<a id="to-reddit" href="http://www.reddit.test:${server.address().port}/r/x">reddit</a>`));
    } else {
      res.end(page(`${host}${req.url}`));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the extension blocks, focus-blocks and unblocks as Snorkle does', { timeout: 120_000 }, async (t) => {
  const server = await serve();
  const port = server.address().port;
  const site = (host, p = '/') => `http://${host}:${port}${p}`;
  const ext = chromiumCopy();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), '404-profile-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      `--host-resolver-rules=MAP *.test 127.0.0.1`,
      '--no-proxy-server',
    ],
  });
  t.after(async () => {
    await context.close();
    server.close();
    fs.rmSync(ext, { recursive: true, force: true });
    fs.rmSync(profile, { recursive: true, force: true });
  });

  const errors = [];
  context.on('page', (p) => p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`)));
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  worker.on('console', (m) => { if (m.type() === 'error') errors.push(`background: ${m.text()}`); });
  const id = new URL(worker.url()).host;
  const extUrl = (p) => `chrome-extension://${id}/${p}`;
  const isBlockedPage = (u) => String(u).startsWith(extUrl('blocked.html'));

  async function visit(page, url) {
    // A blocked navigation is replaced; goto reports it as aborted.
    await page.goto(url).catch(() => {});
  }
  // Polled: the page may be navigating (or replaced twice) meanwhile.
  async function until(page, what, check, timeout = 6000) {
    const end = Date.now() + timeout;
    let last = '';
    while (Date.now() < end) {
      try {
        last = await check();
        if (last === true) return;
      } catch (e) {
        last = e.message.split('\n')[0];
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out waiting for ${what}; at ${page.url()} (${last})`);
  }
  async function expectBlocked(page, title) {
    await until(page, `the blocked page "${title}"`, async () =>
      isBlockedPage(page.url()) && (await page.textContent('#notice-title', { timeout: 200 })) === title || await page.textContent('#notice-title', { timeout: 200 }).catch(() => 'no notice'));
  }
  async function expectPage(page, title) {
    await until(page, `the page "${title}"`, async () =>
      page.url().startsWith('http:') && (await page.textContent('#h', { timeout: 200 })) === title || 'not yet');
  }

  const options = await context.newPage();
  await options.goto(extUrl('options.html'));
  await options.waitForSelector('#blocked-list li');

  await t.test('adding a pattern blocks matching pages; others load', async () => {
    await options.fill('#blocked-input', 'reddit\\.test');
    await options.click('#blocked-add');
    await options.waitForSelector('#blocked-list .pattern');
    assert.equal(await options.textContent('#blocked-list .pattern'), 'reddit\\.test');

    const page = await context.newPage();
    await visit(page, site('www.reddit.test', '/r/x'));
    await expectBlocked(page, 'You blocked this site.');
    assert.match(await page.textContent('#notice-detail'), /www\.reddit\.test:\d+\/r\/x/);
    // The query is not matched.
    await visit(page, site('search.test', '/?q=reddit.test'));
    await expectPage(page, 'search.test/?q=reddit.test');
    await page.close();
  });

  await t.test('invalid patterns are refused with the reason', async () => {
    for (const [p, reason] of [['(', /Not a valid pattern/], ['(a)\\1', /backreferences are not supported/]]) {
      await options.fill('#blocked-input', p);
      await options.click('#blocked-add');
      await options.waitForFunction(() => document.getElementById('blocked-msg').textContent !== '');
      assert.match(await options.textContent('#blocked-msg'), reason);
    }
    await options.fill('#blocked-input', '');
  });

  await t.test('a link to a blocked page: Go Back returns to the page before', async () => {
    const page = await context.newPage();
    await visit(page, site('home.test', '/links'));
    await expectPage(page, 'links');
    await page.click('#to-reddit');
    await expectBlocked(page, 'You blocked this site.');
    await page.click('#notice-secondary');
    await expectPage(page, 'links');
    await page.close();
  });

  await t.test('the message is the user\'s, and open blocked pages show it at once', async () => {
    const page = await context.newPage();
    await visit(page, site('reddit.test'));
    await expectBlocked(page, 'You blocked this site.');
    await options.fill('#blocked-message', 'Not now.');
    await options.dispatchEvent('#blocked-message', 'change');
    await options.waitForFunction(() => document.getElementById('blocked-message-state').textContent === 'Saved.');
    await expectBlocked(page, 'Not now.');
    await page.close();
  });

  await t.test('a page open on an address that becomes blocked is hidden at once', async () => {
    const page = await context.newPage();
    await visit(page, site('later.test'));
    await expectPage(page, 'later.test/');
    await options.fill('#blocked-input', 'later\\.test');
    await options.click('#blocked-add');
    await expectBlocked(page, 'Not now.');
    await page.close();
  });

  await t.test('single-page apps: an in-page address change is caught', async () => {
    await options.fill('#blocked-input', 'spa\\.test(:\\d+)?/shorts');
    await options.click('#blocked-add');
    await options.waitForFunction(() => document.querySelectorAll('#blocked-list .pattern').length === 3);
    const page = await context.newPage();
    await visit(page, site('spa.test', '/spa'));
    await expectPage(page, 'spa');
    await page.click('#go');
    await expectBlocked(page, 'Not now.');
    assert.match(decodeURIComponent(page.url()), /spa\.test:\d+\/shorts\/1/);
    await page.close();
  });

  await t.test('Focus Blocked blocks only while focus mode is on', async () => {
    await options.fill('#focus-input', 'news\\.test');
    await options.click('#focus-add');
    await options.waitForSelector('#focus-list .pattern');
    const page = await context.newPage();
    await visit(page, site('news.test'));
    await expectPage(page, 'news.test/');

    await options.click('#focus-start');
    await options.waitForSelector('#focus-modal:not([hidden])');
    await options.fill('.focus-chooser input[aria-label="Hours"]', '0');
    await options.fill('.focus-chooser input[aria-label="Minutes"]', '30');
    assert.match(await options.textContent('.focus-ends'), /^Ends at /);
    await options.click('.focus-chooser .button.primary');
    await options.waitForFunction(() => /^Focus mode is on until /.test(document.getElementById('focus-status-text').textContent));

    // The open page is hidden at once, with when focus mode ends.
    await expectBlocked(page, 'Focus mode is on.');
    assert.match(await page.textContent('#notice-body'), /^This site is blocked until \d{1,2}:\d{2} [AP]M( tomorrow)?\.$/);

    // While it is on, a focus pattern cannot be removed without the passage.
    const removed = await options.evaluate(() => UI.invoke('edit_focus_blocked', { pattern: 'news\\.test', replacement: null, passage: '' }).then(() => 'removed', (e) => e.message));
    assert.equal(removed, 'The passage was not typed exactly.');
    // Focus mode can only be extended.
    const shorter = await options.evaluate(() => UI.invoke('start_focus', { untilMs: Date.now() + 5 * 60000 }).then(() => 'started', (e) => e.message));
    assert.match(shorter, /can be extended/);

    t.page = page;
    globalThis.focusPage = page;
  });

  await t.test('ending focus mode early needs the passage typed out; focus pages then return', async () => {
    const page = globalThis.focusPage;
    await options.click('#focus-end');
    await options.waitForSelector('#unblock-modal:not([hidden])');
    assert.equal(await options.textContent('#unblock-go'), 'End Focus Mode');
    assert.ok(await options.isDisabled('#unblock-go'));
    await options.focus('#unblock-input');
    // Pasting (several characters at once) is refused.
    await options.keyboard.insertText(PASSAGE);
    assert.equal(await options.inputValue('#unblock-input'), '');
    // A wrong letter is shown and must be deleted.
    await options.keyboard.type('Tx');
    assert.equal(await options.textContent('#unblock-count'), 'A letter is wrong: delete back to it.');
    await options.keyboard.press('Backspace');
    await options.keyboard.press('Backspace');
    await options.keyboard.type(PASSAGE, { delay: 0 });
    assert.equal(await options.textContent('#unblock-count'), 'Done.');
    await options.click('#unblock-go');
    await options.waitForFunction(() => document.getElementById('focus-status-text').textContent === 'Focus mode is off.');
    await expectPage(page, 'news.test/');
    await page.close();
  });

  await t.test('focus mode ends on time and its pages return', async () => {
    // Started with an end a few seconds away (below the 1-minute minimum,
    // so written to storage directly) to see it end.
    const page = await context.newPage();
    await options.evaluate(async () => {
      const got = await chrome.storage.local.get('blocked');
      await chrome.storage.local.set({ blocked: { ...got.blocked, focus_until_ms: Date.now() + 3000 } });
    });
    await visit(page, site('www.news.test', '/today'));
    await expectBlocked(page, 'Focus mode is on.');
    await expectPage(page, 'www.news.test/today');
    await page.close();
  });

  await t.test('Block This Site blocks the registrable domain and its subdomains', async () => {
    const page = await context.newPage();
    await visit(page, site('a.b.blocksite.test', '/x'));
    await expectPage(page, 'a.b.blocksite.test/x');
    const tabId = await options.evaluate((u) => chrome.tabs.query({}).then((ts) => ts.find((t) => t.url === u).id), page.url());
    const label = await options.evaluate((tabId) => UI.invoke('site_for_tab', { tabId }), tabId);
    assert.deepEqual(label, { site: 'blocksite.test' });
    const pattern = await options.evaluate((tabId) => UI.invoke('block_site', { tabId }), tabId);
    assert.equal(pattern, '(^|\\.)blocksite\\.test(:|/)');
    await expectBlocked(page, 'Not now.');
    await visit(page, site('notblocksite.test'));
    await expectPage(page, 'notblocksite.test/');
    await page.close();
  });

  await t.test('removing a pattern needs the passage; its pages stay blocked until reloaded', async () => {
    const page = await context.newPage();
    await visit(page, site('reddit.test', '/r/y'));
    await expectBlocked(page, 'Not now.');

    const refused = await options.evaluate(() => UI.invoke('edit_blocked', { pattern: 'reddit\\.test', replacement: null, passage: 'nope' }).then(() => 'removed', (e) => e.message));
    assert.equal(refused, 'The passage was not typed exactly.');

    const rows = options.locator('#blocked-list li', { hasText: 'reddit\\.test' });
    await rows.locator('.blocked-edit').click();
    await options.waitForSelector('#unblock-modal:not([hidden])');
    assert.equal(await options.textContent('#unblock-pattern'), 'reddit\\.test');
    assert.ok(await options.isDisabled('#unblock-go'));
    await options.focus('#unblock-input');
    await options.keyboard.type(PASSAGE, { delay: 0 });
    await options.click('#unblock-go');
    await options.waitForSelector('#unblock-step-edit:not([hidden])');
    await options.click('#unblock-remove');
    await options.waitForSelector('#unblock-modal', { state: 'hidden' });
    await options.waitForFunction(() => ![...document.querySelectorAll('#blocked-list .pattern')].some((p) => p.textContent === 'reddit\\.test'));

    // Still behind its notice...
    await page.waitForTimeout(500);
    assert.ok(isBlockedPage(page.url()));
    // ...until reloaded.
    await page.reload().catch(() => {});
    await expectPage(page, 'reddit.test/r/y');
    await page.close();
  });

  await t.test('the popup opens and its focus chooser works', async () => {
    const popup = await context.newPage();
    await popup.goto(extUrl('popup.html'));
    await popup.waitForFunction(() => document.getElementById('site').textContent !== '404');
    // Here the active tab is the popup itself: not a web page.
    assert.ok(await popup.isDisabled('#block-site'));
    await popup.click('#focus-btn');
    await popup.waitForSelector('#focus-panel:not([hidden])');
    assert.match(await popup.textContent('#focus-panel .focus-ends'), /^Ends at /);
    await popup.close();
  });

  await t.test('a blocked page with a non-web address opens nothing', async () => {
    const page = await context.newPage();
    await page.goto(extUrl('blocked.html?u=' + encodeURIComponent('javascript:alert(1)')));
    await page.waitForFunction(() => document.getElementById('notice-title').textContent !== '');
    assert.ok(isBlockedPage(page.url()));
    assert.equal(await page.textContent('#notice-detail'), 'javascript:');
    await page.close();
  });

  await t.test('no script errors', () => {
    assert.deepEqual(errors, []);
  });
});
