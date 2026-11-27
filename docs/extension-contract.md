# MITM — extension contract & plan

**Single purpose:** pause HTTP(S) requests and responses in one browser tab, let the user edit them, then forward or drop them (Burp Proxy › Intercept style). Nothing else.

**Audience:** a developer/tester working on sites they own or are authorised to test.
**Mode:** local only. No backend, no analytics, no network calls of its own.

## Plan

1. Service worker owns the single `chrome.debugger` session (protocol 1.3) and the CDP `Fetch` domain.
   - `Fetch.enable` patterns are rebuilt from settings: request stage and/or response stage, or `Fetch.disable` when intercept is OFF.
   - Each `Fetch.requestPaused` is either auto-continued (out of scope / stage toggle off / intercept off) or queued.
   - Forward/Drop translate the edited draft into `continueRequest`, `fulfillRequest`, `continueResponse` or `failRequest`.
2. UI (one shared app) runs in a DevTools panel ("MITM" tab, bound to the inspected tab) and in a side panel (tab picker). Talks to the worker over a long-lived `chrome.runtime` port.
3. State: settings in `chrome.storage.local`; attached tab and queue in `chrome.storage.session` so a worker restart can rebuild.
4. Test harness: Express server + page with fetch POST, XHR, form submit, redirect, 204, gzip and binary endpoints.

## File structure

```
MITM/
  package.json, tsconfig.json, vite.config.ts, eslint.config.js
  public/manifest.json, public/icons/*
  src/shared/cdp.ts         strict CDP Fetch types
  src/shared/messages.ts    port protocol + shared models
  src/shared/codec.ts       base64/UTF-8, raw HTTP render/parse, scope matching
  src/background/index.ts   debugger + Fetch interception engine
  src/devtools.html + src/devtools/devtools.ts   registers the "MITM" panel
  src/panel.html, src/sidepanel.html             UI entry pages
  src/ui/app.ts, src/ui/styles.css               Burp-like UI (shared)
  test-server/server.mjs, test-server/public/*   Express test target
  tests/e2e.mjs                                  32-check Playwright suite
  docs/*.md, README.md
```

## Permissions

| Permission | Why |
| --- | --- |
| `debugger` | Attach to the tab and use CDP `Fetch` to pause/edit/forward/drop traffic. |
| `storage` | Keep settings (local) and the paused queue/attached tab (session) across worker restarts. |
| `tabs` | Show the target tab's title/URL and list tabs in the side panel picker. |
| `sidePanel` | Side-panel fallback UI (opened from the toolbar button). |

No host permissions: `<all_urls>` was dropped after the security review showed `chrome.debugger` doesn't need it (verified in e2e).

## Acceptance journeys

1. Attach to the test page tab; intercept ON; click "fetch POST" → item appears (Request); edit JSON body → Forward → server echoes the edited body.
2. Response interception ON → edit JSON response body → page shows edited value.
3. Drop a request → page sees a network error.
4. XHR and form submit appear and can be edited.
5. Redirect and 204 responses are continued (not fulfilled with an empty body); gzip response edited without decoding errors.
6. Intercept OFF → queued items continue, page never hangs.
7. Out-of-scope URLs (images/css/fonts by default) never appear.
8. Closing the tab or cancelling the debugger banner clears the queue and shows "detached".
