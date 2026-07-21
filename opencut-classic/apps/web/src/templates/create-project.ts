import type { MediaAsset } from "@/media/types";
import { processMediaAssets } from "@/media/processing";
import { storageService } from "@/services/storage/service";
import { generateUUID } from "@/utils/id";
import { buildProjectFromTemplate } from "./apply";
import type { TTemplate } from "./types";

function stripExtension({ name }: { name: string }): string {
	return name.replace(/\.[^.]+$/, "");
}

async function persistProjectFromTemplate({
	template,
	asset,
	title,
	caption,
}: {
	template: TTemplate;
	asset: MediaAsset;
	title: string;
	caption?: string;
}): Promise<string> {
	const project = buildProjectFromTemplate({
		template,
		projectName: title || template.name,
		mediaAssetId: asset.id,
		media: {
			width: asset.width ?? 0,
			height: asset.height ?? 0,
			duration: asset.duration ?? 0,
			title,
			caption,
		},
	});

	await storageService.saveProject({ project });
	await storageService.saveMediaAsset({
		projectId: project.metadata.id,
		mediaAsset: asset,
	});

	return project.metadata.id;
}

/** New project from a template + an existing library asset. */
export async function createProjectFromTemplateAsset({
	template,
	asset,
	caption,
}: {
	template: TTemplate;
	asset: MediaAsset;
	caption?: string;
}): Promise<string> {
	return persistProjectFromTemplate({
		template,
		asset,
		title: stripExtension({ name: asset.name }),
		caption,
	});
}

/** New project from a template + a freshly downloaded file. */
export async function createProjectFromTemplateFile({
	template,
	file,
	title,
	caption,
}: {
	template: TTemplate;
	file: File;
	title: string;
	caption?: string;
}): Promise<string> {
	const [processed] = await processMediaAssets({ files: [file] });
	if (!processed) {
		throw new Error("Could not process the downloaded video");
	}
	const asset: MediaAsset = { ...processed, id: generateUUID() };
	return persistProjectFromTemplate({ template, asset, title, caption });
}
