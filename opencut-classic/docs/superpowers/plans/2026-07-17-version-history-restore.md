# Version History / Restore Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add automatic, time-based version history with a non-destructive restore to the editor.

**Architecture:** New isolated IndexedDB snapshot stores (metadata + body, mirroring the media meta/asset split). A pure policy module decides when to snapshot and what to prune. A thin, dependency-injected `SnapshotManager` orchestrates policy + storage + editor, hooking into the existing autosave. UI is a header-menu dialog listing snapshots with a snapshot-then-restore action.

**Tech Stack:** Next.js 16, React, TypeScript, Bun (`bun test`), IndexedDB via the repo's `IndexedDBAdapter`, existing `EditorCore` manager singleton, Radix-based `Dialog`/`DropdownMenu` UI primitives.

## Global Constraints

- Work in `opencut-classic/apps/web`. All paths below are relative to that directory unless noted.
- Bun test suite: `bun test` (needs the `opencut-wasm` mock preload wired via `bunfig.toml` / `test-setup.ts` — already configured; do not touch).
- The repo has **no IndexedDB or DOM test harness** and no existing storage/manager unit tests. Automated tests in this plan cover **pure logic and dependency-injected orchestration only** (no real IndexedDB). Storage adapters and UI are verified by driving the running app in the browser preview (Task 6).
- Snapshots store only the serialized project JSON (`SerializedProject`), never media bytes — media lives in OPFS, referenced by id.
- IDs: use `generateUUID` from `@/utils/id` (do not use `crypto.randomUUID` directly).
- Each `IndexedDBAdapter` opens its own database (distinct `dbName`, one store keyed by `id`); new snapshot DBs need **no** migration of existing stores. The adapter's `set` writes `{ id: key, ...value }`, so stored values must be plain objects that carry their own `id`.
- Cadence/retention (Light): interval `2 * 60 * 1000` ms; keep the newest `20` snapshots verbatim; thin older ones (hourly for the past day, daily beyond).
- Restore is snapshot-then-restore (non-destructive) and must never be blocked by missing media.

## File Structure

- `src/core/managers/snapshot-policy.ts` — **pure functions** (no IO): `shouldSnapshot`, `selectPrunedSnapshotIds`. Fully unit-tested.
- `src/core/managers/snapshot-policy.test.ts` — tests for the policy module.
- `src/services/storage/types.ts` — add `SnapshotMeta`, `SnapshotBody`, and snapshot DB names on `StorageConfig`.
- `src/services/storage/service.ts` — snapshot adapters + CRUD methods; extract a reusable `serializeProject` helper; add `saveSerializedProject`.
- `src/core/managers/snapshot-manager.ts` — `SnapshotManager` class + `SnapshotDeps` interface + `createEditorSnapshotDeps` factory (wires deps to `storageService` + `editor`).
- `src/core/managers/snapshot-manager.test.ts` — manager tests using in-memory fake deps.
- `src/core/index.ts` — construct and register `snapshots` on `EditorCore`.
- `src/core/managers/project-manager.ts` — call `snapshots.onProjectSaved()` after save; delete snapshots on project delete.
- `src/project/components/version-history-dialog.tsx` — the dialog UI.
- `src/components/editor/editor-header.tsx` — "Version history" menu item + dialog wiring.

---

## Task 1: Snapshot policy (pure functions)

**Files:**
- Create: `src/core/managers/snapshot-policy.ts`
- Test: `src/core/managers/snapshot-policy.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type SnapshotMetaLike = { id: string; createdAt: string }` (a structural subset; the real `SnapshotMeta` from Task 2 is assignable to it).
  - `shouldSnapshot(args: { now: number; lastSnapshotAt: number | null; intervalMs: number }): boolean`
  - `selectPrunedSnapshotIds(args: { metas: SnapshotMetaLike[]; now: number; keepRecent: number }): string[]` — returns ids to DELETE.

- [ ] **Step 1: Write the failing tests**

