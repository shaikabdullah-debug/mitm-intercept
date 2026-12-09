# MITM privacy policy

_Last updated: 9 December 2026_

MITM is a Chrome extension for developers and testers. It pauses HTTP(S) requests and responses in a browser tab you choose, so you can inspect, edit, forward or drop them. This policy explains what data MITM handles and what it does with it.

## Summary

- MITM handles the network traffic of the tab you open it for, **only on your device**.
- MITM **does not send any data anywhere**. It has no servers, analytics, tracking, ads or third-party code.
- MITM **does not sell, share or transfer** your data to anyone.

## What MITM handles, and why

MITM starts only after you agree to its in-app data notice. After that, it attaches Chrome's debugger to a tab only when you open MITM on that tab or click **Attach**. For that tab only, MITM reads:

- **Request and response details:** URLs, methods, status codes and headers. Headers can include cookies and authorization tokens.
- **Request and response bodies**, for example form data, JSON and files sent or received by the page.

MITM uses this data for one purpose only: showing it to you so you can inspect, hold, edit, forward or drop it. It never handles traffic from tabs you haven't opened MITM on.

## Where it is kept

| Data | Where | How long |
| --- | --- | --- |
| The Network log and held requests (URLs, headers, bodies) | The extension's memory, plus Chrome's session storage while a request is held (so a held request survives an extension restart) | Until you clear the log, detach, close the tab or close the browser. Session storage is cleared when the browser closes. |
| Your settings for each tab (scope rules, Intercept switch, Requests/Responses toggles) and look (theme, panel sizes) | `chrome.storage.local` on your device | Deleted when you close that tab, or when you remove the extension |
| Your agreement to the data notice (version and date) | `chrome.storage.local` on your device | Until you remove the extension |

None of this is synced to your Google account or sent off your device.

## Permissions

- **`debugger`:** lets MITM pause, read and change the network traffic of the tab you attach it to. Chrome shows a "started debugging this browser" banner while it is attached.
- **`storage`:** keeps the settings and data listed above on your device.
- **`tabs`:** shows the attached tab's title and address, and notices when the tab closes so its data can be deleted.
- **`sidePanel`:** shows MITM's side panel for the tab where you clicked its icon.

MITM requests no host permissions and runs no content scripts in web pages.

## Your choices

- Click **Detach**, or close MITM, to stop it handling a tab's traffic.
- Click **Clear** in the Network tab to delete the request log.
- Close a tab to delete that tab's settings.
- Remove the extension (`chrome://extensions` › **Remove**) to delete everything MITM has stored.

## Responsible use

Use MITM only on sites and systems you own or are allowed to test.

## Changes and contact

If MITM's data handling changes, this policy and the in-app notice are updated, and MITM asks for your agreement again before handling any traffic. For questions, open an issue at https://github.com/shaikabdullah-debug/mitm-intercept/issues.
