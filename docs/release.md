# MITM — release

- **Package:** `release/mitm-0.5.0.zip`
- **SHA-256:** `55e28d6a0400deb17f5c59389b0d09576f304c153d32b241f80f883c47218619`
- **Version:** v0.5.0 makes every tab independent: each tab has its own session, settings (scope, Intercept, stage toggles) and look (theme, dividers); several tabs can be attached at once; a closed tab's settings are deleted. v0.4.1 makes the side panel a per-tab panel (only on the tab whose toolbar icon you clicked; no window-wide panel) and the toolbar badge per tab. v0.4.0 restricts MITM to the current tab: each view is bound to its own tab, the worker only shares a session with views on that tab, and *Use this tab* moves the session; the side panel follows the active tab. v0.3.2 shows the request on top and the response below with a draggable divider, and makes the list/editor divider draggable in the side panel too. v0.3.1 attaches automatically when MITM is opened, so the Network tab records whether Intercept is on or off; an automatic session ends when MITM is closed. v0.3.0 added the JSON tree (expanders and inline edit) and the Network tab, which logs every request and supports add-to-scope. It enables the CDP `Network` domain alongside `Fetch`. v0.2.1 added *Add to scope* from queue rows. v0.2.0 added the Params tab, stage-specific tabs, scope chips and the UI redesign.
- **Contents:** the root layout of `dist/`. MV3, `minimum_chrome_version` 120.
- **Permissions:** `debugger`, `storage`, `tabs`, `sidePanel`. No host permissions.
- **Verification:** `npm run test:e2e` passed 112/112 against this exact `dist/`. The builder's `check` reported no errors or warnings.
- **Distribution:** local *Load unpacked* only. Nothing has been submitted to the Chrome Web Store.
