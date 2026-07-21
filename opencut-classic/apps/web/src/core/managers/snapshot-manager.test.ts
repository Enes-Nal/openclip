import { describe, expect, test } from "bun:test";
import { SnapshotManager, type SnapshotDeps } from "./snapshot-manager";
import type {
	SerializedProject,
	SnapshotMeta,
} from "@/services/storage/types";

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
	} as unknown as SerializedProject;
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
		await mgr.onProjectSavedAsync();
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
