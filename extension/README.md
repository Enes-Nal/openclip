# OpenClip for X — Chrome extension

Turn a tweet into a TikTok without leaving x.com. Click **Clip** on any video
tweet, pick an OpenClip template, review the AI caption, and the clip renders +
saves in the background.

That's **functionality #1**. **Functionality #2** closes the loop: on TikTok
Studio / YouTube Studio / Instagram, a floating **Clips** panel lets you pick
your auto-exported clips and drop them straight into the page's uploader — see
[Upload queue](#upload-queue-functionality-2) below.

## How it works

The extension can't render video or read your templates by itself — both live
inside the OpenClip app. So it **orchestrates**, and a hidden OpenClip tab does
the real work:

```
x.com tweet ─[Clip button]─► popup (pick template + review caption)
                                    │  tweet URL · templateId · caption
                                    ▼
                           background worker
                                    │
                                    ▼
              hidden OpenClip tab  http://localhost:3000/x-bridge
              → download (yt-dlp) → AI caption (Codex) → apply template
              → export (headless) → POST /save → ~/.opencut/clips
```

- The heavy pipeline reuses the **exact** code the in-app template dialog uses.
- Downloads + caption rewrite + saving are served by the OpenClip
  download/save server on `localhost:8765` (the Rust process in the Tauri app,
  or the Bun `download-server` in pure-web dev).
- Finished clips land in **`~/.opencut/clips`** (override with the
  `OPENCUT_CLIPS_DIR` env var on the server).

## Prerequisites

The extension talks to a running OpenClip. Any one of these works:

- **The OpenClip desktop app** (`bun run dev:desktop`) — serves both
  `localhost:3000` (editor) and `localhost:8765` (download/save). Recommended.
- **Pure web dev** — run both:
  ```bash
  bun run dev              # Next editor on localhost:3000
  bun run download-server  # yt-dlp + save server on localhost:8765
  ```

You also need, on your PATH:

- **yt-dlp** — downloads the tweet's video.
- **Codex CLI** (signed in with ChatGPT, `codex login`) — rewrites the caption.
  Optional: without it, the original tweet title is used as the caption.

## Install (load unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this `extension/` folder.
4. Make sure OpenClip is running (see Prerequisites).

## Use it

1. Go to **x.com** and find a tweet with a video.
2. Click the **Clip** button (scissors icon) in the tweet's action bar.
3. The popup opens and immediately starts downloading. Meanwhile:
   - Pick a **template** from the grid.
   - Review / edit the **AI caption** once it's ready.
4. Click **Export**. The clip renders in the background and saves to
   `~/.opencut/clips`. A toast confirms `Saved ✓`.

The first time, a pinned **OpenClip bridge** tab opens automatically — leave it
open; it's what does the rendering. You can ignore it.

## Upload queue (functionality #2)

Once you've clipped a few tweets, post them without hunting through folders. On
**TikTok Studio**, **YouTube Studio**, or **Instagram**, a small **Clips** pill
floats in the bottom-right corner.

1. Click the **Clips** pill to open the panel. It lists every clip in
   `~/.opencut/clips`, newest first.
2. Select one or more clips (click a tile; **Select all** is in the toolbar).
3. Click **Send to uploader**. The clip is injected straight into the page's
   file picker — no OS file dialog, no dragging.
   - If the page's uploader field can't be found (e.g. the upload dialog isn't
     open yet), it **falls back to downloading** the clip so you can drag it in.
     Open the platform's upload dialog first, then hit **Send** again to inject
     directly. **Download** always saves the selected clips regardless.
4. Sent clips get a **✓ Uploaded** badge so you know what you've already posted.
   The file stays in `~/.opencut/clips` (nothing is deleted); click the badge to
   toggle it back.

### How it works

The panel can't read the local save-server itself — a content script's `fetch`
is bound to the page's `https` origin and gets blocked by CORS / mixed-content.
So the panel asks the **background worker** (whose `localhost` host-permissions
let it fetch freely), which proxies the OpenClip save-server:

```
Clips panel  ──LIST_CLIPS / FETCH_CLIP──►  background worker
                                                │
                                                ▼
                       http://localhost:8765  →  GET /clips        (list)
                                                  GET /clips/:name  (bytes)
```

The bytes come back base64-encoded; the panel rebuilds the `File` and sets it on
the page's `<input type="file">`. Uploaded state is kept in
`chrome.storage.local`.

## Configuration

Defaults are hardcoded for local dev:

| What            | Where                         | Default                        |
| --------------- | ----------------------------- | ------------------------------ |
| Editor / bridge | `background.js` `BRIDGE_URL`  | `http://localhost:3000/x-bridge` |
| Download/save   | server, `client.ts`           | `http://localhost:8765`        |
| Clips folder    | server env `OPENCUT_CLIPS_DIR`| `~/.opencut/clips`             |

## Troubleshooting

- **"OpenClip didn't respond…"** — the app isn't running at `localhost:3000`.
  Start it (`bun run dev:desktop`, or `bun run dev`).
- **Clip button doesn't appear** — it only shows on tweets that contain a
  **video**. Scroll so the tweet fully renders; the button is added on the fly.
- **"yt-dlp is not installed"** — install yt-dlp and ensure it's on PATH.
- **Caption is just the title** — Codex isn't available. Run `codex login`, or
  ignore it and edit the caption by hand in the popup.
- **Export failed** — open the pinned bridge tab (`/x-bridge`); its on-page log
  and the DevTools console show the error.
- **Upload panel says "Couldn't reach OpenClip"** — the save-server isn't
  running on `localhost:8765`. Start the desktop app or `bun run download-server`.
- **Send to uploader downloaded instead of injecting** — the page's file input
  wasn't on the page yet. Open the platform's upload dialog first, then hit
  **Send** again.

## Files

```
extension/
  manifest.json           MV3 manifest
  background.js           routes popup ⇄ bridge tab; keeps the bridge alive
  content/
    twitter.js            Clip button injection + OpenClip-styled popup (func #1)
    twitter.css           button styling (blends into X's action bar)
    bridge-relay.js       relays messages on the /x-bridge tab
    upload.js             upload-queue panel on TikTok/YouTube/Instagram (func #2)
```

The `/clips` list and `/clips/:name` file endpoints the upload queue reads live
in `apps/desktop/src/download.rs` (Rust) and
`apps/web/scripts/download-server.ts` (Bun).

The bridge page itself lives in the app at
`opencut-classic/apps/web/src/app/x-bridge/page.tsx`, and the `/save` + `/clips`
endpoints are in `apps/desktop/src/download.rs` (Rust) and
`apps/web/scripts/download-server.ts` (Bun).