Create `src/core/managers/snapshot-policy.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import {
	shouldSnapshot,
	selectPrunedSnapshotIds,
} from "./snapshot-policy";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const INTERVAL = 2 * MINUTE;

describe("shouldSnapshot", () => {
	test("snapshots when there is no prior snapshot", () => {
		expect(
			shouldSnapshot({ now: 1_000, lastSnapshotAt: null, intervalMs: INTERVAL }),
		).toBe(true);
	});

	test("does not snapshot within the interval", () => {
		expect(
			shouldSnapshot({
				now: 5 * MINUTE,
				lastSnapshotAt: 5 * MINUTE - (INTERVAL - 1),
				intervalMs: INTERVAL,
			}),
		).toBe(false);
	});

	test("snapshots once the interval has elapsed", () => {
		expect(
			shouldSnapshot({
				now: 5 * MINUTE,
				lastSnapshotAt: 5 * MINUTE - INTERVAL,
				intervalMs: INTERVAL,
			}),
		).toBe(true);
	});
});

describe("selectPrunedSnapshotIds", () => {
	// Build metas at fixed ages (ms before `now`), newest first.
	function metaAt(id: string, ageMs: number, now: number) {
		return { id, createdAt: new Date(now - ageMs).toISOString() };
	}

	test("keeps everything when at or under keepRecent", () => {
		const now = 100 * DAY;
		const metas = [
			metaAt("a", 1 * MINUTE, now),
			metaAt("b", 2 * MINUTE, now),
		];
		expect(
			selectPrunedSnapshotIds({ metas, now, keepRecent: 20 }),
		).toEqual([]);
	});

	test("keeps the newest keepRecent verbatim", () => {
		const now = 100 * DAY;
		// 22 snapshots, 1 minute apart, all within the last hour.
		const metas = Array.from({ length: 22 }, (_, i) =>
			metaAt(`s${i}`, (i + 1) * MINUTE, now),
		);
		const deleted = selectPrunedSnapshotIds({ metas, now, keepRecent: 20 });
		// The 20 newest (s0..s19) are always kept.
		for (let i = 0; i < 20; i++) {
			expect(deleted).not.toContain(`s${i}`);
		}
	});

	test("thins older-than-keepRecent snapshots to one per hour within the past day", () => {
		const now = 100 * DAY;
		const keepRecent = 2;
		// Two recent (kept verbatim) + three in the SAME hour bucket (~5h ago).
		const metas = [
			metaAt("recent0", 1 * MINUTE, now),
			metaAt("recent1", 2 * MINUTE, now),
			metaAt("old_newest", 5 * HOUR + 1 * MINUTE, now),
			metaAt("old_mid", 5 * HOUR + 20 * MINUTE, now),
			metaAt("old_oldest", 5 * HOUR + 40 * MINUTE, now),
		];
		const deleted = selectPrunedSnapshotIds({ metas, now, keepRecent });
		// Same hour bucket: keep the newest of the bucket, delete the rest.
		expect(deleted).toContain("old_mid");
		expect(deleted).toContain("old_oldest");
		expect(deleted).not.toContain("old_newest");
		expect(deleted).not.toContain("recent0");
		expect(deleted).not.toContain("recent1");
	});

	test("thins snapshots older than a day to one per day", () => {
		const now = 100 * DAY;
		const keepRecent = 1;
		// One recent + three within the same day bucket (~3 days ago).
		const metas = [
			metaAt("recent", 1 * MINUTE, now),
			metaAt("d_newest", 3 * DAY + 1 * HOUR, now),
			metaAt("d_mid", 3 * DAY + 5 * HOUR, now),
			metaAt("d_oldest", 3 * DAY + 9 * HOUR, now),
		];
		const deleted = selectPrunedSnapshotIds({ metas, now, keepRecent });
		expect(deleted).toContain("d_mid");
		expect(deleted).toContain("d_oldest");
		expect(deleted).not.toContain("d_newest");
		expect(deleted).not.toContain("recent");
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/core/managers/snapshot-policy.test.ts`
Expected: FAIL — `Cannot find module './snapshot-policy'` (or "export not found").

- [ ] **Step 3: Implement the policy module**

Create `src/core/managers/snapshot-policy.ts`:

```ts
export type SnapshotMetaLike = {
	id: string;
	createdAt: string;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function shouldSnapshot({
	now,
	lastSnapshotAt,
	intervalMs,
}: {
	now: number;
	lastSnapshotAt: number | null;
	intervalMs: number;
}): boolean {
	if (lastSnapshotAt === null) return true;
	return now - lastSnapshotAt >= intervalMs;
}

/**
 * Given all snapshot metadata for one project, return the ids that should be
 * DELETED. Keeps the newest `keepRecent` verbatim; thins the remainder to one
 * per hour (past day) then one per day (beyond). Deterministic given `now`.
 */
export function selectPrunedSnapshotIds({
	metas,
	now,
	keepRecent,
}: {
	metas: SnapshotMetaLike[];
	now: number;
	keepRecent: number;
}): string[] {
	// Newest first.
	const sorted = [...metas].sort(
		(a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
	);

	const recent = sorted.slice(0, keepRecent);
	const older = sorted.slice(keepRecent);

	const keep = new Set(recent.map((m) => m.id));
	const seenBuckets = new Set<string>();

	// `older` is already newest-first, so the first entry in each bucket is the
	// newest and is the one we keep.
	for (const meta of older) {
		const age = now - Date.parse(meta.createdAt);
		const bucket =
			age < DAY_MS
				? `h:${Math.floor(age / HOUR_MS)}`
				: `d:${Math.floor(age / DAY_MS)}`;
		if (!seenBuckets.has(bucket)) {
			seenBuckets.add(bucket);
			keep.add(meta.id);
		}
	}

	return sorted.filter((m) => !keep.has(m.id)).map((m) => m.id);
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/core/managers/snapshot-policy.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add src/core/managers/snapshot-policy.ts src/core/managers/snapshot-policy.test.ts
git commit -m "feat(snapshots): add pure snapshot policy (interval gate + prune)"
```

---

## Task 2: Snapshot types + storage layer

**Files:**
- Modify: `src/services/storage/types.ts`
- Modify: `src/services/storage/service.ts`

