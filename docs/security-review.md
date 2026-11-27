# MITM security and privacy review

Date: 2026-11-27. Reviewer: independent security subagent. This was a read-only review: I changed no source files.
Scope: `public/manifest.json`, `src/background/index.ts`, `src/shared/{cdp,codec,messages}.ts`, `src/ui/app.ts`, `src/devtools/devtools.ts`, `vite.config.ts`, `package.json`, `dist/`, plus a brief look at `test-server/`.
Build identity: there is no git revision. The `dist/` files are timestamped 2026-11-27 16:19. SHA-256 prefixes: manifest.json 640ea1e72d5b, background.js a1e4b44f08df, app-C_QUCTgb.js 8a2d76e004eb, messages-CoaEP5l3.js b9892d4c41ff, devtools-bIOS4GMj.js 9744f0f44046. `dist/manifest.json` is byte-identical to `public/manifest.json`.
Checks I ran: a grep of `dist/` for risky sinks and patterns, `npm audit`, and Node tests of `codec.ts` (built with esbuild into a scratch directory). I did not run the extension in a browser, so every runtime claim below comes from reading the code.

## Trust boundaries
- Pages cannot reach the worker. There are no content scripts, no `externally_connectable` entry, no `web_accessible_resources`, and `onConnectExternal` is never registered. `runtime.onConnect` only receives connections from the extension's own pages (the DevTools panel and the side panel).
- Data from the page (URLs, headers, bodies, tab title) reaches the UI. It is rendered only through `textContent`, `.value` and `title`. The one `innerHTML` in `app.ts:22` is a static template with no interpolation. I found no XSS path.
- No page data can influence which CDP command is sent. Method names are constants, and `requestId` always comes from `Fetch.requestPaused` events. Only the user's edits change the command parameters.
- The built extension uses the default MV3 CSP. It contains no `eval`, `new Function`, remote URLs, source maps or dev-server references, and it makes no network calls of its own and sends no telemetry.

## Findings

### M1 (Medium): a failed Forward or Drop leaves the request paused with no way to release it
- Location: `src/background/index.ts:334-360` (`take()` deletes the item before the CDP call succeeds). Related: `src/shared/codec.ts:96-125` (the `[base64] ` marker).
- Cause: if `forwardRequest`, `forwardResponse` or `failRequest` throws, the item is already gone from the queue but Chrome still holds the request paused. Forward all, Drop all and the UI cannot reach it. The page hangs on that request until the user detaches or closes the tab.
- A web page can trigger this. A text body that starts with `[base64] ` is re-read as base64 when it passes through the Raw view, and Raw is the default view used by Forward. Test result: `parseRawRequest` turned the text body `"[base64] hello world!"` into `bodyEncoding:'base64'`, and `bodyByteLength` then threw `Invalid character`, so `forwardResponse` throws (lines 324-325). At the request stage the same input sends the invalid base64 `postData` value `helloworld!`.
- The user can also trigger it with an invalid header name, a bad status code or a typo in a base64 body. Chrome rejects the command and the request is stranded the same way.
- Fix: track in-flight IDs instead of deleting up front. Put the item back in the queue (or call `passThrough`) if the command fails, and delete it only after success. In the Raw format, only treat the marker as base64 when the original `bodyEncoding` was `base64` (pass `base` into `splitMessage`), or use a marker that cannot be confused with text. Validate drafts before calling `take()`.
- Verify: forward a response whose body is `[base64] x` with the Raw view open. The request should complete, or show an error while staying in the queue.

### M2 (Medium): no limit on body size, and the whole queue is copied into `storage.session` on every change
- Location: `index.ts:50-58`, `index.ts:252-261` and `index.ts:65-73`.
- Evidence: `getResponseBody` reads the full decoded body with no size limit. That body is converted to base64, posted to the UI and written to `storage.session` on every `changed()`. Large media or downloads in scope (`interceptResponses` on) add up quickly. When the roughly 10 MB quota is exceeded, `persist()` falls back to `queue: []`. If the worker then restarts, `restore()` succeeds through the `applyFetchPatterns()` path with an empty queue, so every held request is stranded paused (the same effect as M1).
- Privacy: while held, `storage.session` contains full `Cookie`, `Authorization` and `Set-Cookie` headers and request/response bodies (see Data inventory).
- Fix: set a body size limit (for example 2-5 MB). Above it, mark the item `bodyUnavailable` and skip the read. Persist only `{id, stage, tabId}` plus a summary, not the full drafts. On restore, release (`continue`) any paused ID you can no longer represent, and never write an empty queue while requests are still paused.

