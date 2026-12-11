# 404

A Safari web extension (macOS, iPhone, iPad) that blocks the sites you list. It has two tiers:

- **Blocked**: always blocked.
- **Focus Blocked**: blocked only while focus mode is on, for a time you choose (1 minute to 12 hours).

The blocking mechanism is ported from [Snorkle](https://github.com/laffan/snorkle)'s block list (`crates/snorkle-core/src/blocklist/`, Settings → Blocked and focus mode in `ui/chrome/settings.js` and `ui/chrome/focus.js`). The rules, limits, wording and passage are the same. What differs, and why, is listed under [Differences from Snorkle](#differences-from-snorkle).

## How blocking works

**Patterns** are regular expressions, matched case-insensitively anywhere in the address without its scheme, user info, query or fragment: `host[:port]/path`, e.g. `www.reddit.com/r/rust/`.

| Pattern | Blocks |
| --- | --- |
| `reddit\.com` | every Reddit page |
| `(^\|\.)x\.com/` | x.com and its subdomains, not netflix.com |
| `youtube\.com/shorts` | only YouTube Shorts |

A pasted `https://` or `http://` at the start is dropped. Each list holds at most 500 patterns of at most 300 characters. Backreferences and look-around are refused, as Rust's `regex` crate refuses them in Snorkle.

**Blocked**: adding a pattern takes effect at once. Changing or removing one means typing out this passage, letter by letter, every time:

> The only way to get rid of a temptation is to yield to it. Resist it, and your soul grows sick with longing for the things it has forbidden to itself, with desire for what its monstrous laws have made monstrous and unlawful.

The typing box accepts one character at a time at the end. Pasting, dropping, dictation, predictive text and moving the caret change nothing. The background script refuses the change unless it receives the passage exactly.

**Focus Blocked**: adding a pattern is free. Starting focus mode, or extending it, is free: *for* a duration (hours and minutes) or *until* a time of day, at most 12 hours ahead. While focus mode is on:

- it can only be extended, not shortened;
- ending it early, and changing or removing a Focus Blocked pattern, need the passage.

While focus mode is off, the Focus Blocked list can be edited freely.

**Block This Site** (toolbar button) adds the current site's registrable domain and its subdomains, e.g. `(^|\.)reddit\.com(:|/)` from `www.reddit.com`. The registrable domain comes from the bundled [Public Suffix List](https://publicsuffix.org/), so `news.co.uk` and `user.github.io` are handled correctly. A confirmation comes first, since only the passage undoes it. **Focus Block This Site** does the same for Focus Blocked, and asks first only while focus mode is on.

**What a blocked tab shows**: your message (Settings → Message; default "You blocked this site."), or "Focus mode is on." with the time it ends. The blocked address is shown under the message, with a Go Back button (Close Tab for a tab opened straight onto a blocked address).

- When focus mode ends, on time or early, its blocked tabs return to their pages by themselves. The exception is a page the Blocked list also matches: it shows that list's message instead.
- A page blocked by Blocked stays blocked after its pattern is removed, until it is reloaded.
- Pages that are already open are hidden at once when a pattern starts matching them: a pattern is added, or focus mode starts.
- In-page address changes in single-page apps are caught too.
- Only the main frame is blocked. Frames inside pages are not, as in Snorkle.

## Install

The extension is in `extension/`. Safari runs web extensions packaged in an app, so there are two ways to run it.

### Quick test on a Mac (no Xcode, temporary)

1. In Safari, choose Safari → Settings → Advanced, and turn on **Show features for web developers**.
2. In the **Developer** tab, turn on **Allow unsigned extensions**.
3. Click **Add Temporary Extension…** and choose the `extension` folder.
4. In Settings → Extensions, turn on 404 and allow it on every website (see [Website access](#website-access)).

Safari removes temporary extensions after 24 hours or when it quits. The "Allow unsigned extensions" setting also resets when Safari quits.

### As an app (Mac, iPhone, iPad)

On a Mac with Xcode installed:

```bash
scripts/package-safari.sh
```

This runs Apple's `xcrun safari-web-extension-packager` (falling back to `safari-web-extension-converter` on older Xcode). It creates `xcode/404/`, a project with a macOS app and an iOS app, each carrying the extension. The project references the files in `extension/` rather than copying them. Optional settings:

- `BUNDLE_ID=com.you.404` changes the bundle identifier (default `com.laffan.safari404`).
- `APP_NAME` changes the app's name.
- Extra arguments go to the packager: `--macos-only`, `--ios-only`, `--force` to regenerate.

Then:

1. Open the generated `.xcodeproj` and choose your team under Signing & Capabilities for each target.
2. Run the macOS scheme. Open the app once, then enable 404 in Safari → Settings → Extensions.
3. For iPhone or iPad, run the iOS scheme on a device. Enable 404 in Settings → Apps → Safari → Extensions.

You can commit the generated project if you want to keep its signing settings.

### Website access

404 can only block sites Safari lets it see.

- **Mac**: Safari → Settings → Extensions → 404 → Edit Websites…, then set **Other Websites** to **Allow**.
- **iPhone and iPad**: Settings → Apps → Safari → Extensions → 404, then set **All Websites** to **Allow**.
- **Private windows**: also turn on **Allow in Private Browsing** there.

The settings page shows a notice while access is missing.

## Using it

- **Toolbar button** (popup): Block This Site, Focus Block This Site, Start Focus Mode… (it reads "Focus Mode Until 3:45 PM…" while focus mode is on), and Settings….
- **Settings** (the extension's options page): the Blocked list and its message, the Focus Blocked list, focus mode's state, Start…/Extend…, and End Early….

## Differences from Snorkle

Snorkle is a browser, so its block list runs inside the browser itself. Here, Safari runs the extension and limits what it can do. These are the differences that follow from that:

- **Enforcement.** Snorkle never lets a blocked main-frame navigation reach WebKit. Safari offers extensions no blocking network API (no blocking `webRequest`; `declarativeNetRequest` cannot express these patterns or check focus mode's clock). Blocking is layered instead:
  1. `webNavigation.onBeforeNavigate` sends the tab to the blocked page before the page loads.
  2. A content script, running at `document_start` in every top-level page, stops and hides a blocked page and replaces it with the blocked page. It also catches in-page address changes, which Safari does not report (`webNavigation.onHistoryStateUpdated` is not supported).
  3. `tabs.onUpdated` and list changes handle tabs that are already open.

  A blocked page can start loading before it is replaced, but it is hidden at once.
- **It can be switched off.** Turning the extension off in Safari's settings, or not allowing it on a site, stops blocking. Snorkle notes that its own list is "a commitment device, not a security boundary"; here the boundary is lower still.
- **Regular expressions.** These are JavaScript's, not Rust's `regex` crate. The shared syntax behaves the same, and backreferences and look-around are refused in both. JavaScript's engine backtracks, so a pathological pattern such as `(a+)+$` can be slow; Rust's cannot be. Snorkle's compiled-size limits have no JavaScript equivalent. Invalid-pattern errors use JavaScript's wording.
- **Not ported:**
  - Greying out pins and bookmarks during focus mode, because Safari owns those.
  - The ⋯ menu and the Menu → Start Focus Mode… item, which are the toolbar popup here.
- **Small additions:**
  - Close Tab on a blocked page with no history.
  - Go Back skips a duplicate entry of the same block, which a race between the content script and the background script can leave in history.
  - The blocked page follows message edits live.
- **A bug not carried over.** Snorkle's `clean_pattern` slices the pattern by bytes to strip `https://`. On a pattern like `https:/é`, that slice lands inside a multi-byte character and panics. This port has no such slice, and `tests/core.test.js` covers the case.

## Development

```
extension/
  manifest.json        Manifest v3; non-persistent background scripts (as Safari prefers)
  core.js              The block lists: Snorkle's blocklist/mod.rs in JavaScript
  psl.js               Public Suffix List lookup (registrable domain)
  public_suffix_list.dat
  background.js        Owns every change to the lists; enforcement; focus mode's end (alarms)
  content.js           Per-page backstop and in-page address changes
  blocked.html/.js     The blocked page
  options.html/.js     Settings: Blocked, Focus Blocked, the passage, focus mode
  popup.html/.js       Toolbar popup
  focus-ui.js, ui.js   Shared UI: the focus chooser, helpers
  style.css            Snorkle's greyscale look, light and dark
scripts/
  package-safari.sh    Xcode project via Apple's packager (macOS)
  update-psl.mjs       Refreshes public_suffix_list.dat
  render-icons.mjs     Renders the PNG icons from images/icon.svg
tests/
  core.test.js         Snorkle's Rust tests, ported (node --test)
  e2e.test.js          End to end in Chromium via Playwright
```

```bash
npm install          # Playwright, for the end-to-end test and icons
npm test             # unit tests: the ported Rust tests and the suffix list
npm run e2e          # the extension in headless Chromium
npm run psl          # refresh the Public Suffix List
```

### Testing, and what is not tested

- `npm test` covers the core: patterns, both lists, the passage, focus mode's clock and limits, site keys, and message cleaning.
- `npm run e2e` loads the extension into headless Chromium. It uses a copy of the manifest with a service worker, which Chromium requires, in place of background scripts. It checks the extension's behaviour end to end:
  - blocking and pages that are allowed;
  - Go Back;
  - live message changes;
  - pages that become blocked while open;
  - single-page apps;
  - focus mode: starting it, extending it only, ending it early with the passage, and ending on time;
  - Block This Site;
  - removing a pattern with the passage, and reloading;
  - the popup.
- **It has not been run in Safari.** Safari behaviour reported by developers that may matter:
  - webNavigation events not firing for some address-bar navigations ([Apple forums](https://developer.apple.com/forums/thread/700800)); the content script covers this.
  - Safari 18 giving a tab a new ID when it is sent to an extension page ([Apple forums](https://developer.apple.com/forums/thread/763250)); nothing here keeps tab IDs across a redirect.
  - Non-persistent background scripts on iOS being stopped ([Apple forums](https://developer.apple.com/forums/thread/709349)); the content script works without the background script, and the options page and popup wake it.

  Debug in Safari with Develop → Web Extension Background Content, or with the Web Inspector on the options and blocked pages.

The bundled `public_suffix_list.dat` is derived from the Public Suffix List, © its contributors, under the [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/).
