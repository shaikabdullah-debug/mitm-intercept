# MITM — UX spec (v0.2 redesign)

**Job:** decide, item by item, what happens to a paused request or response, quickly and without losing your place.

## Direction
- Burp's three panes (toolbar, queue, editor) at modern DevTools density.
- System UI font at 12px. Monospace for HTTP content only.
- One loud element: the green **Intercept** switch, plus the thin green rule it draws along the top edge while on. Everything else stays quiet: flat panes with hairline borders, no cards and no shadows.
- Colour carries meaning, not decoration:
  - method badges (GET green, POST amber, PUT blue, PATCH violet, DELETE red);
  - stage (Request blue, Response teal);
  - status class (2xx green, 3xx blue, 4xx amber, 5xx red);
  - primary action indigo, destructive action red.
- Rounding is tiered by role: switch, pills and chips 999px; controls 6px; badges 4px.

## Tokens (light / dark)
| Token | Light | Dark |
| --- | --- | --- |
| canvas / pane | #f6f7f9 / #ffffff | #16181d / #1d2026 |
| line | #e3e6eb | #2f333b |
| ink / muted | #16191f / #646c78 | #e6e8ec / #9aa2ae |
| green (intercept on) | #1f9d55 | #3bc57a |
| primary (Forward) | #3b5bdb | #7b93f2 |
| danger (Drop) | #d9483b | #f0716a |
| request / response | #2563eb / #0d8f83 | #7aa2f7 / #3cc4b4 |

The theme follows `prefers-color-scheme`. In the DevTools panel it also follows DevTools' own theme. A manual toggle (system / light / dark) is stored in `chrome.storage.local`.

## Layout
```
┌ (●━ Intercept on) [Requests] [Responses] │ (3 pending) [Forward F] [Drop D] [Forward all] [Drop all]  ● Attached to <tab> [Detach] Scope 2 ◐ ┐
├ queue (resizable) ║ (Request) POST https://…                                              Held 4s │
│ [POST] host  Request ║ Raw  Params  Headers  Body                                                │
│ /path/bold           ║ <line-numbered, tinted editor | params tables | headers table>            │
│                      ║ [Forward F] [Drop D]                       ⌘/Ctrl Enter forwards while typing │
```
Below 700px wide (side panel), the queue stacks above the editor, the divider hides and the toolbar wraps.

## States
- **Not attached:** the empty state tells you to attach. The side panel shows a tab picker.
- **Attached, Intercept off:** "No intercepted requests. Turn on Intercept and use the page."
- **Attached, Intercept on, empty:** "Waiting for traffic."
- **Item held more than 30 s:** a warning line in the row, and "Held 45s, the page may give up" in the editor header.
- **Detached** (banner Cancel or tab close): a notice explaining what happened.
- **Bodyless or unreadable body:** a note explaining that it is continued, not replaced.
- **Raw parse error:** stays on Raw with a specific message.
- **Invalid regex in scope:** inline error under the input.
- **Invalid URL in Params:** the URL field turns red.

## Accessibility
- The Intercept switch is a `role=switch`. The queue is a listbox with `aria-selected`. Tabs use `role=tab`, with ←/→ to move between them.
- The divider is a focusable `role=separator` (←/→ resize). All inputs and checkboxes are labelled, and errors use `role=alert`.
- Focus rings are visible. `prefers-reduced-motion` turns off transitions.
