# Color eyedropper + recent colors — design

**Date:** 2026-07-17
**Status:** Approved, pending implementation plan

## Goal

Make the color eyedropper and a shared "recent colors" list available across every
color picker surface in the editor: text, stroke, shape, and gradient/background.

## Key finding: one shared component

Every color picker in the app renders the same component,
`apps/web/src/components/ui/color-picker.tsx`:

- Text / stroke / shape params render `<ColorPicker>` via
  `apps/web/src/components/editor/panels/properties/components/property-param-field.tsx`
  (the `param.type === "color"` branch).
- Background / gradient settings render `<ColorPickerContent>` directly in
  `apps/web/src/components/editor/panels/assets/views/settings/background.tsx`.

So one change to `ColorPickerContent` lands on all four surfaces at once. There is no
separate per-gradient-stop color picker — gradients are preset swatches; the only
editable color surface there is the custom background color, which already uses
`ColorPickerContent`.

### Eyedropper status

The eyedropper is **already implemented** in `ColorPickerContent`
(`handleEyeDropper`, gated on `"EyeDropper" in window`, wired to `onChange` +
`onChangeEnd`). It is therefore already reachable on all four surfaces. No code change
is required beyond verifying it renders in the running app. The `EyeDropper` type lives
in `apps/web/src/types/eyedropper.d.ts`.

## Design

### 1. New store — `recent-colors-store.ts`

Location: `apps/web/src/components/ui/recent-colors-store.ts`.

Structure copied from `apps/web/src/timeline/components/graph-editor/custom-presets-store.ts`:
`useSyncExternalStore` + `localStorage` + cross-tab `storage`-event sync + a cached
snapshot invalidated on `notify()`.

- **Storage key:** `"recent-colors"`.
- **Shape:** `string[]` of hex values **without** a leading `#`, stored lowercase. A
  value may be 6 digits (`"ff8800"`) or 8 digits with alpha (`"ff8800cc"`).
- **Capacity:** 12 (constant `MAX_RECENT_COLORS = 12`).
- **`useRecentColors(): string[]`** — snapshot hook; returns `[]` from
  `getServerSnapshot`.
- **`recordRecentColor(hex: string): void`** — normalize (strip leading `#`,
  lowercase); ignore empty/invalid; dedupe by exact normalized hex (including alpha) by
  moving an existing entry to the front; cap the list at 12; write + notify.
- **Validation guard** (`isValidColorArray`) mirroring the presets store: array of
  strings only; corrupt/invalid `localStorage` silently resets to `[]` inside a
  `try/catch`.

### 2. Recording trigger — commit only

A color is recorded only when a change is **committed**, never during live drag/preview.
`onChange` (preview) is untouched. Recording lives entirely inside `color-picker.tsx`,
in exactly two spots — no consumer call site changes:

1. **`ColorPickerContent`** — internally call `recordRecentColor` every time it fires
   `onChangeEnd`. Because every surface (properties text/stroke/shape, bookmarks, masks,
   and background) funnels its commits through `ColorPickerContent`'s `onChangeEnd`, this
   one spot covers drag-end, eyedropper pick, popover hex-input Enter/blur, paste, and
   swatch clicks for all of them — including the background settings consumer.
2. **Outer `ColorPicker`** — its inline hex input commits directly (not through
   `ColorPickerContent`), so its commit handler also calls `recordRecentColor`.

Net: consumers (`property-param-field.tsx`, `background.tsx`, bookmarks, masks) are
unchanged for recording.

### 3. UI — swatch row in `ColorPickerContent`

Add a row at the bottom of the popover body (below the format-select + hex-input row):

- Renders `useRecentColors()`, most-recent-first, up to 12 swatches.
- Each swatch is a `<button type="button">` with the shared `CHECKERBOARD_STYLE`
  underlay (so alpha reads correctly) and a color overlay `#${hex}`; `title={hex}` for
  hover. Reuse the existing swatch visual language from the trigger button.
- Click → `onChange(hex)` **and** `onChangeEnd(hex)` — applies immediately and, via the
  commit path, re-records so the clicked color moves to the front.
- **Empty state:** when the list is empty, render nothing (no row, no placeholder).
- Layout: a wrapping/`grid` flex row of small rounded swatches consistent with the
  popover's existing spacing (`px-2`, `gap`).

### 4. Remove dead UI

The header `Select` with `Custom` / `Saved` items is wired to nothing. Remove it (and
its now-unused `Select*` imports if they become unused). We are not building a named
saved-palette feature.

## Files touched

- **New:** `apps/web/src/components/ui/recent-colors-store.ts`
- **Edit:** `apps/web/src/components/ui/color-picker.tsx` — record on commit (both
  paths), swatch row, remove the dead Custom/Saved select.
- No change required at consumer call sites for recording. `background.tsx` unchanged
  unless a lint import cleanup is needed.

No storage schema / migration work (global `localStorage`, not per-project).

## Testing

- Unit test for `recent-colors-store.ts`: `recordRecentColor` normalizes (strips `#`,
  lowercases), dedupes by exact hex (moves to front, no duplicate), caps at 12
  (evicts oldest), and ignores empty/invalid input. Reset `localStorage` between cases.
- Manual/preview verification: eyedropper button present and functional on a text
  color, a shape stroke/fill, and the background custom color; picking colors populates
  the swatch row; clicking a swatch applies it and moves it to the front; the row
  persists across a reload.

## Out of scope (YAGNI)

- Named/saved palettes, palette import/export.
- Per-project color history.
- Reordering or manual pinning/removal of recent swatches.
- Eyedropper polyfill for unsupported browsers (button stays hidden, as today).
