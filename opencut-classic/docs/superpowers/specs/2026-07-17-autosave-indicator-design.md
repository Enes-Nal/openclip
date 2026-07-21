# Autosave status + "Saved" indicator — Design

**Date:** 2026-07-17
**Status:** Approved (design)

## Goal

Make the editor's already-working local-first autosave *visible and trustworthy*, so users trust IndexedDB/OPFS persistence instead of fearing lost work. Close the current silent-failure gap where a failed save (e.g. quota exceeded) disappears unnoticed.

## Background: what already exists

- `SaveManager` (`apps/web/src/core/managers/save-manager.ts`) already performs debounced autosave (800 ms), dirty tracking, `pause`/`resume`, and `flush`.
- It is wired into `EditorCore` as `editor.save` and started in `core/index.ts`.
- `EditorRuntimeBindings` already guards `beforeunload` via `editor.save.getIsDirty()`.

## What is missing (the actual work)

1. **No observable status.** `SaveManager` has no `subscribe`/`notify`, and `useEditor`'s `subscribeAll` does not listen to it — so no UI can react to save state.
2. **No error handling.** `saveNow()` wraps the write in `try/finally` with no `catch`; a thrown save (quota/IndexedDB failure) is swallowed silently. This is the real "lost work" risk, currently invisible.
3. **No indicator UI.** The header nav (`editor-header.tsx`) has Feedback/Export/Theme only.

## Design

### 1. `SaveManager` — expose status + handle errors

File: `apps/web/src/core/managers/save-manager.ts`

- **Observability:** add `private listeners = new Set<() => void>()`, a `subscribe(listener: () => void): () => void` method, and a private `notify()` — matching the pattern in `timeline-manager.ts` / `scenes-manager.ts`.
- **`getStatus(): "saving" | "saved" | "error"`** — a primitive so the `useEditor` array selector stays shallow-equal stable. Mapping:
  - `error` if the last save attempt failed and has not since succeeded.
  - `saving` if a save is in flight **or** there is a pending (dirty) change — so the moment the user edits, they see activity being captured.
  - `saved` otherwise (initial state after load counts as `saved`).
- **`getLastSavedAt(): number | null`** — set to `Date.now()` on each successful save; `null` until the first successful save. (Browser runtime — `Date.now()` is fine here; the no-`Date.now()` restriction only applies to Workflow scripts.)
- **Error handling in `saveNow()`:** wrap `saveCurrentProject()` in `try/catch/finally`.
  - On success: clear any error, set `lastSavedAt`, `notify()`.
  - On failure: record the error, keep `hasPendingSave = true` (so a later edit/retry re-attempts), fire a single `toast.error` (dedupe so repeated failures don't spam), `notify()`. Do **not** re-throw. Reuse `storageService.isQuotaExceededError({ error })` to show the "Not enough browser storage" message, matching `media-manager.ts`; fall back to a generic "Couldn't save your changes" otherwise. (`core/` already imports `toast` from sonner in `project-manager`/`media-manager`, so this stays consistent with the codebase.)
- **`retry(): void`** — clears the error flag and calls `queueSave()`/`markDirty({ force: true })` to re-attempt immediately. Bound to the indicator's Retry button.
- `notify()` fires on every status transition: dirty→saving, saving→saved, saving→error, retry.

State fields to add: `private lastError: unknown = null`, `private lastSavedAt: number | null = null`.

### 2. Wire reactivity

File: `apps/web/src/editor/use-editor.ts`

Add `editor.save.subscribe(onChange)` to the `subscribeAll` unsubscribers array so components using `useEditor` re-render on save-state changes.

### 3. `SaveIndicator` component + placement

File: `apps/web/src/components/editor/editor-header.tsx` (new `SaveIndicator` component, placed right after `<EditableProjectName />` in the left `div` group — the natural document-status location).

- Selector: `const [status, lastSavedAt] = useEditor((e) => [e.save.getStatus(), e.save.getLastSavedAt()] as const)`. Array selector → element-wise `Object.is` shallow-equal, so stable.
- Render by status:
  - **saving** → spinner icon + "Saving…"
  - **saved** → check icon + "Saved"; once `lastSavedAt` is older than ~a few seconds, show relative time "Saved 2m ago". A component-local `setInterval` (~30 s) re-renders so the relative time stays current; interval cleared on unmount.
  - **error** → red alert icon + "Save failed" and an inline **Retry** button calling `editor.save.retry()`.
- Styling: muted, small (`text-xs`/`text-muted-foreground`), consistent with header. Error state uses `text-destructive`.
- Relative-time formatting: a small local helper ("just now", "Ns ago", "Nm ago", "Nh ago"); no new dependency.

## Testing

- **Unit (`bun test`, with the wasm mock preload per workspace gotcha):** `SaveManager` is pure logic. Test:
  - dirty → `getStatus()` returns `saving`; after save resolves → `saved` and `lastSavedAt` set.
  - save rejects → status `error`, error retained, toast fired once, pending flag kept.
  - `retry()` → clears error, re-attempts, → `saved` on success.
  - `subscribe`/`notify` fires listeners on each transition; unsubscribe stops them.
  - Use a fake `editor` with a stubbed `project.saveCurrentProject` (resolve/reject) plus the guards (`getActive`, `getIsLoading`, `getMigrationState`).
- **Manual verification** in the running editor: edit → "Saving…" → "Saved"; wait → "Saved Nm ago"; simulate a save failure → "Save failed" + working Retry.

## Scope guard (YAGNI)

Out of scope: auto-retry/backoff strategies, per-field/partial saves, cloud sync, save history/versions, configurable debounce UI. This change is purely: expose status → indicator UI → surface failures.

## Files touched

- `apps/web/src/core/managers/save-manager.ts` (status, errors, subscribe, retry)
- `apps/web/src/editor/use-editor.ts` (subscribe wiring)
- `apps/web/src/components/editor/editor-header.tsx` (SaveIndicator)
- `apps/web/src/core/managers/save-manager.test.ts` (new — unit tests)