**Interfaces:**
- Consumes: `SerializedProject` (from `types.ts`), `IndexedDBAdapter` (from `./indexeddb-adapter`), `SnapshotMetaLike` is structurally satisfied by `SnapshotMeta`.
- Produces (all on the exported `storageService` singleton):
  - `type SnapshotMeta = { id: string; projectId: string; createdAt: string; reason: "auto" | "before-restore"; label?: string; byteSize: number }`
  - `type SnapshotBody = { id: string; project: SerializedProject }`
  - `serializeProject(project: TProject): SerializedProject` (exported function)
  - `storageService.saveSerializedProject({ serialized }: { serialized: SerializedProject }): Promise<void>`
  - `storageService.saveSnapshot({ meta, project }: { meta: SnapshotMeta; project: SerializedProject }): Promise<void>`
  - `storageService.loadSnapshotBody({ id }: { id: string }): Promise<SerializedProject | null>`
  - `storageService.loadSnapshotsMetadata({ projectId }: { projectId: string }): Promise<SnapshotMeta[]>`
  - `storageService.deleteSnapshots({ ids }: { ids: string[] }): Promise<void>`
  - `storageService.deleteProjectSnapshots({ projectId }: { projectId: string }): Promise<void>`

This task has no automated test (no IndexedDB harness); it is exercised end-to-end in Task 6. Keep methods small and obvious.

- [ ] **Step 1: Add the snapshot types and config fields**

In `src/services/storage/types.ts`, add after the `SerializedProject` type:

```ts
export type SnapshotMeta = {
	id: string;
	projectId: string;
	createdAt: string; // ISO
	reason: "auto" | "before-restore";
	label?: string;
	byteSize: number;
};

export type SnapshotBody = {
	id: string; // same id as the corresponding SnapshotMeta
	project: SerializedProject;
};
```

And extend `StorageConfig`:

```ts
export interface StorageConfig {
	projectsDb: string;
	mediaDb: string;
	savedSoundsDb: string;
	snapshotMetaDb: string;
	snapshotBodyDb: string;
	version: number;
}
```

- [ ] **Step 2: Extract a reusable `serializeProject` helper**

In `src/services/storage/service.ts`, the existing `saveProject` builds a `SerializedProject` inline. Extract that into an exported module-level function and have `saveProject` call it.

Add near the top of the file (after imports), a standalone export:

```ts
export function serializeProject(project: TProject): SerializedProject {
	const duration =
		project.metadata.duration ??
		getProjectDurationFromScenes({ scenes: project.scenes });

	const serializedScenes: SerializedScene[] = project.scenes.map((scene) => ({
		id: scene.id,
		name: scene.name,
		isMain: scene.isMain,
		tracks: stripAudioBuffers({ tracks: scene.tracks }),
		bookmarks: scene.bookmarks,
		createdAt: scene.createdAt.toISOString(),
		updatedAt: scene.updatedAt.toISOString(),
	}));

	return {
		metadata: {
			id: project.metadata.id,
			name: project.metadata.name,
			thumbnail: project.metadata.thumbnail,
			duration,
			createdAt: project.metadata.createdAt.toISOString(),
			updatedAt: project.metadata.updatedAt.toISOString(),
		},
		scenes: serializedScenes,
		currentSceneId: project.currentSceneId,
		settings: project.settings,
		version: project.version,
		timelineViewState: project.timelineViewState,
	};
}
```

Note: `stripAudioBuffers` is currently a private method on `StorageService`. Move it out to a module-level function `stripAudioBuffers({ tracks })` (same body) so `serializeProject` can use it, and update the one existing call site inside the class to call the module-level function. If moving it is non-trivial, instead keep `serializeProject` as a private method on the class and expose a public `serializeActiveProject`-style method — but the module-level function is preferred for reuse in the manager deps.

Then replace the body-building portion of the existing `saveProject` method with:

```ts
async saveProject({ project }: { project: TProject }): Promise<void> {
	const serializedProject = serializeProject(project);
	await this.projectsAdapter.set({
		key: serializedProject.metadata.id,
		value: serializedProject,
	});
}
```

- [ ] **Step 3: Add the snapshot adapters in the constructor**

In the `StorageService` constructor, extend `this.config` with the two new DB names:

```ts
this.config = {
	projectsDb: "video-editor-projects",
	mediaDb: "video-editor-media",
	savedSoundsDb: "video-editor-saved-sounds",
	snapshotMetaDb: "video-editor-snapshot-meta",
	snapshotBodyDb: "video-editor-snapshot-body",
	version: 1,
};
```

Add two adapter fields to the class and initialize them in the constructor:

```ts
private snapshotMetaAdapter: IndexedDBAdapter<SnapshotMeta>;
private snapshotBodyAdapter: IndexedDBAdapter<SnapshotBody>;
```

```ts
this.snapshotMetaAdapter = new IndexedDBAdapter<SnapshotMeta>({
	dbName: this.config.snapshotMetaDb,
	storeName: "snapshot-meta",
	version: this.config.version,
});

this.snapshotBodyAdapter = new IndexedDBAdapter<SnapshotBody>({
	dbName: this.config.snapshotBodyDb,
	storeName: "snapshot-body",
	version: this.config.version,
});
```

