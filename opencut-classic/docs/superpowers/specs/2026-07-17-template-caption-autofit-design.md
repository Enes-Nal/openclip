# Template caption + auto-fit text + media-length stretch

**Date:** 2026-07-17
**Status:** Approved, ready for planning

## Goal

Make applying a template from a clip URL behave like the autoclipper project:

1. **Stretch to media length** — when the applied clip is (say) 30s, the watermark,
   caption, and other overlay elements last as long as the media, not the template's
   fixed authoring duration.
2. **Prompt for a caption** at apply-time and substitute the typed text into the
   template's title/caption text.
3. **Auto-wrap and auto-resize** that caption text based on its length and any emojis,
   so long captions wrap to multiple lines and shrink to fit their box.

This builds on the existing template system (`apps/web/src/templates/`) and the
URL-download apply dialog (`template-apply-dialog.tsx`), both already on branch
`feat/templates-and-url-download`.

## Background: what exists today

- `buildProjectFromTemplate` (`templates/apply.ts`) fills the video **slot** with the
  media (media duration + cover-scale), and replaces `{title}` in text elements with
  the media's title/filename. **Non-slot elements keep the template's fixed duration.**
- Text rendering (`text/primitives.ts` → `measureTextLayout`) already supports
  **word-wrapping** to a width via the `frameWidth` param (uncommitted WIP in the working
  tree — see "Pre-existing work" below). `fontSize` is manual and canvas-relative
  (rendered px = `fontSize × canvasHeight / FONT_SIZE_SCALE_REFERENCE`, ref = 90), and
  `frameWidth` uses the **same reference-unit convention**
  (wrap px = `frameWidth × canvasHeight / 90`). There is **no auto-shrink** — a long
  caption wraps but never reduces its font size to fit a box.

## Pre-existing work (uncommitted, build on it)

The working tree already contains a complete, tested text word-wrap feature that is **not
committed**. It is the user's intended WIP and this feature builds on top of it:

- `text/layout.ts` — `wrapTextToWidth({ ctx, text, maxWidth })` greedy word-wrap
  (explicit `\n` = hard breaks; a word wider than `maxWidth` gets its own line).
- `text/primitives.ts` — `TextLayoutParams.frameWidth`, `ResolvedTextLayout.frameWidthPx`;
  `measureTextLayout` wraps when `frameWidthPx > 0`, else splits on `\n`.
- `text/measure-element.ts` — `buildTextLayoutParamsFromElement` reads the `frameWidth`
  param (fallback `0`).
- `params/registry.ts` — `frameWidth` param ("Wrap Width", number, default 0).
- `preview/controllers/transform-handle-controller.ts` — dragging a text element's L/R
  edge sets `frameWidth` (reflow) instead of `transform.scaleX`.
- `preview/element-bounds.ts`, `preview/components/text-edit-overlay.tsx` — selection box
  hugs the frame; edit overlay uses `pre-wrap` at `frameWidthPx`.
- `text/__tests__/wrap.test.ts` — unit tests for wrap + `measureTextLayout` wrapping.

**Consequence for this spec:** wrapping is done. We do **not** add a separate wrap-width
param. We reuse `frameWidth` and add **auto-resize (shrink)** on top of it.
- `TemplateApplyDialog` downloads a URL (yt-dlp server) or picks a library asset, then
  calls `createProjectFromTemplateAsset/File`. There is no caption input; the caption is
  silently taken from the video title.
- The autoclipper reference (`autoclipper/text_renderer.py`) baked text into PNGs with
  `overflow_mode: wrap|truncate|shrink`, emoji-aware width measurement, and binary-search
  font shrinking. This editor renders text live on an HTML canvas instead.

## Decisions (locked with the user)

- **Auto-fit is a live feature**, not baked once — the renderer wraps + shrinks every
  frame, so editing the caption re-flows it.
- **Build on `frameWidth`** — reuse the existing (uncommitted) wrap feature as the
  wrap-width foundation; add auto-resize (shrink) on top. Do **not** introduce a parallel
  wrap-width param.
- **Keep the `frameWidth` WIP** — it is intended work. My commits must **not** bundle the
  user's WIP: stage explicit file paths for net-new files, and keep auto-resize logic in a
  **new file** so the touch to the WIP-modified `primitives.ts`/`measure-element.ts` is a
  few lines. At execution, confirm commit staging with the user for those shared files.
