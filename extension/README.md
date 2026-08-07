# OpenClip for X — Chrome extension

Turn a tweet into a TikTok without leaving x.com. Click **Clip** on any video
tweet, pick an OpenClip template, review the AI caption, and the clip renders +
saves in the background.

This is **functionality #1**. The upload flow (a popup on TikTok Studio /
Instagram / YouTube Studio that uploads your saved clips) is planned but not
built yet.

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

## Files

```
extension/
  manifest.json           MV3 manifest
  background.js           routes popup ⇄ bridge tab; keeps the bridge alive
  content/
    twitter.js            Clip button injection + OpenClip-styled popup
    twitter.css           button styling (blends into X's action bar)
    bridge-relay.js       relays messages on the /x-bridge tab
```

The bridge page itself lives in the app at
`opencut-classic/apps/web/src/app/x-bridge/page.tsx`, and the `/save` + `/clips`
endpoints are in `apps/desktop/src/download.rs` (Rust) and
`apps/web/scripts/download-server.ts` (Bun).
