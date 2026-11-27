# Network Capture

Chrome MV3 extension. Per-tab network traffic capture via the Chrome DevTools Protocol
(`chrome.debugger`): full request headers, response headers, and bodies. Export as
HAR 1.2 or raw JSON.

## Install (Load unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked**, select this directory (`network/`).
4. Click the toolbar icon — the side panel opens.

Requires Chrome 114+ (side panel API).

## Usage

- Open a tab, press **Start capture** in the panel.
- Chrome shows a yellow *"… started debugging this browser"* infobar on that tab —
  this is normal and required by the `debugger` permission. Clicking **Cancel** on it
  stops capture.
- Navigate/reload freely; capture continues across navigations.
- Click a row to inspect Headers / Request / Response (bodies pretty-print when JSON,
  images render as previews).
- **HAR** / **JSON** buttons export everything captured for that tab.
  **Clear** wipes the tab's buffer.

## Notes & limitations

- Response bodies are fetched eagerly after each response finishes; the CDP buffer
  evicts quickly, so bodies are captured at receive-time, not on click.
- Bodies > 2 MB and `video/`/`audio/`/`octet-stream` responses are skipped (row shows
  the reason). Images are always captured for preview.
- Attaching to `chrome://` pages, the Web Store, or a tab already debugged by another
  client fails — the panel shows the exact error.
- If the service worker is killed while requests are in flight, those requests may be
  missing. Completed entries are persisted to `chrome.storage.local` (survives SW death
  and export-after-stop).
- Buffer capped at 500 entries per tab (oldest evicted).
- HAR export adds `"encoding": "base64"` on binary `content` — a widely honored HAR
  extension (DevTools, Charles, har-analyzers), not in the strict 1.2 spec.
- Out of scope: WebSocket frames, `Network.authRequired`, prerendered targets.

## Files

```
background/   service worker: capture pipeline (CDP events, storage, HAR builder)
sidepanel/    UI (vanilla JS modules, no build step)
```