- **Caption replaces `{title}`, optional** — typed caption fills `{title}`; blank falls
  back to the video title (keeps existing behavior and templates working).
- **Native canvas emoji** — no Twemoji/EmojiPack image porting. The canvas draws emoji
  with the OS emoji font; wrapping/shrinking measures their real width via
  `ctx.measureText`.

## Design

### 1. Auto-resize (shrink) on top of `frameWidth`

Wrapping already works via `frameWidth`. Add **auto-resize** so a long wrapped caption
shrinks its font to fit a max height. New optional params, all defaulting off so existing
text (and the WIP wrap behavior) is unchanged:

| Param | Meaning |
|-------|---------|
| `autoResize.enabled: boolean` | Turn shrink on (default `false`). Requires `frameWidth > 0`. |
| `autoResize.maxHeight: number` | Max block height in **reference units** (same convention as `fontSize`/`frameWidth`: px = `maxHeight × canvasHeight / 90`). `0`/unset = no shrink. |
| `autoResize.minFontSize: number` | Shrink floor in reference units; the element's `fontSize` is the ceiling. |

New param convention chosen to match `frameWidth` (reference units), **not** a fraction of
canvas, so all three text sizing params share one mental model.

**New module `text/auto-resize.ts`** (keeps the touch to WIP-modified files tiny):

```
fitFontSize({ text, canvasHeight, ctx, maxHeightPx }): number
```

Binary-searches the font size in `[autoResize.minFontSize, text.fontSize]`. For each
candidate it re-wraps (via the same wrap path used by `measureTextLayout`) and computes the
block height (`lineCount × lineHeightPx` at that size); returns the **largest** size whose
block height ≤ `maxHeightPx`. If none fit, returns `minFontSize` (excess clips — autoclipper
behavior). Emoji width is counted natively by `ctx.measureText`, so emoji-heavy captions
wrap and shrink correctly.

**Integration** — `measureTextLayout` (`text/primitives.ts`), gated on
`autoResize.enabled && frameWidthPx > 0 && maxHeightPx > 0`: before building the final
layout, call `fitFontSize` to get the effective font size, then resolve/measure with that
size. ~5 added lines in `primitives.ts`; everything else (`fontString`, `lineMetrics`,
`block`, bounds, drawing, export, edit overlay) already derives from the resolved size, so
they follow automatically. When `autoResize.enabled` is `false`, behavior is identical to
the current WIP.

`fitFontSize` needs the canvas width to convert `frameWidth` → px — but that conversion is
already reference-unit based on `canvasHeight` (`frameWidthPx = frameWidth × canvasHeight /
90`), so **no new `canvasWidth` argument is needed anywhere**. `measureTextLayout` keeps its
current signature (`canvasHeight`, `ctx`).

**Blast radius**: minimal. `text/measure-element.ts` (`buildTextLayoutParamsFromElement`)
reads the three new params into `TextLayoutParams`. `params/registry.ts` registers them.
No changes needed to bounds/resolve/masks/edit-overlay — they consume the measured layout.

### 2. Stretch template elements to media duration

In `buildProjectFromTemplate` (`templates/apply.ts`):

- Compute `factor = slot.sourceDuration > 0 ? media.duration / slot.sourceDuration : 1`
  (both durations in **seconds**; `slot.sourceDuration` is stored in seconds by
  `serialize.ts`).
- **Slot video element**: unchanged special case — full media duration, zero trims,
  cover-scale, `startTime` preserved. (The video fills the slot; it already spans the
  whole media.)
- **Non-slot VISUAL elements** (`text`, `image`, `graphic`, `sticker`): scale `startTime`
  and `duration` by `factor` (round via the MediaTime helpers below). A full-length
  watermark authored at `0…slotDuration` becomes `0…mediaDuration`; a timed intro keeps
  its relative position and length.
- **Audio and effect elements**: left **verbatim**. Audio duration is bounded by its real
  source content — stretching a 30s music element to 480s would reference past the source
  end. (Looping/extending audio is a non-goal.)

Result: a 30s clip makes the watermark logo and the caption text 30s long, exactly the
ask; background music stays its real length.