Import the new types at the top of `service.ts`: add `SnapshotMeta, SnapshotBody` to the existing import from `./types`.

- [ ] **Step 4: Add the snapshot CRUD + `saveSerializedProject` methods**

Add these methods to `StorageService` (place them after the existing project methods). The `IndexedDBAdapter.set` spreads the value and sets `id` from `key`, so pass the id both as `key` and inside the value where the type requires it.

```ts
async saveSerializedProject({
	serialized,
}: {
	serialized: SerializedProject;
}): Promise<void> {
	await this.projectsAdapter.set({
		key: serialized.metadata.id,
		value: serialized,
	});
}

async saveSnapshot({
	meta,
	project,
}: {
	meta: SnapshotMeta;
	project: SerializedProject;
}): Promise<void> {
	// Body first so a meta record never dangles without its body.
	await this.snapshotBodyAdapter.set({
		key: meta.id,
		value: { id: meta.id, project },
	});
	await this.snapshotMetaAdapter.set({ key: meta.id, value: meta });
}

async loadSnapshotBody({
	id,
}: {
	id: string;
}): Promise<SerializedProject | null> {
	const body = await this.snapshotBodyAdapter.get(id);
	return body?.project ?? null;
}

async loadSnapshotsMetadata({
	projectId,
}: {
	projectId: string;
}): Promise<SnapshotMeta[]> {
	const all = await this.snapshotMetaAdapter.getAll();
	return all.filter((meta) => meta.projectId === projectId);
}

async deleteSnapshots({ ids }: { ids: string[] }): Promise<void> {
	await Promise.all(
		ids.map((id) =>
			Promise.all([
				this.snapshotMetaAdapter.remove(id),
				this.snapshotBodyAdapter.remove(id),
			]),
		),
	);
}

async deleteProjectSnapshots({
	projectId,
}: {
	projectId: string;
}): Promise<void> {
	const metas = await this.loadSnapshotsMetadata({ projectId });
	await this.deleteSnapshots({ ids: metas.map((m) => m.id) });
}
```

- [ ] **Step 5: Type-check**

Run: `bunx tsc --noEmit` (from `apps/web`)
Expected: no new type errors introduced by these changes. (If the project uses a different type-check command, use that; check `package.json` scripts for `typecheck`/`check`.)

- [ ] **Step 6: Commit**

```bash
git add src/services/storage/types.ts src/services/storage/service.ts
git commit -m "feat(snapshots): add snapshot storage stores + CRUD"
```

---

## Task 3: SnapshotManager

**Files:**
- Create: `src/core/managers/snapshot-manager.ts`
- Test: `src/core/managers/snapshot-manager.test.ts`

**Interfaces:**
- Consumes: `shouldSnapshot`, `selectPrunedSnapshotIds` (Task 1); `SnapshotMeta`, `SnapshotBody`, `SerializedProject`, `serializeProject`, `storageService` (Task 2); `generateUUID` from `@/utils/id`; `EditorCore` type from `@/core`.
- Produces:
  - `interface SnapshotDeps` (see below).
  - `class SnapshotManager` with:
    - `constructor(deps: SnapshotDeps)`
    - `onProjectSaved(): void` (fire-and-forget)
    - `createSnapshot(args: { reason: "auto" | "before-restore"; label?: string; force?: boolean }): Promise<string | null>`
    - `restore(args: { snapshotId: string }): Promise<void>`
    - `listSnapshots(args: { projectId: string }): Promise<SnapshotMeta[]>`
  - `function createEditorSnapshotDeps(editor: EditorCore): SnapshotDeps`

The manager is dependency-injected so it can be tested with in-memory fakes (no IndexedDB, no real editor).

- [ ] **Step 1: Write the failing manager tests**

Create `src/core/managers/snapshot-manager.test.ts`:

