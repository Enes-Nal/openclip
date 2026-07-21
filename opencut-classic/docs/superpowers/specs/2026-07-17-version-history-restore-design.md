# Version History / Restore — Design

**Date:** 2026-07-17
**Status:** Approved, pending implementation plan

## Problem

The editor autosaves the current project, but every save **overwrites** a single
IndexedDB record — no prior state is retained. Users have no way to recover an
earlier version of a timeline after an unwanted edit. We want automatic,
time-based version history with a non-destructive restore.

Note: the original framing ("`save-manager` already keeps snapshots; this is
mostly UI") was inaccurate. `SaveManager`
(`apps/web/src/core/managers/save-manager.ts`) is a debounced autosave that
calls `saveCurrentProject()` → `storageService.saveProject()`, which writes the
same key each time. There is no snapshot retention today. This design adds the
snapshot store, the retention/pruning policy, and the UI.

## Decisions (from brainstorming)

- **Trigger:** automatic, time-based (not manual checkpoints).
- **Cadence & retention (Light):** at most one snapshot per ~2 min of active
  editing, and only when the project actually changed; keep the last ~20
  snapshots, thin older ones (hourly → daily).
- **Restore behavior:** snapshot-then-restore — auto-save a snapshot of the
  current state *before* loading the older version, so restore is fully
  non-destructive.
- **UI placement:** a "Version history" item in the existing header project
  dropdown, opening a dialog (mirrors the Rename/Delete/Shortcuts dialogs).

## Architecture

### Why snapshots are cheap

A project serializes to a compact JSON doc (`SerializedProject` in
`apps/web/src/services/storage/service.ts` — scenes/tracks/settings). Media
files live separately in OPFS and are referenced by id, so a snapshot stores
only the lightweight JSON, never the underlying video/audio bytes. A restored
timeline simply re-references the same immutable OPFS assets.

### 1. Storage layer (new, isolated)

Each `IndexedDBAdapter` opens its **own database** (distinct `dbName`, one object
store keyed by `id`). New snapshot stores are therefore fully isolated from the
existing `projects` / media databases and require **no version bump or migration**
of existing stores. The store is created lazily via the adapter's
`onupgradeneeded` on first open.

Mirror the existing media metadata/asset split so listing stays cheap:

- **`video-editor-snapshot-meta`** (store `snapshot-meta`) — one small record per
  snapshot:
  ```ts
  type SnapshotMeta = {
    id: string;          // snapshot id (uuid), keyPath
    projectId: string;
    createdAt: string;   // ISO
    reason: "auto" | "before-restore";
    label?: string;      // e.g. "Before restore"
    byteSize: number;    // size of the serialized body, for display/debugging
  };
  ```
  The history dialog reads only this store (`getAll` → filter by `projectId`),
  so it never loads full project bodies.

- **`video-editor-snapshot-body`** (store `snapshot-body`) — keyed by the same
  `id`:
  ```ts
  type SnapshotBody = {
    id: string;                 // same as meta id, keyPath
    project: SerializedProject; // full serialized project JSON
  };
  ```
  Loaded only when restoring a specific version.

New `StorageService` methods:

- `saveSnapshot({ meta, project })` — write body then meta (body first so a
  meta record never dangles without a body).
- `loadSnapshotBody({ id })` → `SerializedProject | null`.
- `loadSnapshotsMetadata({ projectId })` → `SnapshotMeta[]` (unsorted; manager
  sorts).
- `deleteSnapshot({ id })` — delete meta + body.
- `deleteProjectSnapshots({ projectId })` — bulk cleanup, called from the
  existing project-delete path so snapshots don't leak when a project is deleted.

`StorageConfig` gains `snapshotMetaDb` and `snapshotBodyDb` names.

### 2. `SnapshotManager` (new core manager)

`apps/web/src/core/managers/snapshot-manager.ts`, constructed and registered on
`EditorCore` alongside the other managers, exposed as `editor.snapshots`.

Config (constants, easy to tune): `intervalMs = 2 * 60 * 1000`, `keepRecent = 20`.

State: `lastSnapshotAt: number | null` (per active project).

Methods / behavior:

- **`onProjectSaved()`** — called from `ProjectManager.saveCurrentProject()`
  after a change is persisted. Because autosave only runs when the project is
  dirty, this already means "something changed." Applies the interval gate: if
  `now - lastSnapshotAt >= intervalMs` (or no prior snapshot for this project),
  call `createSnapshot({ reason: "auto" })`.
- **`createSnapshot({ reason, label? })`** — serialize the active project (reuse
  the same serialization the storage layer produces for `saveProject`), write
  via `storageService.saveSnapshot`, update `lastSnapshotAt`, then `prune`.
  Returns the new snapshot id.
- **`prune(projectId)`** — load metadata for the project, keep the newest
  `keepRecent` verbatim; among older ones, thin to at most one per **hour** for
  the past day and one per **day** beyond that. Delete meta + body for every
  dropped snapshot. `before-restore` snapshots are treated the same as `auto`
  for pruning (kept if recent, thinned when old).
- **`restore(snapshotId)`** — snapshot-then-restore:
  1. `createSnapshot({ reason: "before-restore", label: "Before restore" })` of
     current state.
  2. `loadSnapshotBody({ id: snapshotId })`.
  3. Hand the body to `ProjectManager` to load into the editor via the existing
     load path (same deserialization as `loadProject`).
  4. Mark the project dirty so autosave persists the restored state.
- **`listSnapshots(projectId)`** → `SnapshotMeta[]`, newest first.

Reset `lastSnapshotAt` when the active project changes / editor tears down.

### 3. Wiring the trigger

In `ProjectManager.saveCurrentProject()`, after the successful
`storageService.saveProject` + `updateMetadata`, call
`this.editor.snapshots.onProjectSaved()` (guard for existence during teardown).
This is the single integration point into the existing autosave flow.

In the project-delete path, call `deleteProjectSnapshots({ projectId })`
alongside the existing media cleanup.

### 4. UI

- Add a **"Version history"** `DropdownMenuItem` to the project dropdown in
  `apps/web/src/components/editor/editor-header.tsx`, wired through the existing
  `openDialog` state machine (add a `"history"` case).
- New **`VersionHistoryDialog`** in `apps/web/src/project/components/`
  (beside `rename-project-dialog.tsx` / `delete-project-dialog.tsx`):
  - Loads `editor.snapshots.listSnapshots(activeProjectId)` on open.
  - Each row: relative time ("12 minutes ago"), absolute timestamp on hover, a
    small badge for `before-restore` entries, and a **Restore** button.
  - Restore shows a light confirm ("This replaces your current timeline. Your
    current state is saved first.") then calls `editor.snapshots.restore(id)`,
    closes the dialog, and lets the preview reflect the restored timeline.
  - Empty state when no snapshots exist yet.

### 5. Edge cases

- **Dangling media reference:** if a restored snapshot references a media asset
  the user deleted since, restore still succeeds; the missing clip renders empty
  (same behavior as any dangling reference today). Restore is never blocked on
  media availability.
- **Body without meta / meta without body:** write body before meta on save;
  on restore, a missing body is handled by surfacing an error toast and aborting
  (after the before-restore snapshot has already protected current state).
- **Active project change mid-session:** `lastSnapshotAt` is keyed to the active
  project so switching projects doesn't suppress the first snapshot of the new
  one.

## Testing

- **`SnapshotManager` unit tests** (bun test + `opencut-wasm` mock preload via
  `test-setup.ts`):
  - interval gating — a second `onProjectSaved()` within 2 min writes no new
    snapshot; after the interval it does.
  - prune/thinning — with >20 snapshots, only the newest 20 are kept verbatim
    and older ones are thinned to hourly/daily buckets.
  - restore writes a `before-restore` snapshot *before* loading the target body,
    and loads the target into the editor.
- **Storage snapshot CRUD tests** using the repo's existing IndexedDB test
  setup: save → loadMetadata → loadBody → delete, and `deleteProjectSnapshots`
  removes all of a project's meta + bodies.

## Out of scope (YAGNI)

- Manual / named checkpoints (auto-only for now).
- Cross-device sync.
- Diffing or preview-before-restore.
- Snapshotting media files (immutable OPFS assets, referenced by id).

## Files touched

- `apps/web/src/services/storage/service.ts` — snapshot store adapters + CRUD
  methods; `StorageConfig` names.
- `apps/web/src/services/storage/types.ts` — `SnapshotMeta`, `SnapshotBody`
  (alongside the existing `SerializedProject` definitions).
- `apps/web/src/core/managers/snapshot-manager.ts` — new manager.
- `apps/web/src/core/index.ts` — register `snapshots` on `EditorCore`.
- `apps/web/src/core/managers/project-manager.ts` — `onProjectSaved()` hook +
  `deleteProjectSnapshots` on delete.
- `apps/web/src/components/editor/editor-header.tsx` — menu item + dialog case.
- `apps/web/src/project/components/version-history-dialog.tsx` — new dialog.
- Test files alongside the manager and storage service.
