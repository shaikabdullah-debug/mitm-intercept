# MITM

A Chrome extension (Manifest V3) that does one thing: **pause HTTP(S) requests and responses in a tab, let you edit them, then forward or drop them**, like Burp Suite's Proxy › Intercept.

It uses `chrome.debugger` and the Chrome DevTools Protocol **Fetch** domain, not `declarativeNetRequest` or blocking `webRequest`. That means it sees `fetch`/XHR traffic and can rewrite request bodies, response bodies, status codes and headers.

> Only use it on sites and systems you own or are authorised to test.

## Install from a release (no build needed)

Requires Chrome 120 or later. Chromium-based browsers that support Manifest V3 extensions (Edge, Brave) work the same way.

1. **Download** `mitm-<version>.zip` from the [latest release](https://github.com/shaikabdullah-debug/mitm-intercept/releases/latest), under *Assets*.
2. **Unzip it** into a folder you'll keep, for example `~/Extensions/mitm-0.5.0`. Chrome loads the extension from this folder every time it starts, so don't delete or move it afterwards.
   - macOS: double-click the zip.
   - Windows: right-click › *Extract All…*
   - Linux: `unzip mitm-0.5.0.zip -d mitm-0.5.0`
3. **Open** `chrome://extensions` (type it in the address bar).
4. **Turn on Developer mode** with the switch in the top-right corner.
5. **Click Load unpacked** and select the unzipped folder: the one that directly contains `manifest.json`, `background.js` and the `icons/` folder.
6. **Pin MITM** with the puzzle-piece menu in the toolbar so its icon is always visible.
7. **Use it:**
   - **DevTools panel:** open DevTools on the site you're testing (F12, or ⌥⌘I on macOS) and choose the **MITM** tab.
   - **Side panel:** click the MITM toolbar icon.

   Either way, MITM attaches to that tab and starts recording.

Chrome shows "MITM started debugging this browser" while MITM is attached. That's expected, because MITM uses the debugger to intercept traffic. Closing the banner with **Cancel** detaches MITM.

**Check the download (optional).** Each release lists the zip's SHA-256 checksum. Compare it with yours:

```bash
shasum -a 256 mitm-0.5.0.zip
```

On Windows, use `certutil -hashfile mitm-0.5.0.zip SHA256` instead.

**Update to a new release.** Download and unzip the new zip, then do one of these:
- Replace the contents of your folder with the new files and click the **reload** icon on MITM's card in `chrome://extensions`.
- Click **Remove** on the old card and *Load unpacked* the new folder.

Removing the extension also deletes its saved per-tab settings.

**Troubleshooting**

| You see | Fix |
| --- | --- |
| *Manifest file is missing or unreadable* | You picked the wrong folder level. Select the folder that directly contains `manifest.json`, not its parent. |
| *Load unpacked* button isn't there | Turn on **Developer mode** (top-right of `chrome://extensions`). |
| Chrome warns about developer-mode extensions at startup | Normal for unpacked extensions. Click **Keep** (or close the warning). |
| No **MITM** tab in DevTools | Close and reopen DevTools after installing. Check the `»` overflow menu if the tab bar is full. |
| Nothing is recorded | Make sure the status shows **Attached to …**. MITM can't attach to `chrome://` pages or the Chrome Web Store. |
| The extension disappeared | The unzipped folder was moved or deleted. Unzip it again and *Load unpacked*. |

## Build from source

```bash
git clone https://github.com/shaikabdullah-debug/mitm-intercept.git
cd mitm-intercept
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `dist/` folder.
3. After changing code, run `npm run build` again (or keep `npm run dev` running) and click the reload icon on the extension card.

To make a release zip yourself, build first, then zip the *contents* of `dist/` (not the folder itself), so that `manifest.json` sits at the root of the zip.

| Script | What it does |
| --- | --- |
| `npm run build` | Type-checks, then builds into `dist/` |
| `npm run dev` | Rebuilds `dist/` on every change (unminified, inline source maps) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run test-server` | Starts the local test target on http://localhost:3000 |
| `npm run test:e2e` | Loads `dist/` into Playwright's Chromium and runs 117 end-to-end checks against the test server (starts it if needed). First run: `npx playwright-core install chromium` |

## Use

**First run: data notice.** The first time you open MITM, it explains what it reads: the attached tab's URLs, headers (including cookies and authorization tokens) and bodies, all kept on your device. It does nothing until you click **Agree and start**. **Not now** leaves MITM detached; clicking **Attach** shows the notice again. The worker enforces this too: it refuses to attach the debugger without your stored agreement. See the [privacy policy](PRIVACY.md).

**DevTools panel (main UI):** open DevTools on the page and go to the **MITM** tab. MITM attaches to that tab automatically.
**Side panel (fallback):** click the toolbar icon. A MITM side panel opens **for this tab only** and attaches to it. Other tabs don't show it; switch back and it's still there. Click the icon on another tab to give that tab its own panel. The toolbar badge (*on* or the held count) also shows only on the attached tab.

**Every tab is independent.** Each tab gets its own MITM session, and nothing is shared between tabs:
- **Its own traffic.** Each view (DevTools panel or side panel) belongs to one tab. Its Intercepted queue and Network log show only that tab's requests.
- **Its own settings.** Scope rules, the Intercept switch and the Requests/Responses toggles apply to that tab only. Turning Intercept on in tab A holds nothing in tab B.
- **Its own look.** Theme and divider positions are remembered per tab.
- **Several tabs at once.** Tabs can be attached, intercepting and recording at the same time. Detaching one leaves the others alone.
- **Fresh start for new tabs.** A tab you haven't used MITM on starts with Intercept off, Requests on, Responses off, no include rules, the default static-asset exclude rule, and the system theme.
- **Forgotten when the tab closes.** A tab's settings and look are deleted when you close it. They survive page reloads and extension reloads, but not a browser restart, because Chrome gives tabs new ids then.
- **Enforced by the worker.** It sends each tab's data only to that tab's views, and a view can only attach its own tab.

As soon as MITM is attached, the **Network** tab records every request, whether **Intercept** is on or off. The Intercept switch only decides whether in-scope traffic is *held*; it never starts, stops or clears recording. "● Recording" in the Network tab shows when the log is live.

**Automatic attach rules.**
- It happens once per panel opening.
- It quietly skips pages Chrome can't debug, such as `chrome://` pages.
- When you close every MITM panel, an automatic session detaches after 3 seconds, so Chrome's debugging banner goes away.
- If you clicked **Attach** yourself, closing the panel only releases held items and the session stays attached.
- After you click **Detach**, MITM stays detached until you open it again.

Chrome shows a "MITM started debugging this browser" banner while attached. That banner is expected.

**Toolbar.**
- **Intercept switch.** Green when on. While it's on, in-scope traffic pauses and a green line runs along the top of the panel. Turning it off releases anything already held.
- **Requests / Responses.** Choose which stage to hold. Holding both means each request pauses twice: once before it is sent, and again when the response arrives.
- **Pending count** shows how many items are held. **Forward** and **Drop** act on the selected item. **Forward all** and **Drop all** act on the whole queue.
- **Attach status**, **Scope** (with the number of rules, for this tab) and the **theme button**, which cycles through system, light and dark. The theme is remembered for this tab.

**Scope.**
- Type a pattern and press **Enter** or **Add**. Patterns are plain text matched anywhere in the URL. Tick **Regex**, or write `/pattern/flags`, to use a regular expression.
- An invalid regex shows an inline error and isn't added. Empty and duplicate entries are ignored. Each rule appears as a chip with an × to remove it.
- An empty include list means every URL. By default, images, fonts, CSS, source maps and media are excluded.
- **From the queue:** right-click a row, or use its **⋯** button, to get four options:
  - *Only intercept this host*
  - *Only intercept this path*
  - *Never intercept this host*
  - *Never intercept this path*

  A host rule is a plain substring (`localhost:3000`). A path rule is an anchored regex for that exact path with any query string (`/^https?:\/\/localhost:3000\/api\/profile(\?|#|$)/`). Held items that fall out of scope are sent on immediately. Adding a rule that already exists just says so.
- Rules are saved in `chrome.storage.local` and apply to the next paused request straight away, with no re-attach.

**Left pane: Intercepted and Network tabs.**
- **Network** (shown by default) lists every request the attached tab makes, held or not, with Intercept on or off, like DevTools' Network panel. It keeps the newest 500. Turning Intercept on or off never clears it; only **Clear** or a new attach does.
  - Each row shows a scope dot (filled green = MITM would intercept this URL; hollow = out of scope), the method, host and path, a *held* tag if MITM paused it, and the status code, type and size.
  - Filter by URL text, or tick **In scope** to show only URLs MITM would intercept. **Clear** empties the list.
  - Right-click a row, or use **⋯** or **Add to scope…** in the action bar, to add its host or path to scope. The dots update straight away.
  - Selecting a row shows the **request on top** (Headers with General and request headers; Payload when there is a body) and the **response below** (Body, opening as a JSON tree, and Headers), all read-only.
- **Intercepted** is the queue of held items. When something is held, MITM switches to this tab automatically, because the page is waiting on it. Clicking the pending count also switches to it.

**Intercepted queue.**
- Each item shows a colour-coded method badge, the host (muted), the path (bold), a Request/Response tag, and the status code for responses.
- An item held for more than 30 seconds shows a warning, because the page may give up waiting.
- **Resizable dividers**, all remembered:
  - **List | editor:** drag sideways, or focus it and press ←/→. In the narrow side panel, where they stack, drag it up and down (or use ↑/↓).
  - **Request / response:** wherever both are shown (Network entries and held responses), drag the bar between the top Request pane and the bottom Response pane, or focus it and press ↑/↓. Double-click it to reset.

**Editor (right).** The header shows a stage badge (Request in blue, Response in teal), the method and the URL.

- At the request stage the tabs are **Raw, Params, Headers, Body**:
  - **Raw**: the whole HTTP message as text, tinted. Edit the request line, `Host`, headers and body directly.
  - **Params**: the URL and an editable query-parameter table. Each row has an on/off checkbox, a key, a value and a delete button; **Add param** adds a row. Editing the table rewrites the URL (URL-encoded), and editing the URL rewrites the table.
    - For `x-www-form-urlencoded` bodies, a **Body params** table stays in sync with the body.
    - For JSON bodies, a read-only flattened preview (`a.b[0].c`) is shown; edit JSON in the Body tab.
  - **Headers**: method and URL, plus an editable header table.
  - **Body**: a line-numbered editor with JSON tinting and *Pretty JSON* / *Minify JSON*. Binary bodies are shown and edited as base64. JSON bodies also have a **Tree** view (see below).
- At the response stage the tabs are **Raw, Headers, Response**. **Response** is the response-body editor. The request it answers is shown read-only in a **Request** pane above it (Raw or Headers).
- **JSON tree.** JSON bodies get a **Tree | Text** toggle.
  - In Tree view, every object and array node has an expander (▸) with a summary such as `{4 keys}` or `Array(12)`. The first two levels start open. **Expand all** and **Collapse all** do what they say, and hovering a node shows its path (`$.query.via`).
  - In intercepted items, click any value to edit it in place. Type a JSON value (`"admin"`, `42`, `true`, `null`, `{"a":1}`); text that isn't valid JSON is saved as a string. Enter saves and Esc cancels. The body is re-serialised in its original style (pretty or minified).
  - Intercepted responses open in Tree view and request bodies open in Text view. Network responses always open as a read-only tree.
- The sticky action bar at the bottom has **Forward** and **Drop**.

**Behaviour.**
- Drop fails the request with `BlockedByClient`, so the page sees a network error.
- If an edit can't be sent (an invalid method, header name or status code, for example), the item stays in the queue and MITM says why.
- **Closing MITM releases held traffic.** If every MITM panel is closed for 3 seconds, anything still held is forwarded unchanged, so the page doesn't hang with nobody to forward it.

Keyboard:
- **F** forwards and **D** drops. Both are shown on the buttons.
- **↑/↓** move through the queue, and **←/→** switch editor tabs when the tab bar has focus.
- **⌘/Ctrl+Enter** forwards even while you are typing.
- **Tab** inside a code editor inserts two spaces. Press **Esc** first to move focus out instead.

## Try it with the test server

```bash
npm run test-server
```

Open http://localhost:3000, attach MITM to that tab and turn Intercept on. The page has:

- **fetch POST (JSON)**: the server echoes exactly what it received, so you can see edited bodies and headers.
- **XHR GET**: edit the response (for example `"role":"viewer"` to `"admin"`) and the page shows your version.
- **Form submit**: edit fields in the **Params** tab under *Body params*.
- **XHR GET** also has a query string (`?via=xhr`), which you can edit in **Params**; the server echoes the query it received.
- **Edge cases**: 302 redirect, 204 No Content, gzip-encoded JSON, a binary body and an image that is out of scope by default.

## Manual test checklist

1. Attach to the test page tab. The status shows "Debugger attached".
2. Gate on, Requests on. Click **Send fetch POST**. Change the JSON in **Body**, add or change a header, **Forward**. The page shows the edited body and header.
3. Click **Send fetch POST** again and **Drop** it. The page shows "Network error".
4. Turn on **Responses**. Click **Send XHR**, press **F** for the request, edit `viewer` to `admin` in the response body, **Forward**. The page shows `admin`.
5. In the Headers tab of a response, change the status to `418`. The page shows 418.
6. **GET gzip JSON**: the response body is readable text. Edit it and forward. The page parses it without errors.
7. **GET 302 redirect**: the 302 response says it has no body. Forward it, then the follow-up request and response. The page shows 200.
8. **DELETE 204**: forward both stages. The page shows status 204.
9. **GET binary**: the body is shown as base64. Forward. The page reports `423 bytes, starts 137,80,78,71`.
10. **Load image**: nothing is held. The image loads.
11. Turn Responses off. Submit the form, open **Params**, change a value under *Body params*, forward. The result page shows your value.
12. Hold two requests, then **Forward all**. Hold two more, then **Drop all**.
13. Hold a request, then turn Intercept off. The request completes.
14. Click **Cancel** on Chrome's debugging banner. MITM shows that debugging was cancelled and the queue empties.
15. Close the tab. MITM shows "The tab was closed".

## Visual checklist (manual)

Do these in branded Chrome, in the DevTools **MITM** panel, in both the light and dark theme (use the theme button). Automation can't open DevTools panels.

1. The toolbar fits on one line at a normal DevTools width. The Intercept switch is grey when off. When on, it turns green, the knob slides, and a thin green line appears along the top.
2. The pending pill is grey at 0 and turns green when anything is held. Forward and Drop show their **F**/**D** hints.
3. Queue rows show method badges in distinct colours (GET green, POST amber, PUT blue, PATCH violet, DELETE red), a muted host, a bold path, a Request/Response tag, and a coloured status code for responses. The selected row is clearly highlighted, and rows highlight on hover.
4. Dragging the list/editor divider resizes the queue smoothly (up/down in the side panel). The request/response divider drags smoothly, and double-clicking resets it. The width is kept after closing and reopening DevTools. With the divider focused, ←/→ also resize it.
5. Editor header: the stage badge is blue for Request and teal for Response. The active tab has an underline. At the response stage the tabs read Raw, Headers, Response.
6. Body and Raw editors: line numbers line up with the text while you scroll, including horizontally. JSON keys, strings, numbers and literals are tinted. The caret and selection stay visible. Typing doesn't lag on a ~100 KB body.
7. Params: toggling a row's checkbox strikes it through and removes it from the URL. The URL field turns red if you type something that isn't a URL.
8. Queue row menu: the **⋯** button appears on hover or selection. Right-click opens the menu at the cursor, and it stays inside the panel near the edges. ↑/↓ move between options, Esc closes it, and the green and red dots match include and exclude.
9. Scope: chips wrap neatly, long regexes truncate (hover to see the whole pattern), and the × turns red on hover. Invalid-regex errors appear under the input in red.
10. Keyboard focus is visible on every control (Tab through the toolbar, tabs, tables and chips).
11. Empty states read "No intercepted requests. Turn on Intercept and use the page." (attached, Intercept off) and "Waiting for traffic." (Intercept on).
12. Side panel (toolbar icon): it opens only on the tab you clicked, and switching to another tab hides it (no MITM panel or badge there). Switching back shows it again. The toolbar wraps without sideways scrolling, and the queue stacks above the editor.
13. JSON tree: the expanders rotate when you open and close a node, and the indent guides line up. Long strings truncate instead of wrapping. Clicking a value turns it into an input, and Enter or Esc returns it to text. Check it in both themes.
14. Network tab: rows keep streaming in while you use the page without the list jumping. It stays at the bottom only if you were already there. The scope dots flip as soon as you add a rule from the menu. The *held* tag and failed rows (red) are readable in both themes.
15. Per tab: set a theme, a scope rule and Intercept in tab A, then open MITM on tab B. B has its own defaults; A keeps its choices. The theme choice survives closing and reopening DevTools. "System" follows the DevTools theme in the panel and the OS theme in the side panel.

## How it works

- `src/background/index.ts` (service worker) attaches with protocol `1.3` and calls `Fetch.enable` with `{urlPattern:"*", requestStage:"Request"}` and/or `{…"Response"}`, depending on your toggles. With Intercept off it calls `Fetch.disable`, so nothing pauses at all.
- Each `Fetch.requestPaused` is a **response** pause when it has `responseStatusCode` or `responseErrorReason`, otherwise a **request** pause.
- Request forward → `Fetch.continueRequest`, sending only what changed. The body goes as base64 `postData`, and `Content-Length` is removed so Chrome derives it from the new body. The request body is read from `postDataEntries` (exact bytes) rather than the lossy `postData` string.
- Response forward → `Fetch.getResponseBody` returns the **decoded** body, so when you change the body MITM uses `Fetch.fulfillRequest`, drops `Content-Encoding`/`Transfer-Encoding` and sets a fresh `Content-Length`. Unchanged bodies, redirects, 1xx/204/205/304 and `HEAD` go through `Fetch.continueResponse` (with your status and header edits, if any) instead of being fulfilled with an empty body.
- Network failures that arrive at the response stage are passed on with `Fetch.failRequest` using the same error.
- Settings live in `chrome.storage.local`. The attached tab and the paused queue live in `chrome.storage.session`. If the service worker restarts while Chrome keeps the debugger session, the queue is restored and the paused items can still be forwarded. If the session was lost, MITM re-attaches.
- The UI (`src/ui/app.ts`) is shared by the DevTools panel and the side panel. It talks to the worker over a `chrome.runtime` port and reconnects automatically if the worker restarts.

## Chrome Web Store

The listing copy, privacy-form answers, permission justifications, reviewer instructions and images (screenshots, promo tiles, store icon) are in [`docs/store/`](docs/store/listing.md).

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `debugger` | Attach to the tab you choose and use the DevTools Protocol `Fetch` domain to pause, edit, forward and drop traffic. This is the core of the extension. |
| `storage` | Remember your settings (`storage.local`) and keep the paused queue and attached tab across service-worker restarts (`storage.session`, cleared when the browser closes). |
| `tabs` | Show the attached tab's title and URL, list tabs in the side-panel picker, and notice when the attached tab closes. |
| `sidePanel` | The side-panel fallback UI, opened from the toolbar button for that tab only (a per-tab panel; there is no window-wide one). |

**No host permissions.** The spec asked for `<all_urls>`, but `chrome.debugger` doesn't need it. Attaching, pausing, reading and fulfilling bodies were all tested without it, so it was removed. Chrome still shows a strong install warning for `debugger` ("Read and change all your data on all websites"), because that is what the debugger can do. MITM only attaches to a tab when you click **Attach**.

MITM has no backend and makes no network requests of its own ([privacy policy](PRIVACY.md)). Intercepted traffic, including cookies and auth headers, stays in your browser. Paused items are kept in `storage.session` (in memory, cleared when the browser closes) only while they are paused. The Network tab's log lives only in the service worker's memory. It is cleared when you attach to a tab, click **Clear** or restart the browser, and is never written to storage.

## Known limitations

- **The Network tab's limits.**
  - It shows what Chrome's `Network` domain reports for the attached tab.
  - Response bodies are fetched only when you open them, and Chrome may have already discarded large or old ones. Reload the page to capture them again.
  - The log is lost if the service worker restarts or you re-attach.
  - Requests made by service workers or by cross-site iframes aren't listed.

- **The "started debugging this browser" banner cannot be hidden.** Clicking **Cancel** on it detaches MITM.
- **One debugger client per tab, effectively.** Chrome allows DevTools and an extension debugger together, but they share the Fetch domain. DevTools features that also intercept (Network request blocking, *Local Overrides*, throttling with overrides) conflict with MITM on the same tab. Turn them off while intercepting.
- **WebSocket frames are out of scope.** The WebSocket handshake is an HTTP request and can be held, but frames are not.
- Each attached tab shows Chrome's debugging banner. Several tabs can be attached at once, each using its own debugger session.
- Requests made by service workers, and by out-of-process iframes (cross-site iframes with site isolation), are not intercepted, because MITM only attaches to the tab's main target.
- Bodies over 2 MB are not shown for editing. The original body is sent unchanged, and status and header edits still apply. Very large request bodies may also be left out of the paused event by Chrome; the same rule applies.
- Scope regular expressions run on every paused URL. A catastrophic-backtracking regex will slow interception down.
- Pages, `fetch` callers and servers can have their own timeouts. Holding an item for a long time can make them give up; the queue highlights items held for more than 30 seconds.
- `chrome://`, the Chrome Web Store and other extensions' pages cannot be debugged.
- HTTP/2 pseudo-headers and the exact on-the-wire header order are not shown; you edit what Chrome exposes through the protocol.

## Assumptions

Where the spec left a choice open, MITM takes the simplest option:

- **Per tab, only where you opened it.**
  - The DevTools panel works on the tab it inspects.
  - The side panel is a per-tab panel: Chrome shows it only on the tab you clicked the icon on, and it never moves to another tab.
  - Both attach their own tab automatically when opened. Other tabs are unaffected.
  - Recording needs an attached debugger, so the Network tab is empty until MITM is attached.
  - For testing, `sidepanel.html?tab=<id>&noauto=1` opens a page bound to one tab without the automatic attach.
- **Where state is stored.**
  - Per-tab settings: `storage.local` under `tabSettings[<tabId>]`.
  - Per-tab look: `storage.local` under `ui:<tabId>`.
  - Attached sessions and their held queues: `storage.session` under `sessions`.
  - Entries for tabs that no longer exist are pruned when the worker starts.
- **Default scope.** The default exclude list is one regex for images, fonts, CSS, source maps and media. There is no default include list.
- **Timeouts.** The "long-paused" warning appears after 30 seconds and is visual only. MITM never auto-forwards on a timer; the one exception is when every panel is closed (see above).
- **Response-stage network errors.** These are passed on with `Fetch.failRequest` and never shown in the queue.
- **Forwarding unchanged items.** An unchanged forward uses `continueRequest`/`continueResponse` with no overrides, so the original bytes and encoding go through untouched. Only an edited response body triggers `fulfillRequest`.
- **Restart behaviour.** After a service-worker restart, MITM re-attaches only if the tab still shows the same site.
- **Name.** The extension is named **MITM** (the spec said "Intercepto").
- **Host permissions.** `<all_urls>` was dropped (see Permissions).
- **Side-panel permission.** `sidePanel` was added because the side-panel fallback requires it.
