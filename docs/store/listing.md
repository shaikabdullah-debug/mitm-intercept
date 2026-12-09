# Chrome Web Store submission kit: MITM v0.5.1

Everything to paste into the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole), section by section. Images are in this folder (`docs/store/`). The package is `release/mitm-0.5.1.zip`; run `npm run build` first, then package as described in `docs/release.md`.

## Package
Upload `release/mitm-0.5.1.zip`. It has `manifest.json` at the root, Manifest V3, version 0.5.1.

## Store listing tab

**Name** (from the manifest): `MITM`

**Summary** (from the manifest description, 97 of 132 characters):
> Pause, edit, forward or drop HTTP(S) requests and responses in a tab, like an intercepting proxy.

**Description:**

```text
MITM is an intercepting proxy that lives inside Chrome. Pause the HTTP(S) requests and responses of the tab you are testing, change them, then forward or drop them — no proxy server, certificates or system settings needed.

What you can do
• Hold requests before they are sent, and responses before the page sees them.
• Edit anything: method, URL, query parameters, headers, form fields, JSON bodies (in a collapsible tree or as text), status codes and response bodies. Compressed and binary bodies are handled for you.
• Forward, drop, forward all or drop all. Keyboard shortcuts: F to forward, D to drop.
• Network tab: every request the tab makes, held or not, with the request and response side by side, a JSON tree for API responses, and a filter.
• Scope: choose which URLs to hold (plain text or regular expressions), or right-click any request to add its host or path.
• Every tab is independent: its own scope, switches, theme and request log. Several tabs can be intercepted at once.
• Works in a DevTools panel ("MITM" tab) or a side panel for the current tab. Light and dark themes.

How it works
MITM uses Chrome's debugger (the DevTools Protocol) on the tab you open it for. It sees fetch and XHR traffic, can edit request and response bodies, and needs no host permissions. Chrome shows a "started debugging this browser" banner while MITM is attached.

Privacy
Everything stays in your browser. MITM sends nothing to any server and has no analytics. Before it starts, it asks you to agree to a short notice explaining what it reads. Privacy policy: https://github.com/shaikabdullah-debug/mitm-intercept/blob/main/PRIVACY.md

For developers and testers. Use it only on sites you own or are allowed to test.

Open source: https://github.com/shaikabdullah-debug/mitm-intercept
```

**Category:** Developer Tools
**Language:** English (United States)

**Graphic assets** (in `docs/store/`):

| Asset | File | Required? |
| --- | --- | --- |
| Store icon, 128×128 | `store-icon-128.png` | Yes |
| Screenshots, 1280×800 (upload in this order) | `screenshot-1-intercept.png` … `screenshot-5-dark.png` | At least 1 |
| Small promo tile, 440×280 | `promo-small-440x280.png` | Optional, recommended |
| Marquee promo tile, 1400×560 | `promo-marquee-1400x560.png` | Optional |

**Additional fields**
- Official URL: none, unless you verify a domain in Search Console.
- Homepage URL: `https://github.com/shaikabdullah-debug/mitm-intercept`
- Support URL: `https://github.com/shaikabdullah-debug/mitm-intercept/issues`
- Mature content: No.

## Privacy practices tab

**Single purpose description:**
> MITM lets a developer or tester pause the HTTP(S) requests and responses of a browser tab they choose, inspect and edit them, and then forward or drop them. It is a local intercepting proxy for testing web applications.

**Permission justifications:**

| Permission | Justification |
| --- | --- |
| `debugger` | Core feature. MITM attaches the debugger to the single tab the user opens it on, and uses the DevTools Protocol Fetch and Network domains to pause, read, edit, forward or drop that tab's requests and responses, and to list the tab's requests. No other extension API can edit request and response bodies or see fetch/XHR traffic this way. |
| `storage` | Saves the user's per-tab settings (scope rules, Intercept switch, Requests/Responses toggles), theme and panel sizes, and the user's agreement to the data notice in chrome.storage.local, and keeps held requests in chrome.storage.session so they survive a service-worker restart. Nothing leaves the device. |
| `tabs` | Shows the attached tab's title and URL, checks that the tab is a page that can be debugged (http, https or file), and deletes a tab's settings and data when it closes. |
| `sidePanel` | Opens MITM's side panel for the current tab only when the user clicks the toolbar icon. |

**Remote code:** No, I am not using remote code. All JavaScript is bundled in the package, and there is no `eval` and no remote scripts.

**Data usage: what MITM handles.** Google requires disclosing data an extension handles even when it is processed only on the device ([User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)). MITM reads the attached tab's requests and responses, so tick:
- [x] **Web history**: URLs of the attached tab's requests (the Network log).
- [x] **User activity**: network monitoring of the attached tab.
- [x] **Website content**: request and response bodies and headers.
- [x] **Authentication information**: cookies and authorization headers, which appear in the traffic and are shown for editing.

Leave the rest unticked: personally identifiable, health, financial and payment information, personal communications, and location. MITM doesn't seek these out; they could only appear incidentally inside traffic the user is inspecting. If you'd rather disclose conservatively, also tick **Personally identifiable information**, since form posts can contain names or emails.

**Certifications:** tick all three. Each is true:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** `https://github.com/shaikabdullah-debug/mitm-intercept/blob/main/PRIVACY.md`

**Prominent in-product disclosure:** MITM shows a data notice and requires **Agree and start** before it attaches the debugger to any tab. The worker refuses to attach without stored agreement. This meets the July 2026 disclosure update ([announcement](https://developer.chrome.com/blog/cws-policy-updates-2026)).

## Distribution tab
- Payments: free.
- Visibility: **Unlisted** for a first review round if you want to try the store build yourself, otherwise **Public**.
- Regions: all regions.

## Test instructions for the reviewer
Paste into the dashboard's test-instructions field, if offered:

```text
No account or login is needed.
1. Open any http(s) page, for example https://httpbin.org/forms/post
2. Click the MITM toolbar icon. A side panel opens for this tab. Read the data notice and click "Agree and start". MITM attaches (Chrome shows its "started debugging this browser" banner) and the Network tab lists the page's requests.
3. Turn on the "Intercept" switch (it turns green). Submit the form on the page: the POST request appears under "Intercepted". Open the Params or Body tab, change a value, and click Forward (or press F). httpbin shows the edited value.
4. Alternatively open DevTools on the page and use the "MITM" panel; it works the same way for that tab.
```

## Things to know before submitting
- **Developer account:** a one-time registration fee, 2-step verification, and a verified contact email are required. These are your steps.
- **Review time:** the `debugger` permission is powerful, so review can take longer than for simple extensions. The justification above explains exactly why it's needed.
- **Policy fit:**
  - MITM is a general testing tool with a single purpose.
  - Keep the listing focused on testing your own or authorised sites. Don't describe using it to get around services' protections; the 2026 policy update disallows extensions built to circumvent safety measures of AI services.
- **Version numbers:** every new upload needs a higher `version` in `manifest.json`.