### L1 (Low, policy): host permissions are broader than needed
- Location: `public/manifest.json:7-8`.
- Evidence: `chrome.debugger` only needs the `debugger` permission. The current API reference mentions no host-permission requirement. The extension does not use `fetch`, `scripting`, `webRequest` or content scripts. `<all_urls>` and `tabs` both unlock `Tab.url` and `Tab.title`, so one of them is redundant. `debugger` already shows the warnings "Access the page debugger backend" and "Read and change all your data on all websites".
- Fix: remove `host_permissions: ["<all_urls>"]` and keep `tabs`, which the side-panel picker and `tabs.get` in `attach()` need. Then confirm attach still works on the test page. Update the permission table in `docs/extension-contract.md` to match.

### L2 (Low): held requests stay paused after the UI closes
- Location: `index.ts:411-414`.
- Evidence: the debugger session continues after DevTools or the side panel closes, and nothing times out or releases queued items. The page stays hung, and the only visible signs are the badge count and Chrome's debugging banner.
- Fix: when the last port disconnects, release the queue and turn intercept off, or at least do so after a short grace period. Alternatively, add an optional auto-forward timeout.

### L3 (Low): the extension re-attaches by itself after a worker restart
- Location: `index.ts:74-83`, `index.ts:167-169`.
- Evidence: if `applyFetchPatterns()` fails during restore, `attach(savedTabId)` runs with no user action. It attaches to whatever page that tab shows now, and the only check is the URL scheme. If a `canceled_by_user` detach event was queued, `ready` re-attaches first. `onDetached` then clears the status but never detaches, leaving the debugger banner on a tab the user cancelled.
- Mitigating factor: since Chrome 118 an active debugger session keeps the worker alive, and `storage.session` is cleared on browser restart and on extension reload or update.
- Fix: do not re-attach automatically. Set `detachReason` and let the user reattach. At minimum, require the tab's current origin to match the saved `tabUrl`.

### L4 (Low): any startup or handler error leaves the page hanging
- Location: `index.ts:62`, `index.ts:86`, `index.ts:273-283`.
- Evidence: if `restore()` rejects (for example on malformed `settings` from storage: `makeScope` calls `.map` on a non-array), `ready` stays rejected for good. After that, `requestPaused` events and port messages are never handled. The `catch` at line 281 only logs, so the request stays paused.
- Fix: make `ready` always resolve. Validate the shape of stored and incoming `Settings`. In the event handler's `catch`, make a best-effort `passThrough` call.

### L5 (Low): a regex the user writes can freeze the worker when it meets a hostile URL
- Location: `codec.ts:68-82`, used at `index.ts:234`.
- Evidence: the user's scope regex runs on page-controlled URLs inside the worker. Test result: `/^(a+)+$/` took 689 ms on a 27-character input, and a page can make URLs far longer. The default exclude rule is linear (3 ms on an 800 KB URL).
- Fix: warn about nested quantifiers when the scope is saved, and/or match against a URL truncated to about 2 KB.

### Informational
- I1: `onConnect` does not check the sender or the message shape (`index.ts:411-419`). This is not exploitable today. As defense in depth, check `port.sender?.id === chrome.runtime.id`, check the panel URL, and validate message types (for example a numeric `tabId`, string IDs and bounded draft sizes).
- I2: interception does not cover everything. Out-of-process cross-site iframes, workers and requests made by the site's service worker are separate CDP targets and are not paused (`index.ts:42-44`, with no `Target.setAutoAttach` or `sessionId` routing). Interception also continues if the tab navigates to another origin. Document both in the UI, or add auto-attach and an origin lock.
- I3: the manifest has no `incognito` key. If the user allows incognito, data from incognito tabs goes into the shared worker and `storage.session`. Consider `"incognito": "not_allowed"`, or document the behavior.
- I4: `attach()` and the tab picker accept `file:` pages (`index.ts:132`, `app.ts:191`), but the messages say "http(s) only". Make the code and the text agree.
- I5: `console.warn` logs full URLs, which may contain tokens in the query string (`index.ts:55`, `index.ts:282`). They stay local to the worker console, but consider logging only origin + path.
- I6: `npm audit` reports esbuild GHSA-67mh-4wv8-2f99 (moderate) and a high-severity advisory through vite 5.4.21. Both affect the Vite dev server only. The `dev` script is `vite build --watch`, which serves nothing, and none of this code ships in `dist/`. Upgrade when convenient.
- I7: the test server binds `127.0.0.1` only, has a 1 MB JSON limit and HTML-escapes the echoed form fields. I found no issues.