**MediaTime math**: element timings are `MediaTime` values, not raw seconds. Scale by
converting through seconds with the `@/wasm` helpers `mediaTimeToSeconds({ time })` and
`mediaTimeFromSeconds({ seconds })`:
`scaled = mediaTimeFromSeconds({ seconds: mediaTimeToSeconds({ time }) * factor })`.
Both, plus `ZERO_MEDIA_TIME`, are exported from `@/wasm` (already imported in `apply.ts`).

### 3. Caption prompt at apply-time

- `TemplateApplyDialog` gains an optional multi-line **Caption** input, shown alongside
  the URL/asset pickers. The user sets the caption, then applies via URL or asset in one
  step.
- Thread the caption string through `createProjectFromTemplateAsset` /
  `createProjectFromTemplateFile` → `persistProjectFromTemplate` →
  `buildProjectFromTemplate`'s `media` info (a new `caption` field, distinct from
  `title`).
- Generalize `substituteTitle`: replace `{title}` with the caption when it is non-empty,
  otherwise with `media.title` (current behavior). Placeholder token stays `{title}`.

### 4. Built-in templates

Update `titleTextElement` in `templates/builtin/definitions.ts` to set:
- `frameWidth`: ~90% of canvas width in reference units. Canvas is 1080 wide, ref px =
  value × 1920/90, so `frameWidth = 0.9 × 1080 × 90 / 1920 ≈ 45.6` → round to `46`.
- `autoResize.enabled: true`
- `autoResize.maxHeight`: sized to the element's bar in reference units — larger for the
  Podcast lower-third, smaller for Minimal's top strip.
- `autoResize.minFontSize`: a floor at ~40% of the template `fontSize` (Podcast `fontSize`
  is `4` → floor `1.6`; Minimal `fontSize` is `3` → floor `1.2`).

So the shipped Podcast and Minimal templates demonstrate wrap+shrink out of the box.

## Testing

- **Auto-resize** (`text/__tests__/auto-resize.test.ts`, new): using the same deterministic
  fake ctx as `wrap.test.ts` (1 unit/char) — a caption that already fits keeps `fontSize`;
  a taller wrapped block shrinks until `lineCount × lineHeightPx ≤ maxHeightPx`; an
  impossible fit returns `minFontSize`. Assert `measureTextLayout` with
  `autoResize.enabled: false` is byte-identical to the current WIP wrap behavior (reuse
  cases from `wrap.test.ts`).
- **Apply** (`templates/__tests__/apply.test.ts`): non-slot elements stretched by
  `factor` (e.g. 30s media over a 10s slot → watermark duration ×3, start ×3); slot video
  still full media length; `{title}` → caption when provided; blank caption → media title
  fallback.
- **Serialize** (`templates/__tests__/serialize.test.ts`): `autoFit.*` params survive a
  round-trip.

## Files touched

New (clean, isolated commits):
- `text/auto-resize.ts` — `fitFontSize` binary-search shrink.
- `text/__tests__/auto-resize.test.ts` — shrink tests.

Modified — **not** overlapping the `frameWidth` WIP (safe to stage individually):
- `params/registry.ts` — register `autoResize.enabled/maxHeight/minFontSize`.
- `templates/apply.ts` — duration stretch + caption substitution + `caption` in media info.
- `templates/create-project.ts` + `template-apply-dialog.tsx` — caption input, threading.
- `templates/builtin/definitions.ts` — `frameWidth` + `autoResize.*` on the title element.
- `templates/__tests__/apply.test.ts`, `templates/__tests__/serialize.test.ts` — tests.

Modified — **overlaps the `frameWidth` WIP** (a few added lines each; confirm commit
staging with the user at execution):
- `text/primitives.ts` — call `fitFontSize` in `measureTextLayout` when shrink is enabled.
- `text/measure-element.ts` — read the three `autoResize.*` params.

## Non-goals

- Twemoji/EmojiPack image rendering (native canvas emoji only).
- A separate wrap-width param — reuse the existing `frameWidth`.
- `truncate` overflow mode (only wrap + shrink, matching the caption use case).
- Baking text at apply-time (auto-resize is live).
- Committing the pre-existing `frameWidth` WIP as part of this work.