```ts
import { beforeEach, describe, expect, test } from "bun:test";
import { SnapshotManager, type SnapshotDeps } from "./snapshot-manager";
import type { SnapshotMeta } from "@/services/storage/types";
import type { SerializedProject } from "@/services/storage/types";

const MINUTE = 60_000;

function fakeSerialized(projectId: string): SerializedProject {
	return {
		metadata: {
			id: projectId,
			name: "Test",
			thumbnail: undefined,
			duration: 0,
			createdAt: new Date(0).toISOString(),
			updatedAt: new Date(0).toISOString(),
		},
		scenes: [],
		currentSceneId: "",
		settings: {} as SerializedProject["settings"],
		version: 1,
	} as SerializedProject;
}

function makeFakeDeps(overrides: Partial<SnapshotDeps> = {}) {
	const metaStore = new Map<string, SnapshotMeta>();
	const bodyStore = new Map<string, SerializedProject>();
	const calls: string[] = [];
	let idCounter = 0;
	let clock = 10 * MINUTE;
	const projectId = "proj-1";

	const deps: SnapshotDeps = {
		now: () => clock,
		newId: () => `snap-${++idCounter}`,
		serializeActiveProject: () => fakeSerialized(projectId),
		getActiveProjectId: () => projectId,
		saveSnapshot: async ({ meta, project }) => {
			calls.push(`save:${meta.reason}`);
			metaStore.set(meta.id, meta);
			bodyStore.set(meta.id, project);
		},
		loadSnapshotsMetadata: async ({ projectId: pid }) =>
			[...metaStore.values()].filter((m) => m.projectId === pid),
		loadSnapshotBody: async ({ id }) => bodyStore.get(id) ?? null,
		deleteSnapshots: async ({ ids }) => {
			for (const id of ids) {
				metaStore.delete(id);
				bodyStore.delete(id);
			}
		},
		applyRestoredProject: async () => {
			calls.push("apply");
		},
		intervalMs: 2 * MINUTE,
		keepRecent: 20,
		...overrides,
	};

	return {
		deps,
		metaStore,
		bodyStore,
		calls,
		setClock: (t: number) => {
			clock = t;
		},
	};
}

describe("SnapshotManager.onProjectSaved", () => {
	test("creates a snapshot on the first save", async () => {
		const { deps, metaStore } = makeFakeDeps();
		const mgr = new SnapshotManager(deps);
		await mgr.onProjectSavedAsync(); // test-only awaitable variant
		expect(metaStore.size).toBe(1);
		expect([...metaStore.values()][0].reason).toBe("auto");
	});

	test("does not create a second snapshot within the interval", async () => {
		const ctx = makeFakeDeps();
		const mgr = new SnapshotManager(ctx.deps);
		await mgr.onProjectSavedAsync();
		ctx.setClock(11 * MINUTE); // +1 min, under the 2 min interval
		await mgr.onProjectSavedAsync();
		expect(ctx.metaStore.size).toBe(1);
	});

	test("creates another snapshot once the interval elapses", async () => {
		const ctx = makeFakeDeps();
		const mgr = new SnapshotManager(ctx.deps);
		await mgr.onProjectSavedAsync();
		ctx.setClock(12 * MINUTE); // +2 min
		await mgr.onProjectSavedAsync();
		expect(ctx.metaStore.size).toBe(2);
	});
});

describe("SnapshotManager.restore", () => {
	test("writes a before-restore snapshot BEFORE applying the restored body", async () => {
		const ctx = makeFakeDeps();
		const mgr = new SnapshotManager(ctx.deps);
		// Seed a snapshot to restore.
		const id = await mgr.createSnapshot({ reason: "auto", force: true });
		expect(id).not.toBeNull();
		ctx.calls.length = 0;

		await mgr.restore({ snapshotId: id as string });

		// before-restore snapshot is saved before the apply step.
		expect(ctx.calls[0]).toBe("save:before-restore");
		expect(ctx.calls).toContain("apply");
		expect(ctx.calls.indexOf("save:before-restore")).toBeLessThan(
			ctx.calls.indexOf("apply"),
		);
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bun test src/core/managers/snapshot-manager.test.ts`
Expected: FAIL — module `./snapshot-manager` not found.

- [ ] **Step 3: Implement `SnapshotManager`**

Create `src/core/managers/snapshot-manager.ts`:

