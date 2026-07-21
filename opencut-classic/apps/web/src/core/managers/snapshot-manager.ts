import type { EditorCore } from "@/core";
import { generateUUID } from "@/utils/id";
import { serializeProject, storageService } from "@/services/storage/service";
import type {
	SerializedProject,
	SnapshotMeta,
} from "@/services/storage/types";
import { selectPrunedSnapshotIds, shouldSnapshot } from "./snapshot-policy";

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
		loadSnapshotsMetadata: (args) => storageService.loadSnapshotsMetadata(args),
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
