# Templates + URL Download — Design

Date: 2026-07-16. Approved by user in chat.

Port of two autoclipper features into opencut-classic, redesigned to be native to the
editor's architecture (EditorCore managers, IndexedDB/OPFS persistence, command pattern).

## Feature 1 — Download via yt-dlp into the media library

### Companion server
`apps/web/scripts/download-server.ts`, run with `bun run download-server` (script added to
package.json). Plain `Bun.serve` on port **8765**, CORS restricted to localhost origins.

Endpoints:
- `GET /health` → `{ ok: true, ytdlp: boolean }` (yt-dlp presence probed via `--version`)
- `POST /jobs` `{ url }` → `{ id }`; rejects non-http(s) URLs
- `GET /jobs/:id` → `{ status: "starting"|"downloading"|"processing"|"done"|"error", percent, title, error?, errorCode? }`
- `GET /jobs/:id/file` → the finished MP4

Logic ported from `autoclipper/downloader.py`:
- yt-dlp resolved via PATH; missing binary → `errorCode: "YTDLP_NOT_FOUND"`
- format `bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best`, `--merge-output-format mp4`, `--newline`
- progress from `[download] X%` lines (pure parser module `apps/web/scripts/download/parse.ts`, bun:test covered)
- title via `yt-dlp --skip-download --print title` (parallel with download start)
- downloads written to `os.tmpdir()/opencut-downloads/`

Deliberate simplification vs autoclipper: **no server-side ffprobe/thumbnail**. The browser
already probes dimensions/duration and renders thumbnails in `src/media/processing.ts`
(`processMediaAssets`), so the server ships bytes + title only.

### Web client
- `src/media/download/client.ts` — typed fetch wrappers for the endpoints above
- `src/media/download/use-download.ts` — hook: start job, poll every 500 ms, on completion
  fetch blob → `new File([blob], "<title>.mp4", { type: "video/mp4" })` →
  `processMediaAssets` → `editor.media.addMediaAsset({ projectId, asset })`.
  Result persists to OPFS exactly like a user-imported file.

### UI (media tab of assets panel)
- URL input + Download button at top of `components/editor/panels/assets/views/assets.tsx`
  (extracted component `download-section.tsx` in the same folder)
- Per-job progress row (percent bar, title once known, error text)
- `/health` polled lazily; server unreachable → input replaced by hint:
  "Start the download server: `bun run download-server`"
- `YTDLP_NOT_FOUND` → error row with `brew install yt-dlp` instructions

## Feature 2 — Template system

**A template is a serialized project snapshot with media references replaced by slot
placeholders.** Chosen over (a) porting autoclipper's canvas+layers JSON (a second, poorer
representation; cannot express effects/masks/animations; templates couldn't be authored by
editing) and (b) command-script replay (fragile round-trip, couples to command internals).

### Format (`src/templates/types.ts`)
```ts
interface TTemplate {
  id: string;            // "builtin-*" for shipped templates
  name: string;
  thumbnail?: string;    // data URL
  settings: TProjectSettings;      // canvas size, fps, background
  scenes: SerializedScene[];       // same shape storage service writes
  slots: TemplateSlot[];           // v1: exactly one, kind "video"
  version: number;
  builtin?: boolean;
  createdAt: string;
}
interface TemplateSlot {
  id: string;            // referenced from elements as mediaId `slot:<id>`
  kind: "video";
  sourceWidth: number; sourceHeight: number; sourceDuration: number;
}
```
`slots` is an array so multi-slot becomes a data change later, not a schema break.

### Save (`src/templates/serialize.ts`)
`createTemplateFromProject({ project, mediaAssets })`:
1. Serialize scenes the way `storageService.saveProject` does (shared helper extracted or
   re-implemented as pure function; audio buffers stripped).
2. Main slot = the media referenced by the **first video element on the main track**
   (`SceneTracks.main`). Slot records that asset's width/height/duration.
3. Every element (any track/scene) whose `mediaId` equals that asset id → `mediaId: "slot:main"`.
4. Elements referencing **other** media assets are **dropped**; the count is returned so the
   UI can toast "N elements referencing other media were excluded". Library-sound audio
   elements (`sourceType: "library"`) have no mediaId and are kept verbatim.
5. Text/graphic/sticker/effect elements copied verbatim (params, effects, animations intact).
6. Thumbnail = project thumbnail.

### Apply (`src/templates/apply.ts`)
`buildProjectFromTemplate({ template, mediaAssetId, media: {width,height,duration,title}, projectName })`
→ `TProject` (pure; caller persists). Steps:
- Regenerate all scene/track/element ids.
- Slot elements: `mediaId` → the new asset id; **duration-mismatch policy = fill the slot**:
  `duration = media.duration`, `trimStart = trimEnd = 0`, `sourceDuration = media.duration`,
  `startTime` preserved. Overlays keep absolute times; user trims. No anchoring in v1.
- **Fit policy (cover)**: pure fn `coverScaleAdjust({ sourceWidth, sourceHeight, scaleX, scaleY, newWidth, newHeight })`.
  The old element occupied an on-canvas box of `(sourceWidth·scaleX, sourceHeight·scaleY)`.
  The new media gets the single uniform scale that covers that box:
  `t = max(sourceWidth·scaleX / newWidth, sourceHeight·scaleY / newHeight)`; both
  `transform.scaleX` and `transform.scaleY` are set to `t`. Position is unchanged.
- **`{title}` substitution** in every text element's `content` param; editable after apply.
- Project settings copied from template.

Applying **always requires a media source** (library pick or fresh download). Empty-template
projects are out of scope for v1 (would need placeholder rendering in preview).

### Storage (`src/templates/storage.ts`)
`IndexedDBAdapter<TTemplate>` on db `video-editor-templates`, store `templates`. List merges
built-ins (TS constants, not stored) + user templates. Delete allowed for user templates only.

### Built-ins (`src/templates/builtin/`)
Adapted by hand from autoclipper `podcast.json` / `minimal.json`, 1080×1920:
- **Podcast**: cover-fit full-bleed video slot, dark lower-third rectangle (graphic element),
  centered white `{title}` text over it.
- **Minimal**: black background, contained video band mid-frame, `{title}` header text.

### UI
- New `templates` tab in `assets-panel-store.tsx` `TAB_KEYS` + view
  `components/editor/panels/assets/views/templates.tsx`: card grid (thumbnail + name),
  "Save current project as template" button, card context menu.
- Apply dialog: choose media from current library **or** paste URL (download path).
- **One-click flow**: template card → "New project from URL…" → paste URL → download runs →
  on completion: media saved into a fresh project built from the template, `{title}` filled,
  navigate to `/editor/<id>`. Uses `storageService.saveProject` + `saveMediaAsset` directly;
  no EditorCore needed pre-navigation.

## Testing (bun:test, existing `__tests__` conventions)
- progress parser: `[download]` lines, garbage, 100%, non-progress lines
- serialize → apply round trip on a fixture project (slot rewiring, verbatim overlay copy,
  dropped-foreign-media count)
- cover-fit rescale math
- `{title}` substitution (only in `content`, multiple occurrences, absent placeholder)
- duration fill policy
- UI flows verified live against `next dev` + running download server.

## Build order
download server → download UI → template save → template apply → built-ins + panel →
one-click flow → live verification.
