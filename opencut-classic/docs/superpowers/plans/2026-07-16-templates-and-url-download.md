# Templates + URL Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** yt-dlp URL download into the media library via a local Bun companion server, plus a native template system (save project as template with one video slot, apply to new media, one-click download-into-template).

**Architecture:** Companion server = single Bun script speaking a tiny JSON job API on :8765; browser client polls and feeds the finished file through the existing `processMediaAssets` → `MediaManager` path. Templates = serialized project scenes with `mediaId` rewritten to `slot:main`; apply is a pure function producing a `TProject` persisted through `storageService`.

**Tech Stack:** Bun (server + `bun:test`), Next.js 16 app in `apps/web`, existing EditorCore managers, IndexedDBAdapter/OPFSAdapter.

## Global Constraints

- All new web code lives under `apps/web/src`; server under `apps/web/scripts`.
- Follow repo style: tabs, named-object args (`fn({ a, b })`), `@/` imports, biome/eslint clean.
- `MediaTime` values are integer ticks; construct only via `mediaTimeFromSeconds`/`roundMediaTime` from `@/wasm`.
- Element geometry: rendered size = `source × min(canvasW/sourceW, canvasH/sourceH) × transform.scale`, centered at `canvas/2 + transform.position` (see `src/preview/element-bounds.ts:45`). All fit math must use this model.
- Templates v1: exactly one slot, `kind: "video"`. `slots` stays an array.
- Commit after every green test cycle.

---

### Task 1: Progress parser + download server

**Files:**
- Create: `apps/web/scripts/download/parse.ts`
- Create: `apps/web/scripts/download/__tests__/parse.test.ts`
- Create: `apps/web/scripts/download-server.ts`
- Modify: `apps/web/package.json` (add script `"download-server": "bun scripts/download-server.ts"`)

**Interfaces:**
- Produces `parseProgressLine({ line }): { percent: number } | null`
- Produces HTTP API: `GET /health` → `{ ok: true, ytdlp: boolean }`; `POST /jobs {url}` → `{ id }` (400 on non-http(s)); `GET /jobs/:id` → `{ status, percent, title, error?, errorCode? }` with status `starting|downloading|processing|done|error`, errorCode `YTDLP_NOT_FOUND` when binary missing; `GET /jobs/:id/file` → `video/mp4` bytes. CORS: `Access-Control-Allow-Origin` echoed for `http://localhost:*` / `http://127.0.0.1:*` origins only.

- [ ] Write failing tests for `parseProgressLine`:

```ts
import { describe, expect, test } from "bun:test";
import { parseProgressLine } from "../parse";

describe("parseProgressLine", () => {
	test("parses a standard download line", () => {
		expect(
			parseProgressLine({
				line: "[download]  42.3% of 10.00MiB at 2.00MiB/s ETA 00:03",
			}),
		).toEqual({ percent: 42.3 });
	});
	test("parses 100%", () => {
		expect(
			parseProgressLine({ line: "[download] 100% of 10.00MiB in 00:05" }),
		).toEqual({ percent: 100 });
	});
	test("ignores non-progress lines", () => {
		expect(parseProgressLine({ line: "[merger] Merging formats" })).toBeNull();
		expect(parseProgressLine({ line: "" })).toBeNull();
		expect(
			parseProgressLine({ line: "[download] Destination: /tmp/x.mp4" }),
		).toBeNull();
	});
});
```

- [ ] Run `bun test scripts/download/__tests__/parse.test.ts` → FAIL (module missing)
- [ ] Implement `parse.ts`: regex `/\[download\]\s+([\d.]+)%/`, return `{ percent: Number(m[1]) }` or null. Run tests → PASS.
- [ ] Implement `download-server.ts`: in-memory `Map<string, Job>`; `Bun.spawn` yt-dlp with `--format bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best --merge-output-format mp4 --newline --output <tmpdir>/opencut-downloads/<id>.mp4 <url>`; stream stdout lines through `parseProgressLine`; title fetched concurrently via `--skip-download --print title`; ENOENT → `errorCode: "YTDLP_NOT_FOUND"`; nonzero exit → last 20 output lines as `error`. `crypto.randomUUID()` ids.
- [ ] Smoke test manually: start server, `curl /health`, POST a real URL, poll, fetch file. Commit.

### Task 2: Web download client + hook

**Files:**
- Create: `apps/web/src/media/download/client.ts`
- Create: `apps/web/src/media/download/use-download.ts`

