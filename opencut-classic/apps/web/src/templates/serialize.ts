import type { MediaAsset } from "@/media/types";
import type { TProject } from "@/project/types";
import type { SerializedScene } from "@/services/storage/types";
import type { TimelineElement, TimelineTrack } from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import { withCaptionAutoFit } from "./caption-slot";
import {
	MAIN_SLOT_ID,
	slotMediaId,
	TEMPLATE_VERSION,
	type TemplateSlot,
	type TTemplate,
} from "./types";

type SlotSourceInfo = Pick<MediaAsset, "id" | "width" | "height" | "duration">;

type MediaElement = Extract<TimelineElement, { mediaId: string }>;

function hasMediaId(element: TimelineElement): element is MediaElement {
	return "mediaId" in element;
}

function transformTrack<T extends TimelineTrack>({
	track,
	mainMediaId,
	onExcluded,
}: {
	track: T;
	mainMediaId: string;
	onExcluded: () => void;
}): T {
	const sourceElements: readonly TimelineElement[] = track.elements;
	const elements = sourceElements.flatMap(
		(element): TimelineElement[] => {
			if (!hasMediaId(element)) {
				if (element.type === "audio") {
					const { buffer: _buffer, ...rest } = element;
					return [rest];
				}
				return [element];
			}
			if (element.mediaId === mainMediaId) {
				return [
					{ ...element, mediaId: slotMediaId({ slotId: MAIN_SLOT_ID }) },
				];
			}
			onExcluded();
			return [];
		},
	);

	 
	return { ...track, elements } as T;
}

export function createTemplateFromProject({
	project,
	mediaAssets,
	name,
}: {
	project: TProject;
	mediaAssets: SlotSourceInfo[];
	name: string;
}): { template: TTemplate; excludedElementCount: number } | { error: "NO_MAIN_VIDEO" } {
	const mainScene =
		project.scenes.find((scene) => scene.id === project.currentSceneId) ??
		project.scenes.find((scene) => scene.isMain) ??
		project.scenes[0];
	const mainElement = mainScene?.tracks.main.elements.find(hasMediaId);
	if (!mainScene || !mainElement) {
		return { error: "NO_MAIN_VIDEO" };
	}

	const mainMediaId = mainElement.mediaId;
	const mainAsset = mediaAssets.find((asset) => asset.id === mainMediaId);

	const slot: TemplateSlot = {
		id: MAIN_SLOT_ID,
		kind: "video",
		sourceWidth: mainAsset?.width ?? 0,
		sourceHeight: mainAsset?.height ?? 0,
		sourceDuration: mainAsset?.duration ?? 0,
	};

	let excludedElementCount = 0;
	const onExcluded = () => {
		excludedElementCount += 1;
	};

	const scenes: SerializedScene[] = project.scenes.map((scene) => ({
		id: scene.id,
		name: scene.name,
		isMain: scene.isMain,
		tracks: {
			main: transformTrack({ track: scene.tracks.main, mainMediaId, onExcluded }),
			overlay: scene.tracks.overlay.map((track) =>
				transformTrack({ track, mainMediaId, onExcluded }),
			),
			audio: scene.tracks.audio.map((track) =>
				transformTrack({ track, mainMediaId, onExcluded }),
			),
		},
		bookmarks: scene.bookmarks,
		createdAt: scene.createdAt.toISOString(),
		updatedAt: scene.updatedAt.toISOString(),
	}));

	const template: TTemplate = {
		id: generateUUID(),
		name,
		thumbnail: project.metadata.thumbnail,
		settings: structuredClone(project.settings),
		scenes: structuredClone(scenes),
		slots: [slot],
		version: TEMPLATE_VERSION,
		createdAt: new Date().toISOString(),
	};

	// Make the primary text a `{title}` caption slot and give all text wrap +
	// shrink-to-fit, so a caption typed on apply appears and auto-sizes even
	// though the source project's text was literal.
	return {
		template: withCaptionAutoFit({ template }),
		excludedElementCount,
	};
}
