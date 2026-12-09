# MITM — QA report

**Date:** 2026-11-27
**Build:** `npm run build` output in `dist/` (the zip digest is in `docs/release.md`)
**Browser:** Playwright Chromium 140 (`chromium-1187`) in new headless mode, with the unpacked extension loaded
**Suite:** `tests/e2e.mjs` (`npm run test:e2e`)
**Result:** 117/117 pass (v0.5.1; v0.5.0 passed 112, v0.4.1 passed 105, v0.4.0 passed 100, v0.3.2 passed 92, v0.3.1 passed 82, v0.3.0 passed 75, v0.2.1 passed 55, v0.2.0 passed 48, v0.1.0 passed the original 32)

The UI was driven through the side-panel page, opened in a tab. The test target was `test-server/` on localhost:3000.

| # | Check | Result |
| --- | --- | --- |
| 1 | Attach to the test tab; status reads "Debugger attached" | Pass |
| 2 | Gate turns on | Pass |
| 3 | fetch POST: Body-tab JSON edit (including non-ASCII) reaches the server | Pass |
| 4 | fetch POST: Headers-tab edit of `x-test` reaches the server | Pass |
| 5 | Content-Length matches the new UTF-8 byte length (65) | Pass |
| 6 | Raw tab: edits to body and URL query both apply | Pass |
| 7 | Drop: the page sees "Failed to fetch" | Pass |
| 8 | Response stage: editing the XHR body (`viewer` to `admin`), forwarded with the F key | Pass |
| 9 | Response status changed to 418, with a body edit | Pass |
| 10 | gzip response is shown decoded | Pass |
| 11 | gzip response edited; the page parses it (Content-Encoding stripped) | Pass |
| 12 | 302 is marked bodyless | Pass |
| 13 | 302 is continued; the follow-up request and response are held; the page ends at 200 | Pass |
| 14 | 204 is continued | Pass |
| 15 | Binary response is shown as base64 | Pass |
| 16 | Binary response forwarded intact (PNG magic bytes) | Pass |
| 17 | Out-of-scope image is never held | Pass |
| 18 | Form submit: field edit, added field and disabled field via Params › Body params; Body tab shows the encoded body | Pass |
| 19 | Document navigation is held | Pass |
| 20 | Two items queued at once | Pass |
| 21 | Forward all | Pass |
| 22 | Drop all | Pass |
| 23 | Gate off releases a held request | Pass |
| 24 | Gate off: traffic flows | Pass |
| 25 | A page text body starting with `[base64] ` stays text (M1) | Pass |
| 26 | An invalid edit is rejected with an error and the item stays queued (M1) | Pass |
| 27 | After fixing the edit, forward succeeds | Pass |
| 28 | Service worker stopped via CDP `ServiceWorker.stopAllWorkers` | Pass |
| 29 | Queue survives the worker restart | Pass |
| 30 | Forward works after the restart | Pass |
| 31 | Closing every UI releases held items after the grace period (L2) | Pass |
| 32 | Closing the tab shows a "tab was closed" notice and empties the queue | Pass |

## Added in v0.2.0
| Check | Result |
| --- | --- |
| Request tabs are Raw, Params, Headers, Body; stage badge says Request | Pass |
| Params: table edit rebuilds the URL with encoding (`a&b=c` → `a%26b%3Dc`) | Pass |
| Params: editing the URL updates the table | Pass |
| Server receives the edited and added query params | Pass |
| Scope: include chip added with Enter; duplicate ignored | Pass |
| Scope: invalid regex shows an inline error and isn't added | Pass |
| Scope: regex exclude chip added; it applies immediately (URL not held, no re-attach) | Pass |
| Scope persisted in `chrome.storage.local`; chips survive a UI reload | Pass |
| Scope chips removed with ×; the URL is held again | Pass |
| Response tabs are Raw, Headers, Response; stage badge says Response | Pass |
| Body params sync into the Body tab (`username=bob+%26+co&role=admin%3Dyes`) | Pass |

## Added in v0.2.1 (add to scope from the queue)
| Check | Result |
| --- | --- |
| Right-click menu offers host/path × include/exclude, showing the exact target | Pass |
| *Never intercept this path* sends the held item on and adds an anchored regex rule | Pass |
| Later requests to that path are not held | Pass |
| The ⋯ button opens the menu from the keyboard; Esc closes it | Pass |
| *Only intercept this host* adds an include rule; the in-scope item stays held | Pass |
| Adding the same rule again is reported and not duplicated | Pass |

## Added in v0.3.0 (JSON tree, Network tab)
| Check | Result |
| --- | --- |
| A JSON response opens as a tree; nested node `$.query` has an expander and starts open | Pass |
| Clicking the expander collapses the node; Expand all / Collapse all work (the root stays open) | Pass |
| Editing a value in the tree (`role` → `"admin"`) updates it in place, and the page receives it | Pass |
| Network tab lists requests that weren't held (the image) as well as held ones | Pass |
| Held requests carry a *held* tag | Pass |
| The URL filter narrows the list | Pass |
| A network response opens as a read-only JSON tree; Text view is a read-only textarea | Pass |
| Network Headers tab shows General plus response and request headers | Pass |
| Right-click › *Never intercept this path* flips every matching row's scope dot to "out" | Pass |
| The *In scope* filter hides out-of-scope rows | Pass |
| The *Add to scope…* action-bar button opens the menu | Pass |
| Clear empties the list | Pass |
| A newly held request switches the left pane to Intercepted, and is also logged in Network | Pass |