**Interfaces:**
- `client.ts` exports `DOWNLOAD_SERVER_URL` (`http://localhost:8765`), `checkHealth(): Promise<{ok:boolean; ytdlp:boolean} | null>` (null = unreachable, 1.5s timeout), `startJob({url})`, `getJob({id})`, `fetchJobFile({id}): Promise<Blob>`.
- `use-download.ts` exports `useDownload()` → `{ jobs: DownloadJobView[], serverStatus: "unknown"|"offline"|"ready"|"no-ytdlp", start(url), refreshHealth() }`. On job completion: blob → `File` named `<title || "download">.mp4` → `processMediaAssets({files})` (from `@/media/processing`) → `editor.media.addMediaAsset({projectId, asset})` using `useEditor` + active project id. Poll interval 500ms, cleared on done/error/unmount.

- [ ] Implement both modules following the shapes above (client is fetch wrappers with narrow types; hook holds jobs in `useState`, polls with `setInterval`).
- [ ] Typecheck (`bunx tsc --noEmit` scoped via editor) + lint. Commit.

### Task 3: Media panel download UI

**Files:**
- Create: `apps/web/src/components/editor/panels/assets/views/download-section.tsx`
- Modify: `apps/web/src/components/editor/panels/assets/views/assets.tsx` (render `<DownloadSection />` above the media grid)

**Interfaces:** consumes `useDownload()` only.

- [ ] Build `DownloadSection`: URL `Input` + `Button` ("Download"); when `serverStatus === "offline"` show muted hint `Start the download server: bun run download-server` (retry button → `refreshHealth`); `no-ytdlp` → hint `brew install yt-dlp`; job rows show title/URL, percent `Progress` bar, error text in destructive color. Use existing ui components (`@/components/ui/*`), match panel styling.
- [ ] Verify in `next dev` with server running: paste YouTube URL, watch progress, item appears in media grid with real title, survives reload (OPFS). Commit.

### Task 4: Template types, serialize (save) + storage

**Files:**
- Create: `apps/web/src/templates/types.ts`, `apps/web/src/templates/serialize.ts`, `apps/web/src/templates/storage.ts`
- Create: `apps/web/src/templates/__tests__/serialize.test.ts`, `apps/web/src/templates/__tests__/fixtures.ts`

**Interfaces:**
- `types.ts`: `SLOT_MEDIA_PREFIX = "slot:"`; `TemplateSlot { id; kind: "video"; sourceWidth; sourceHeight; sourceDuration: number /* seconds */ }`; `TTemplate { id; name; thumbnail?; settings: TProjectSettings; scenes: SerializedScene[]; slots: TemplateSlot[]; version: 1; builtin?: boolean; createdAt: string }`.
- `serialize.ts`: `createTemplateFromProject({ project, mediaAssets, name }): { template: TTemplate; excludedElementCount: number } | { error: "NO_MAIN_VIDEO" }`.
- `storage.ts`: `templateStorage.list(): Promise<TTemplate[]>` (built-ins first), `save({template})`, `remove({id})` (rejects builtin ids), `get({id})` (checks built-ins too). IndexedDBAdapter db `video-editor-templates` store `templates`.

**Slot extraction rules (test each):**
1. Main-slot media = `mediaId` of first element on `scenes[main].tracks.main`. No main video element → `{error:"NO_MAIN_VIDEO"}`.
2. Every element in any scene/track with that `mediaId` → `mediaId: "slot:main"`; ids of all elements preserved otherwise verbatim (params, effects, animations).
3. Elements with a *different* `mediaId` are dropped and counted (`excludedElementCount`); tracks keep remaining elements.
4. Audio elements with `sourceType: "library"` kept verbatim.
5. Audio buffers stripped (same as `storageService.saveProject`); Dates → ISO strings.
6. Slot records the main asset's `width/height/duration` from `mediaAssets`.

- [ ] Write fixture builder (`fixtures.ts`): tiny `TProject` with main video element (mediaId "m1"), overlay text `{title}` element, overlay image (mediaId "m2"), graphic rectangle; `mediaAssets` entries for m1 (1920×1080, 45s).
- [ ] Write failing tests for rules 1–6 → run → FAIL → implement `serialize.ts` → PASS → commit.
- [ ] Implement `storage.ts` (no unit tests — thin adapter glue, same pattern as saved-sounds). Commit.

### Task 5: Template apply

**Files:**
- Create: `apps/web/src/templates/apply.ts`, `apps/web/src/templates/fit.ts`
- Create: `apps/web/src/templates/__tests__/fit.test.ts`, `apps/web/src/templates/__tests__/apply.test.ts`

**Interfaces:**
- `fit.ts`: `coverScaleAdjust({ canvasWidth, canvasHeight, sourceWidth, sourceHeight, scaleX, scaleY, newWidth, newHeight }): { scaleX; scaleY }` — old box = `source × min(canvas/source) × scale`; returns uniform `t = max(boxW / (newW × newContain), boxH / (newH × newContain))` where `newContain = min(canvasW/newW, canvasH/newH)`.
- `apply.ts`: `buildProjectFromTemplate({ template, projectName, mediaAssetId, media: { width; height; duration /* seconds */; title } }): TProject`.