```ts
import type { EditorCore } from "@/core";
import { generateUUID } from "@/utils/id";
import { serializeProject, storageService } from "@/services/storage/service";
import type {
	SerializedProject,
	SnapshotMeta,
} from "@/services/storage/types";
import {
	selectPrunedSnapshotIds,
	shouldSnapshot,
} from "./snapshot-policy";

const DEFAULT_INTERVAL_MS = 2 * 60 * 1000;
const DEFAULT_KEEP_RECENT = 20;

export interface SnapshotDeps {
	now(): number;
	newId(): string;
	/** Live editor state serialized, or null when there is no active project. */
	serializeActiveProject(): SerializedProject | null;
	getActiveProjectId(): string | null;
	saveSnapshot(args: {
		meta: SnapshotMeta;
		project: SerializedProject;
	}): Promise<void>;
	loadSnapshotsMetadata(args: { projectId: string }): Promise<SnapshotMeta[]>;
	loadSnapshotBody(args: { id: string }): Promise<SerializedProject | null>;
	deleteSnapshots(args: { ids: string[] }): Promise<void>;
	/** Persist the restored serialized project and reload it into the editor. */
	applyRestoredProject(args: { project: SerializedProject }): Promise<void>;
	intervalMs: number;
	keepRecent: number;
}

export class SnapshotManager {
	private deps: SnapshotDeps;
	private lastSnapshotByProject = new Map<string, number>();

	constructor(deps: SnapshotDeps) {
		this.deps = deps;
	}

	/** Fire-and-forget hook called by the autosave after a persisted change. */
	onProjectSaved(): void {
		void this.onProjectSavedAsync();
	}

	/** Awaitable variant (used by tests and by onProjectSaved). */
	async onProjectSavedAsync(): Promise<void> {
		const projectId = this.deps.getActiveProjectId();
		if (!projectId) return;
		const lastAt = this.lastSnapshotByProject.get(projectId) ?? null;
		if (
			!shouldSnapshot({
				now: this.deps.now(),
				lastSnapshotAt: lastAt,
				intervalMs: this.deps.intervalMs,
			})
		) {
			return;
		}
		await this.createSnapshot({ reason: "auto" });
	}

	async createSnapshot({
		reason,
		label,
	}: {
		reason: "auto" | "before-restore";
		label?: string;
		force?: boolean;
	}): Promise<string | null> {
		const project = this.deps.serializeActiveProject();
		if (!project) return null;
		const projectId = project.metadata.id;

		const id = this.deps.newId();
		const createdAt = new Date(this.deps.now()).toISOString();
		const byteSize = JSON.stringify(project).length;
		const meta: SnapshotMeta = {
			id,
			projectId,
			createdAt,
			reason,
			label,
			byteSize,
		};

		await this.deps.saveSnapshot({ meta, project });
		this.lastSnapshotByProject.set(projectId, this.deps.now());
		await this.prune({ projectId });
		return id;
	}

	private async prune({ projectId }: { projectId: string }): Promise<void> {
		const metas = await this.deps.loadSnapshotsMetadata({ projectId });
		const ids = selectPrunedSnapshotIds({
			metas,
			now: this.deps.now(),
			keepRecent: this.deps.keepRecent,
		});
		if (ids.length > 0) {
			await this.deps.deleteSnapshots({ ids });
		}
	}

	async restore({ snapshotId }: { snapshotId: string }): Promise<void> {
		// Non-destructive: capture current state first (bypass the interval gate).
		await this.createSnapshot({
			reason: "before-restore",
			label: "Before restore",
		});

		const body = await this.deps.loadSnapshotBody({ id: snapshotId });
		if (!body) {
			throw new Error(`Snapshot ${snapshotId} has no stored body`);
		}
		await this.deps.applyRestoredProject({ project: body });
	}

	async listSnapshots({
		projectId,
	}: {
		projectId: string;
	}): Promise<SnapshotMeta[]> {
		const metas = await this.deps.loadSnapshotsMetadata({ projectId });
		return metas.sort(
			(a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
		);
	}
}

export function createEditorSnapshotDeps(editor: EditorCore): SnapshotDeps {
	return {
		now: () => Date.now(),
		newId: () => generateUUID(),
		getActiveProjectId: () =>
			editor.project.getActive()?.metadata.id ?? null,
		serializeActiveProject: () => {
			const active = editor.project.getActive();
			if (!active) return null;
			// Merge the live editor scenes, mirroring saveCurrentProject, so the
			// snapshot reflects the on-screen timeline including unsaved edits.
			const scenes = editor.scenes.getScenes();
			return serializeProject({ ...active, scenes });
		},
		saveSnapshot: (args) => storageService.saveSnapshot(args),
		loadSnapshotsMetadata: (args) =>
			storageService.loadSnapshotsMetadata(args),
		loadSnapshotBody: (args) => storageService.loadSnapshotBody(args),
		deleteSnapshots: (args) => storageService.deleteSnapshots(args),
		applyRestoredProject: async ({ project }) => {
			await storageService.saveSerializedProject({ serialized: project });
			await editor.project.loadProject({ id: project.metadata.id });
		},
		intervalMs: DEFAULT_INTERVAL_MS,
		keepRecent: DEFAULT_KEEP_RECENT,
	};
}
```

Note on the `force` param: it is accepted for API symmetry but `createSnapshot` always writes (the interval gate lives in `onProjectSavedAsync`). `restore` and the tests pass `force: true`/omit it freely; behavior is identical.

