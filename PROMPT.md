# Task: Port the template system and yt-dlp download from `autoclipper` into OpenCut

## Context

There are two repos in this workspace:

- **`autoclipper/`** — my working auto-clipping tool. Flask backend (`app.py`) + vanilla JS frontend. It already has the two features I want ported:
  - **yt-dlp download**: `downloader.py` — runs yt-dlp as a subprocess, parses `[download] X%` progress lines, probes width/height/duration with ffprobe, and extracts a thumbnail. `app.py` exposes it as an async job API with progress polling.
  - **Template system**: declarative JSON templates in `templates/builtin/` (e.g. `podcast.json`). Each template is a canvas + ordered layers (`video`, `shape`, `text`) with positions, sizes, `fit: cover/contain`, and `{title}`-style placeholder substitution. `app.py` has list/get/save endpoints, and `exporter.py` renders a video through a template with ffmpeg.
- **`OpenCut/`** — my clone of the OpenCut video editor (monorepo: `apps/web` React/Vite/TanStack, `apps/desktop` Rust/gpui, `apps/api` Elysia on Cloudflare Workers).

## Step 0 — REALITY CHECK (do this before anything else)

Explore `OpenCut/apps/web/src`. Determine whether this codebase contains an actual editor: a timeline, a media/project store, a preview player.

- **If it's the rewrite skeleton** (only `routes/index.tsx`, shadcn `components/ui/`, no editor): STOP and tell me. The working editor is in `opencut-app/opencut-classic` on GitHub — recommend I clone that instead (it's a Next.js app with zustand stores: `media-store`, `timeline-store`, `project-store`, and IndexedDB/OPFS persistence). Do not try to build a video editor from scratch inside the skeleton.
- **If a real editor is present** (classic clone or the rewrite has progressed): map out where media items live (store + persistence), how the timeline represents tracks/elements, and how projects are saved/loaded. Write down the exact file paths — every design decision below must reference them.

## Feature 1 — Download via yt-dlp, straight into the media library

Goal: a "Download from URL" input in the editor's media panel. I paste a YouTube/Twitch/etc. URL, see live progress, and the finished video lands in the project's media library like any imported file.

Requirements:

- yt-dlp is a native binary, so the browser can't run it. Add a small **local companion server** (Node or Bun script in the repo, e.g. `apps/web/scripts/download-server.ts` or a new `apps/local-server` package) that the web app talks to on localhost. Port the logic from `autoclipper/downloader.py`: resolve the yt-dlp/ffmpeg binaries via PATH, `bestvideo[ext=mp4]+bestaudio[ext=m4a]/best` format, `--newline` progress parsing, title fetch via `--print title`, ffprobe for dimensions/duration.
- Job model like autoclipper's: POST a URL → get a job id → poll (or SSE) for `{percent, status}` → fetch the finished MP4 → insert it into OpenCut's media store as a File/Blob so it persists exactly like a user-imported file.
- UI: input + download button in the media panel, progress bar per job, error surface (bad URL, yt-dlp missing — detect and show install instructions), and the completed item appears in the media grid with its real title as the name.
- Graceful degradation: if the local server isn't running, the input shows a hint on how to start it instead of failing silently.

## Feature 2 — Template system (brainstorm this one properly)

This is the part I want you to **think hard about before writing any code**. The autoclipper templates are static layer descriptions, but OpenCut is a full editor — the template system should be native to how OpenCut represents projects, not a port of autoclipper's JSON schema.

My vision: I edit a video in OpenCut — position it, add text layers, background blur/shapes, crop to 9:16, whatever. I hit **"Save as template."** Later I download a new video (Feature 1) and hit **"Apply template"** (or "New project from template"), and the new video slides into the slot the old one occupied — same layout, same text styling, same effects — with durations and scaling adjusted to the new media.

Brainstorm at least these design axes, pick a recommendation, and present it to me before implementing:

1. **What a template IS.** Recommended starting point: a snapshot of the project's timeline state with media references replaced by **placeholder slots**. Each slot records what it needs (video/audio/image), its transform (position/scale/crop/fit), and which timeline elements referenced it. Non-media elements (text, shapes, effects) are copied verbatim. Compare this against autoclipper's approach (fixed canvas + layer list) and explain the trade-off.
2. **Duration mismatch policy.** Old video was 45s, new one is 12min. Options: stretch nothing and let elements keep absolute times; scale trims proportionally; pin text/overlays to "start/end of slot" anchors; just fill the slot with the full new clip and let me trim. Recommend one simple default (probably: fill the slot, keep overlays at their absolute offsets, let me trim) — do NOT over-engineer anchoring in v1.
3. **Aspect/resolution mismatch.** New media has different dimensions. Reuse the slot's `fit` behavior (cover/contain + transform) like autoclipper's `fit: "cover"` does.
4. **Text placeholders.** Autoclipper substitutes `{title}` into text layers. Keep this: text elements in a template can contain `{title}`, filled from the downloaded video's title on apply, editable after.
5. **Storage.** Templates should persist wherever OpenCut persists projects (IndexedDB/OPFS in classic), listed in a "Templates" panel/tab with name + thumbnail. Ship 1–2 built-in templates adapted from `autoclipper/templates/builtin/podcast.json` and `minimal.json` as proof the format works.
6. **The killer flow.** Wire Features 1+2 together: from a template's context menu or the download UI, "Download URL into this template" → downloads, creates a new project from the template, drops the video into the main slot, fills `{title}`. This one-click path is the whole point — make sure the design keeps it to one click.

Scope discipline: v1 is single-video-slot templates. Multi-slot (e.g. autoclipper's top5) is explicitly out of scope — just don't design yourself into a corner that forbids it later.

## Process

1. Explore both codebases first (Step 0). Report findings before designing.
2. Use your brainstorming skill for Feature 2 — propose 2–3 approaches with trade-offs and get my approval on the design before implementing.
3. Then write an implementation plan and execute it in this order: local download server → media-panel download UI → template save → template apply → built-in templates → the one-click combined flow.
4. TDD where it pays: the download-server progress parsing, template serialization (save → apply round-trip), duration/fit adjustment logic. Verify the UI flows by actually running the dev server.
5. Follow OpenCut's existing patterns (stores, component structure, styling). Match the codebase, don't import autoclipper's Python idioms.
