import { DOWNLOAD_SERVER_URL } from "@/media/download/client";
import { IndexedDBAdapter } from "@/services/storage/indexeddb-adapter";
import {
	templateNeedsCaptionAutoFit,
	withCaptionAutoFit,
} from "./caption-slot";
import type { TTemplate } from "./types";

const TEMPLATES_URL = `${DOWNLOAD_SERVER_URL}/templates`;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/**
 * Template storage is **global**: templates live as JSON files on the local
 * OpenClip server (`~/.opencut/templates`) so they're shared across the editor
 * and the x.com extension instead of being trapped in one browser's IndexedDB.
 *
 * IndexedDB is kept as an offline fallback and as the migration source for
 * templates created before this became server-backed — on the first online
 * `list()`, any local-only templates are pushed up to the server.
 */
class TemplateStorage {
	private adapter = new IndexedDBAdapter<TTemplate>({
		dbName: "video-editor-templates",
		storeName: "templates",
		version: 1,
	});

	// ------------------------------------------------------------- server I/O

	private async serverList(): Promise<TTemplate[] | null> {
		try {
			const response = await fetch(TEMPLATES_URL, {
				signal: AbortSignal.timeout(3000),
			});
			if (!response.ok) return null;
			const data: unknown = await response.json();
			if (!isRecord(data) || !Array.isArray(data.templates)) return null;
			return data.templates.filter(
				(template): template is TTemplate =>
					isRecord(template) && typeof template.id === "string",
			);
		} catch {
			return null;
		}
	}

	private async serverSave({
		template,
	}: {
		template: TTemplate;
	}): Promise<boolean> {
		try {
			const response = await fetch(TEMPLATES_URL, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(template),
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	private async serverRemove({ id }: { id: string }): Promise<boolean> {
		try {
			const response = await fetch(
				`${TEMPLATES_URL}/${encodeURIComponent(id)}`,
				{ method: "DELETE" },
			);
			return response.ok;
		} catch {
			return false;
		}
	}

	// --------------------------------------------------------------- helpers

	private async localList(): Promise<TTemplate[]> {
		try {
			return await this.adapter.getAll();
		} catch {
			return [];
		}
	}

	/**
	 * Upgrade a template saved before the caption feature (give its text a
	 * `{title}` caption slot + auto-fit), persisting the upgrade best-effort so
	 * it only runs once.
	 */
	private migrateCaption({
		template,
		online,
	}: {
		template: TTemplate;
		online: boolean;
	}): TTemplate {
		if (!templateNeedsCaptionAutoFit({ template })) return template;
		const upgraded = withCaptionAutoFit({ template });
		if (online) {
			void this.serverSave({ template: upgraded });
		} else {
			void this.adapter
				.set({ key: upgraded.id, value: upgraded })
				.catch(() => {});
		}
		return upgraded;
	}

	private sortByNewest({
		templates,
	}: {
		templates: TTemplate[];
	}): TTemplate[] {
		return [...templates].sort(
			(a, b) =>
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
		);
	}

	// ------------------------------------------------------------------- API

	async list(): Promise<TTemplate[]> {
		const local = await this.localList();
		const server = await this.serverList();
		const online = server !== null;

		let base: TTemplate[];
		if (online) {
			// One-time global sync: push local-only templates up to the server.
			const serverIds = new Set(server.map((template) => template.id));
			const missing = local.filter(
				(template) => !serverIds.has(template.id),
			);
			if (missing.length > 0) {
				await Promise.all(
					missing.map((template) => this.serverSave({ template })),
				);
			}
			base = [...server, ...missing];
		} else {
			base = local;
		}

		const migrated = base.map((template) =>
			this.migrateCaption({ template, online }),
		);
		return this.sortByNewest({ templates: migrated });
	}

	async get({ id }: { id: string }): Promise<TTemplate | null> {
		const server = await this.serverList();
		if (server !== null) {
			const found = server.find((template) => template.id === id);
			if (found) return this.migrateCaption({ template: found, online: true });
		}
		const local = await this.adapter.get(id).catch(() => null);
		if (!local) return null;
		return this.migrateCaption({ template: local, online: false });
	}

	async save({ template }: { template: TTemplate }): Promise<void> {
		const savedToServer = await this.serverSave({ template });
		// Always keep a local copy so it survives (and can sync later) even if the
		// server was briefly unreachable.
		try {
			await this.adapter.set({ key: template.id, value: template });
		} catch {
			// If neither store accepted it, surface a failure to the caller.
			if (!savedToServer) throw new Error("Failed to save template");
		}
	}

	async remove({ id }: { id: string }): Promise<void> {
		await this.serverRemove({ id });
		await this.adapter.remove(id).catch(() => {});
	}
}

export const templateStorage = new TemplateStorage();