**Apply rules (test each):**
1. All scene/track/element ids regenerated (no id collision with template), `metadata.id` fresh UUID, settings copied.
2. Slot elements: `mediaId` = `mediaAssetId`; `duration = sourceDuration = mediaTimeFromSeconds(media.duration)`; `trimStart = trimEnd = ZERO`; `startTime` preserved.
3. Slot elements get cover-adjusted `transform.scaleX/scaleY`; same-aspect media keeps original scales (within float epsilon).
4. Non-slot elements byte-identical apart from new ids (params, timing untouched).
5. `{title}` replaced in every text `params.content` (all occurrences); no-op when absent; other params untouched.
6. `fit.test.ts` cases: same aspect → unchanged scale; 16:9 slot ← 9:16 media on 9:16 canvas → covers old box; scale 0.5 slot honored.

- [ ] Failing tests for fit → implement → PASS → commit.
- [ ] Failing tests for apply (round-trip: fixture project → `createTemplateFromProject` → `buildProjectFromTemplate` with new media → assert rules) → implement → PASS → commit.

### Task 6: Built-in templates + Templates panel tab

**Files:**
- Create: `apps/web/src/templates/builtin/podcast.ts`, `minimal.ts`, `index.ts`
- Create: `apps/web/src/components/editor/panels/assets/views/templates.tsx`
- Modify: `apps/web/src/components/editor/panels/assets/assets-panel-store.tsx` (add `"templates"` to `TAB_KEYS` + `tabs` entry, LayoutIcon-style hugeicon)
- Modify: `apps/web/src/components/editor/panels/assets/views/base-panel.tsx` or tab-switch site in `index.tsx` (render templates view)

**Built-in geometry (1080×1920 canvas, slot source 1920×1080@45s placeholder):**
- Podcast: slot video cover-full-bleed (scale via `coverScaleAdjust` semantics baked in: scaleX=scaleY such that 1920×1080 covers canvas → t = 1920/608? compute: contain of 1920×1080 in 1080×1920 → min(0.5625, 1.777)=0.5625 → base 1080×607.5 → cover needs ×(1920/607.5)=3.1605 → scale 3.1605); rectangle graphic lower-third: 512-source, contain base 1080×1080 → scaleY 520/1080=0.4815, scaleX 1.0, position {x:0, y:700}; text `{title}` fontSize 68, color #ffffff, position {x:0,y:520}, duration = slot duration.
- Minimal: background rectangle full-canvas (scaleX 1.0 scaleY 1920/1080=1.7778, fill #000000), video band contain (scale 1.0, position {x:0,y:0}), `{title}` fontSize 60 at position {x:0,y:-760}.
- [ ] Author built-ins as `TTemplate` constants; register in `templateStorage.list`.
- [ ] Panel view: card grid (name + thumbnail or placeholder), "Save current project as template" button (prompt name → `createTemplateFromProject` with live project + assets → `templateStorage.save` → toast incl. excluded count), context menu: Apply with media picker (select from current project's video assets), Delete (user templates), "New project from URL…".
- [ ] Verify tab renders, save-as-template works on a hand-built project. Commit.

### Task 7: One-click flow + template project creation

**Files:**
- Create: `apps/web/src/templates/create-project.ts`
- Create: `apps/web/src/components/editor/panels/assets/views/template-url-dialog.tsx`

**Interfaces:**
- `create-project.ts`: `createProjectFromTemplate({ template, file, title, media: {width;height;duration} }): Promise<string /* projectId */>` — builds `MediaAsset` (id UUID, thumbnail via `processMediaAssets`-equivalent path: reuse `processMediaAssets` then override), `buildProjectFromTemplate`, `storageService.saveProject` + `saveMediaAsset`, returns id for `router.push("/editor/" + id)`.
- Dialog: URL input → `useDownload`-style job (reuse client), progress inline, on done → `createProjectFromTemplate` → navigate.

- [ ] Implement + verify end-to-end live: template card → URL → new project opens with video in slot, `{title}` filled. Commit.

### Task 8: Verification sweep

- [ ] `bun test` (all new suites green), lint/typecheck clean.
- [ ] Live checks: download-into-library; save-as-template excluded-count toast; apply built-in Podcast via download; reload persistence of template + project.
- [ ] Update README-adjacent docs: short section in `docs/` or root README about `bun run download-server` + yt-dlp prerequisite.

## Self-review notes
- Spec coverage: F1 server/client/UI = Tasks 1–3; F2 format/save/storage = 4; apply/fit/title = 5; built-ins/panel = 6; killer flow = 7; testing = throughout + 8. Empty-template apply explicitly out (spec).
- Type consistency: slot marker `slot:main` used in Tasks 4–5; `media.duration` in seconds converted at apply boundary only.