Note on `serializeActiveProject` typing: `{ ...active, scenes }` is a `TProject`. Confirm `editor.scenes.getScenes()` returns `TScene[]` (it does — `saveCurrentProject` uses it the same way).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bun test src/core/managers/snapshot-manager.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/managers/snapshot-manager.ts src/core/managers/snapshot-manager.test.ts
git commit -m "feat(snapshots): add SnapshotManager (auto-snapshot + non-destructive restore)"
```

---

## Task 4: Wire SnapshotManager into EditorCore + autosave + delete

**Files:**
- Modify: `src/core/index.ts`
- Modify: `src/core/managers/project-manager.ts`

**Interfaces:**
- Consumes: `SnapshotManager`, `createEditorSnapshotDeps` (Task 3); `storageService.deleteProjectSnapshots` (Task 2).
- Produces: `editor.snapshots: SnapshotManager` available on `EditorCore`.

No automated test (integration); verified in Task 6.

- [ ] **Step 1: Register `snapshots` on EditorCore**

In `src/core/index.ts`:

Add the import near the other manager imports:

```ts
import {
	SnapshotManager,
	createEditorSnapshotDeps,
} from "./managers/snapshot-manager";
```

Add the public field alongside the others:

```ts
public readonly snapshots: SnapshotManager;
```

Construct it in the constructor. Place it AFTER `this.project`, `this.scenes`, and `this.save` are constructed (it reads project/scenes via deps, but deps are lazy closures so ordering only needs the fields assigned before first use — construct it just after `this.save`):

```ts
this.save = new SaveManager({ editor: this });
this.snapshots = new SnapshotManager(createEditorSnapshotDeps(this));
```

- [ ] **Step 2: Trigger a snapshot after each persisted change**

In `src/core/managers/project-manager.ts`, in `saveCurrentProject`, after `this.updateMetadata(updatedProject);` (inside the `try`, after a successful save), add:

```ts
this.editor.snapshots.onProjectSaved();
```

The method is fire-and-forget (returns void) and internally gated, so it will not slow the autosave path or double-write.

- [ ] **Step 3: Clean up snapshots when a project is deleted**

In `src/core/managers/project-manager.ts`, in `deleteProjects`, extend the per-id `Promise.all` to also delete snapshots:

```ts
await Promise.all(
	uniqueIds.map((id) =>
		Promise.all([
			storageService.deleteProjectMedia({ projectId: id }),
			storageService.deleteProject({ id }),
			storageService.deleteProjectSnapshots({ projectId: id }),
		]),
	),
);
```

- [ ] **Step 4: Type-check + run the full test suite**

Run: `bunx tsc --noEmit` (or the repo's typecheck script)
Expected: no new errors.

Run: `bun test`
Expected: PASS (policy + manager tests green; no existing tests broken).

- [ ] **Step 5: Commit**

```bash
git add src/core/index.ts src/core/managers/project-manager.ts
git commit -m "feat(snapshots): wire SnapshotManager into autosave and project delete"
```

---

## Task 5: Version history dialog + header menu item

**Files:**
- Create: `src/project/components/version-history-dialog.tsx`
- Modify: `src/components/editor/editor-header.tsx`

**Interfaces:**
- Consumes: `editor.snapshots.listSnapshots`, `editor.snapshots.restore` (Task 3); `SnapshotMeta` (Task 2); the existing `Dialog*` primitives from `@/components/ui/dialog`, `Button`, `useEditor` from `@/editor/use-editor`, `toast` from `sonner`.
- Produces: `<VersionHistoryDialog isOpen onOpenChange />` component; a "Version history" entry in the header project dropdown.

No automated test; verified in Task 6.

- [ ] **Step 1: Create the dialog component**

Create `src/project/components/version-history-dialog.tsx`:

```tsx
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { useEditor } from "@/editor/use-editor";
import type { SnapshotMeta } from "@/services/storage/types";
import { toast } from "sonner";