## Data inventory
| Data | Where | Lifetime | Leaves the device? |
| --- | --- | --- | --- |
| Paused items: full URL, all request headers (including Cookie and Authorization), request body, response headers (including Set-Cookie), response body | Worker memory, `storage.session` (in memory, `TRUSTED_CONTEXTS` by default), UI memory (`drafts`) | Until the item is forwarded or dropped, or until detach, browser restart or extension reload | No |
| Attached tab ID, title and URL | `storage.session` | Same as above | No |
| Settings: toggles and scope rules (may contain hostnames) | `storage.local` | Until uninstall | No |
| Full URLs in error logs | Worker console | Until the console is cleared | No |
There is no deletion control beyond detaching, and none is needed for data that only lives in memory. The Chrome Web Store privacy disclosures (authentication info, web history, website content handled locally) still need to be filled in and checked against the current dashboard FAQ at submission. I have not verified them.

## Verified controls
- No XSS sinks fed with data.
- No remote or dynamic code. The default MV3 CSP applies, and the production build has no source maps.
- No external messaging surface: no `externally_connectable`, no web-accessible resources, no content scripts.
- CDP method names are fixed.
- Pass-through for tabs it does not own: `index.ts:279`. Released when settings change: `index.ts:387`. Released on detach: `index.ts:149`.
- Double clicks cannot resolve an item twice: `take()`.
- No secrets in `src/` or `dist/`.

## Residual risks and evidence I could not collect
- None of this was run in a real browser: attach/detach, banner cancel, worker restart, a quota overflow in `storage.session`, or removing `<all_urls>`.
- By design, this tool lets whoever holds the panel read and alter all traffic of the attached tab. Its safety depends on the user attaching only to sites they are authorised to test.
- The Chrome Web Store will review `debugger` in depth. Single purpose fits the actual behavior. Store acceptance has not been observed.

## Verdict
No critical or high issues, and no release-blocking security or privacy problem. M1 and M2 are reliability defects that can hang a page, and M1 can be triggered by page content. Fix both and narrow the permissions (L1) before a store release, then re-test on a new build.

## Resolution (engineering pass, 2026-11-27, after this review)

Verified against the rebuilt `dist/` with `npm run test:e2e` (32/32 pass in Playwright Chromium 140).

| Finding | Status | Change |
| --- | --- | --- |
| M1 | Fixed | `resolve()` in `background/index.ts` removes the item only while its command is in flight and puts it back if CDP or validation rejects it (unless the request is gone). Drafts are validated before any CDP call (`requestProblem` / `responseProblem` in `codec.ts`: method token, http(s) URL, header names, CR/LF, status 100-599). The `[base64] ` Raw marker is honoured only when the original body was binary. E2E: "rejected forward keeps item queued with an error", "text body starting with [base64] stays text". |
| M2 | Fixed | Bodies over 2 MB are not read into the UI (`bodyUnavailable`); the original is sent unchanged and header/status edits still apply. If the queue doesn't fit in `storage.session`, only `{id, stage}` is saved and those requests are released on restore instead of being stranded. |
| L1 | Fixed | `host_permissions` removed. Attach, Fetch interception, `getResponseBody` and `fulfillRequest` all verified working without it. |
| L2 | Fixed | When the last MITM panel disconnects, held items are released after a 3 s grace period. E2E: "held item released when UI closes". |
| L3 | Mitigated | After a worker restart with a lost debugger session, MITM re-attaches only if the tab still shows the same origin; otherwise it shows a notice and waits for the user. |
| L4 | Fixed | `restore()` failures fall back to defaults instead of blocking all handlers; a handler error now lets the paused request through. |
| L5 | Accepted | Scope regexes are written by the user; documented. |
| Info: URLs in console | Fixed | Worker logs no longer include URLs. |
| Info: `file:` pages | Clarified | Attach error now says http(s) or file pages. |

Not re-reviewed independently after these changes.
