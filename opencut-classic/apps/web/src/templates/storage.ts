import { IndexedDBAdapter } from "@/services/storage/indexeddb-adapter";
import { BUILTIN_TEMPLATES } from "./builtin";
import {
	templateNeedsCaptionAutoFit,
	withCaptionAutoFit,
} from "./caption-slot";
import type { TTemplate } from "./types";

class TemplateStorage {
	private adapter = new IndexedDBAdapter<TTemplate>({
		dbName: "video-editor-templates",
		storeName: "templates",
		version: 1,
	});

	/**
	 * Upgrade a user template saved before the caption feature: give its text a
	 * `{title}` caption slot + auto-fit and persist the result so it only runs
	 * once. Built-ins are already set up and never touched.
	 */
	private async migrateIfNeeded(template: TTemplate): Promise<TTemplate> {
		if (template.builtin) return template;
		if (!templateNeedsCaptionAutoFit({ template })) return template;
		const upgraded = withCaptionAutoFit({ template });
		try {
			await this.adapter.set({ key: upgraded.id, value: upgraded });
		} catch {
			// Fall back to the in-memory upgrade if the write fails.
		}
		return upgraded;
	}

	async list(): Promise<TTemplate[]> {
		const ids = await this.adapter.list();
		const userTemplates: TTemplate[] = [];
		for (const id of ids) {
			const template = await this.adapter.get(id);
			if (template) {
				userTemplates.push(await this.migrateIfNeeded(template));
			}
		}
		userTemplates.sort(
			(a, b) =>
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
		);
		return [...BUILTIN_TEMPLATES, ...userTemplates];
	}

	async get({ id }: { id: string }): Promise<TTemplate | null> {
		const builtin = BUILTIN_TEMPLATES.find((template) => template.id === id);
		if (builtin) return builtin;
		const template = await this.adapter.get(id);
		if (!template) return null;
		return this.migrateIfNeeded(template);
	}

	async save({ template }: { template: TTemplate }): Promise<void> {
		if (template.builtin) {
			throw new Error("Built-in templates cannot be overwritten");
		}
		await this.adapter.set({ key: template.id, value: template });
	}

	async remove({ id }: { id: string }): Promise<void> {
		if (BUILTIN_TEMPLATES.some((template) => template.id === id)) {
			throw new Error("Built-in templates cannot be deleted");
		}
		await this.adapter.remove(id);
	}
}

export const templateStorage = new TemplateStorage();