function formatRelative(iso: string): string {
	const then = Date.parse(iso);
	const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
	if (seconds < 60) return "just now";
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
	const days = Math.round(hours / 24);
	return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function VersionHistoryDialog({
	isOpen,
	onOpenChange,
}: {
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActive());
	const projectId = activeProject?.metadata.id ?? null;

	const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
	const [isLoading, setIsLoading] = useState(false);
	const [restoringId, setRestoringId] = useState<string | null>(null);

	useEffect(() => {
		if (!isOpen || !projectId) return;
		let cancelled = false;
		setIsLoading(true);
		editor.snapshots
			.listSnapshots({ projectId })
			.then((list) => {
				if (!cancelled) setSnapshots(list);
			})
			.catch(() => {
				if (!cancelled) toast.error("Failed to load version history");
			})
			.finally(() => {
				if (!cancelled) setIsLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [isOpen, projectId, editor]);

	const handleRestore = async (snapshotId: string) => {
		if (restoringId) return;
		setRestoringId(snapshotId);
		try {
			await editor.snapshots.restore({ snapshotId });
			toast.success("Version restored", {
				description: "Your previous state was saved to history first.",
			});
			onOpenChange(false);
		} catch (error) {
			toast.error("Failed to restore version", {
				description:
					error instanceof Error ? error.message : "Please try again",
			});
		} finally {
			setRestoringId(null);
		}
	};

	return (
		<Dialog open={isOpen} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Version history</DialogTitle>
				</DialogHeader>
				<DialogBody>
					{isLoading ? (
						<p className="text-sm text-muted-foreground">Loading…</p>
					) : snapshots.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No saved versions yet. As you edit, versions are captured
							automatically.
						</p>
					) : (
						<ul className="flex flex-col gap-1 max-h-[360px] overflow-y-auto">
							{snapshots.map((snap) => (
								<li
									key={snap.id}
									className="flex items-center justify-between gap-3 rounded-sm px-2 py-2 hover:bg-accent"
								>
									<div className="flex flex-col">
										<span
											className="text-sm"
											title={new Date(snap.createdAt).toLocaleString()}
										>
											{formatRelative(snap.createdAt)}
										</span>
										{snap.reason === "before-restore" ? (
											<span className="text-xs text-muted-foreground">
												Auto-saved before a restore
											</span>
										) : null}
									</div>
									<Button
										variant="outline"
										size="sm"
										disabled={restoringId !== null}
										onClick={() => handleRestore(snap.id)}
									>
										{restoringId === snap.id ? "Restoring…" : "Restore"}
									</Button>
								</li>
							))}
						</ul>
					)}
				</DialogBody>
			</DialogContent>
		</Dialog>
	);
}
```

Note: if `DialogBody`/`DialogHeader`/`DialogTitle` or a `size="sm"` Button variant differ in this repo, match the exact props used by `delete-project-dialog.tsx` and `rename-project-dialog.tsx` (they import from `@/components/ui/dialog` and `@/components/ui/button`). Use `text-muted-foreground` only if that token exists in the codebase; otherwise mirror the muted text class used by the delete dialog (`text-slate-500`).

- [ ] **Step 2: Add the menu item + dialog to the header**

In `src/components/editor/editor-header.tsx`:

Add the import:

```ts
import { VersionHistoryDialog } from "@/project/components/version-history-dialog";
```

Widen the dialog state union:

```ts
const [openDialog, setOpenDialog] = useState<
	"delete" | "rename" | "shortcuts" | "history" | null
>(null);
```

Add a menu item in the `DropdownMenuContent`, right after the "Shortcuts" item (before the `DropdownMenuSeparator`):

```tsx
<DropdownMenuItem onClick={() => setOpenDialog("history")}>
	Version history
</DropdownMenuItem>
```

(Optionally add an icon consistent with the others; the `icon` prop is optional — the Discord item aside, matching the `HugeiconsIcon` style is nice-to-have, not required.)

Render the dialog alongside the other dialogs (after `<ShortcutsDialog .../>`):

```tsx
<VersionHistoryDialog
	isOpen={openDialog === "history"}
	onOpenChange={(isOpen) => setOpenDialog(isOpen ? "history" : null)}
/>
```

- [ ] **Step 3: Type-check**

Run: `bunx tsc --noEmit`
Expected: no new errors.

- [ ] **Step 4: Commit**

```bash
git add src/project/components/version-history-dialog.tsx src/components/editor/editor-header.tsx
git commit -m "feat(snapshots): add version history dialog + header menu entry"
```

---

## Task 6: End-to-end verification in the running app

**Files:** none (verification only).

This task exercises the storage + manager + UI wiring that has no automated coverage. Use the browser preview workflow.

- [ ] **Step 1: Ensure `.env.local` exists**

The dev server needs it. If missing: `cp .env.example .env.local` (from `apps/web`).

- [ ] **Step 2: Start the dev server**

Start the app via the preview tooling (a `.claude/launch.json` entry running the web dev server — `bun run dev` / `next dev` on its configured port). Open a project in the editor.

- [ ] **Step 3: Verify automatic snapshots are captured**

1. Make an edit to the timeline (e.g. move or trim a clip). Wait for autosave (~1s) — this is the first snapshot.
2. Open the project dropdown (logo, top-left) → **Version history**.
3. Expected: at least one entry with a relative timestamp. Confirm via the browser console/IndexedDB that `video-editor-snapshot-meta` and `video-editor-snapshot-body` databases exist and contain a record (DevTools → Application → IndexedDB, or `read_console_messages` after logging).
4. Make another edit immediately (within 2 min) and reopen the dialog — expected: still one auto snapshot (interval gate holds). This is expected behavior, not a bug.

- [ ] **Step 4: Verify non-destructive restore**

1. Note the current timeline state.
2. Make a clearly visible change (e.g. delete a clip). Wait for autosave.
3. To get a restorable older version without waiting 2 minutes, temporarily lower the interval OR wait past the interval and edit again so a second snapshot exists. (For manual verification, waiting past 2 min then editing is the honest path; document if you shortened the interval for testing and revert it.)
4. Open **Version history**, click **Restore** on the older entry.
5. Expected: the timeline returns to the older state; a toast confirms; and reopening the dialog shows a new **"Auto-saved before a restore"** entry capturing the pre-restore state.
6. Restore that "before restore" entry — expected: you are back to the post-delete state. Confirms restore is fully reversible.

- [ ] **Step 5: Verify project-delete cleanup**

1. Delete the project (dropdown → your existing delete flow).
2. Expected: the `snapshot-meta` records for that `projectId` are gone (check IndexedDB). No orphaned snapshots remain.

- [ ] **Step 6: Capture proof + commit any fixes**

Take a screenshot of the Version history dialog with entries, and confirm no console errors during snapshot/restore. If issues surfaced, fix the source, re-run the relevant `bun test`, and commit with a descriptive message.

---

## Self-Review Notes (for the implementer)

- **Spec coverage:** snapshot store (Task 2) · Light cadence + retention/prune (Tasks 1, 3) · snapshot-then-restore (Task 3) · header-menu dialog UI (Task 5) · project-delete cleanup (Task 4) · dangling-media tolerance (restore never inspects media; the existing load path renders missing clips empty — Task 6 step 4 exercises restore) · tests for interval gate, prune, restore ordering (Tasks 1, 3).
- **Interval gate placement:** the gate lives in `onProjectSavedAsync`, not `createSnapshot`, so `restore`'s before-restore snapshot always writes regardless of timing. Verified by the restore-ordering test.
- **No new dependencies.** Storage/UI are verified in-app because the repo has no IndexedDB/DOM test harness.