## Added in v0.3.1 (record regardless of Intercept)
| Check | Result |
| --- | --- |
| Opening MITM for a page attaches automatically, with no Attach click | Pass |
| The Network tab shows *Recording* | Pass |
| Requests are recorded with Intercept off | Pass |
| Requests are recorded with Intercept on, including held ones | Pass |
| Requests are recorded again after Intercept is turned back off (redirect plus target) | Pass |
| Toggling Intercept never clears the list | Pass |
| Closing MITM ends the automatic session (status: detached, "MITM was closed…") | Pass |

The test opens the UI in a popup window next to the page, which is how the side panel attaches to the active tab. The DevTools panel's automatic attach (to `inspectedWindow.tabId`) can't be automated and needs a manual check.

## Added in v0.3.2 (request/response split, resizable dividers)
| Check | Result |
| --- | --- |
| Network view: Request pane on top (General plus request headers), Response pane below | Pass |
| The request pane sits above the response pane | Pass |
| Dragging the request/response divider resizes the panes (225 → 344 px) | Pass |
| Arrow keys on the divider resize; the position is saved (`topFrac`) | Pass |
| Response Headers tab in the bottom pane | Pass |
| A held response shows its request on top, read-only | Pass |
| The list/editor divider drags sideways in the wide layout (320 → 402 px) | Pass |
| The stacked side-panel layout shows a horizontal divider that drags up/down (220 → 323 px) | Pass |

## Added in v0.4.0 (current tab only)
| Check | Result |
| --- | --- |
| Requests from another tab never appear in the attached tab's Network list | Pass |
| A view bound to another tab says *Active in another tab* and offers *Use this tab* | Pass |
| That view shows none of the session's queue or Network log | Pass |
| The worker rejects actions from a view bound to another tab, even when sent directly over the port | Pass |
| *Use this tab* moves the session; the old view then shows it as elsewhere, with empty lists | Pass |
| The moved session records only its own tab | Pass |

## Added in v0.4.1 (panel and badge only on the opened tab)
| Check | Result |
| --- | --- |
| The toolbar badge shows on the attached tab only (`on` / empty elsewhere) | Pass |
| The badge moves with the session and shows the held count there; the old tab is cleared | Pass |
| The side panel stays bound to its own tab when another tab is active (no other tab's requests) | Pass |
| No window-wide side panel: `sidePanel.getOptions({})` → `enabled: false` | Pass |
| The clicked tab gets its own panel: `enabled: true`, `path: sidepanel.html?tab=<id>` | Pass |
| Another tab has no MITM panel (`enabled: false`) | Pass |
| The manifest declares no `side_panel` | Pass |

Not automatable: a real toolbar-icon click (`sidePanel.open` needs a user gesture). The test runs the same `enablePanelFor(tabId)` the click handler calls. Check by hand that clicking the icon opens the panel on that tab and that other tabs don't show it.

## Added in v0.5.0 (every tab independent)
The "one tab at a time / Use this tab" checks from v0.4.x are replaced by:

| Check | Result |
| --- | --- |
| A new tab starts from fresh defaults (Intercept off, default scope) | Pass |
| Two tabs are attached at the same time | Pass |
| A scope rule added in one tab doesn't appear in another; it is saved under `tabSettings[<tab>]` only | Pass |
| Intercept on in one tab doesn't turn it on in another | Pass |
| The badge is per tab (`on` vs empty); turning Intercept on in the other tab badges that tab | Pass |
| The other tab's requests flow while this tab holds its own | Pass |
| A held request shows only in its own tab's queue; each Network list shows only its own tab | Pass |
| Theme is per tab (`light` vs `dark`, stored under `ui:<tab>`) | Pass |
| A panel can't attach a different tab | Pass |
| Detaching one tab leaves the other attached | Pass |
| Closing a tab forgets that tab's settings and look | Pass |
| Divider position is remembered for this tab | Pass |
| The auto-attached tab in block 16 starts with its own fresh settings | Pass |

## Added in v0.5.1 (store prep: data notice)
| Check | Result |
| --- | --- |
| The data notice is shown before anything is attached and names cookies and authorization tokens | Pass |
| The worker refuses to attach before agreement ("Read and agree to MITM's data notice first.") | Pass |
| "Not now" closes the notice and stays detached | Pass |
| Attach without agreement shows the notice again | Pass |
| Agreement is stored (`consent.version` 1) | Pass |

## Visual review

The UI was checked by screenshot at 1100 px and at 400 px (side-panel width), in light and dark themes. This was a design review, not an automated check. The fixes it led to:

- The empty state was pinned to the bottom of the queue.
- The JSON buttons were showing on form bodies.
- The tab picker was blank when no http(s) tab was open.
- Dark-mode primary button contrast was low.

## Not run

These need manual checks in branded Chrome:

- **DevTools panel.** Automation can't open DevTools panels. The panel shares `app.ts` with the side panel; only the attach target differs (`inspectedWindow.tabId`).
- **Chrome's real side-panel container.** It was tested as the same page in a tab.
- **Clicking Cancel on the debugging banner.** Handled through `debugger.onDetach` with reason `canceled_by_user`, but no automation can click the banner.
- **Branded Google Chrome.** Chrome 137+ ignores `--load-extension`, so load `dist/` manually with *Load unpacked*.
- **Keyboard-only navigation and screen-reader pass.** Roles and labels are in place, but neither has been audited.
