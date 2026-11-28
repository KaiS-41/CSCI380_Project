# MyTime Chrome extension (WF-07 popup)

A starter Chrome extension that matches wireframe WF-07. It uses plain HTML, CSS and JavaScript,
so there is no build step. It runs on fake data until the backend is ready.

## Run it in Chrome

1. Unzip this folder.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the `mytime-extension` folder (the one with `manifest.json` in it).
5. Click the puzzle-piece icon in the toolbar and pin **MyTime**. Click the icon to open the popup.

## Make a change

1. Edit a file and save it.
2. HTML/CSS/JS changes: close and reopen the popup.
   `manifest.json` changes: click the reload arrow on the MyTime card in `chrome://extensions`.
3. To debug: right-click inside the popup and choose **Inspect**. Console errors show up there.

Quick preview without installing: open `popup.html` straight in Chrome. It falls back to
`localStorage`, but the "Open dashboard" and "Import calendar" buttons open normal tabs.

## Files

| File | What it does |
|---|---|
| `manifest.json` | Tells Chrome this is an extension: name, icon, which page is the popup, permissions |
| `popup.html` | The popup's layout (header, current task, up next, progress, buttons, footer) |
| `popup.css` | All styling. Popups can be at most 800px wide and 600px tall |
| `popup.js` | Draws the data and handles clicks (Mark done, Refresh, Generate my day...) |
| `api.js` | Data layer. Uses fake data in `chrome.storage` for now. Each function has a `TODO backend` note with the endpoint to call later |
| `options.html` / `options.js` | "Import calendar" page: paste an iCal link (US-03, FR-27) |
| `icons/` | Toolbar and store icons |

## Connecting the real backend later

Only `api.js` needs to change. Replace each function body with a `fetch()` call, for example:

```js
async getSchedule() {
  const res = await fetch(`${CONFIG.DASHBOARD_URL}/api/schedule/today`, { credentials: "include" });
  return res.json();
}
```

Also add your backend's address to `manifest.json` so the extension may call it:

```json
"host_permissions": ["http://localhost:3000/*"]
```

## Requirements this covers

- FR-04: runs in Chrome. The same folder also loads in Edge. Firefox needs small manifest changes,
  and Safari needs Apple's converter (`xcrun safari-web-extension-converter`).
- NFR-03: plain JS with no framework, so the popup opens instantly.
- NFR-04: calendar refreshes every time the popup opens (`refresh()` in `popup.js`).
- US-01: "Generate my day". US-03 / FR-27: "Import calendar" (iCal link).

## Rules Chrome enforces (Manifest V3)

- No inline JavaScript: no `<script>...</script>` blocks and no `onclick="..."` in HTML.
  Put all JS in `.js` files and use `addEventListener`.
- No code loaded from other websites. Download any library into the folder instead.
