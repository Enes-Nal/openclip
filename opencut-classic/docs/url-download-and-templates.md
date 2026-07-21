# URL download & templates

Two features ported from autoclipper, redesigned for this codebase.

## Download from URL

The media panel has a "Paste a video URL" input that downloads via yt-dlp and
imports the result into the project's media library (persisted to OPFS like any
imported file, named after the video's real title).

Because yt-dlp is a native binary, downloads run through a small local
companion server:

```bash
brew install yt-dlp        # once
cd apps/web
bun run download-server    # serves the job API on localhost:8765
```

The web UI detects a missing server or missing yt-dlp and shows instructions
instead of failing. API: `GET /health`, `POST /jobs {url}` → `{id}`,
`GET /jobs/:id` → `{status, percent, title}`, `GET /jobs/:id/file` → MP4.
Code: `apps/web/scripts/download-server.ts` (server),
`apps/web/src/media/download/` (client + hook).

## Templates

A template is a snapshot of a project's serialized scenes where every element
that referenced the main-track video points at a placeholder slot instead.
Non-media elements (text, graphics, stickers, effects, animations) are copied
verbatim. Elements referencing other media are excluded at save time (the toast
reports how many). `slots` is an array; v1 always has exactly one video slot.

- **Save**: Templates tab → "+" → snapshots the current project
  (`src/templates/serialize.ts`).
- **Apply**: click a template card → pick a library video or paste a URL → a
  new project is created, the video fills the slot
  (`src/templates/apply.ts`, `src/templates/create-project.ts`).
  - Duration policy: the slot element takes the new clip's full duration;
    overlays keep their absolute times — trim afterwards.
  - Fit policy: the element's transform scale is recomputed so the new video
    covers the same on-canvas box the original occupied (cover semantics,
    `src/templates/fit.ts`).
  - Any text element containing `{title}` gets the video's title substituted,
    editable afterwards.
- **Built-ins**: Podcast and Minimal (9:16), adapted from autoclipper's
  `podcast.json` / `minimal.json` (`src/templates/builtin/`).
- **Storage**: IndexedDB (`video-editor-templates`); built-ins are constants.

Note: text `fontSize` is canvas-relative — rendered px = `fontSize ×
canvasHeight / 90` (see `src/text/typography.ts`), so built-ins use small
values like 3–4.

Tests: `bun test src/templates scripts/download` (a bun:test preload in
`apps/web/test-setup.ts` mocks `opencut-wasm`, which can't load under bun test).
