import type { TProject } from "@/project/types";
import { CURRENT_PROJECT_VERSION } from "@/services/storage/migrations";
import { getProjectDurationFromScenes } from "@/timeline/scenes";
import type {
	TimelineElement,
	TimelineTrack,
	TScene,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";
import {
	mediaTimeFromSeconds,
	mediaTimeToSeconds,
	ZERO_MEDIA_TIME,
	type MediaTime,
} from "@/wasm";
import { coverScaleAdjust } from "./fit";
import { isSlotMediaId, type TemplateSlot, type TTemplate } from "./types";

export interface ApplyMediaInfo {
	width: number;
	height: number;
	/** seconds */
	duration: number;
	title: string;
	/** Optional caption; when non-empty it replaces {title}. */
	caption?: string;
}

type MediaElement = Extract<TimelineElement, { mediaId: string }>;

function isSlotElement(element: TimelineElement): element is MediaElement {
	return "mediaId" in element && isSlotMediaId({ mediaId: element.mediaId });
}

const VISUAL_STRETCH_TYPES = new Set(["text", "image", "graphic", "sticker"]);

/** Tolerance (seconds) for treating an overlay as spanning the whole clip. */
const FULL_SPAN_EPS_SEC = 0.05;

function scaleMediaTime({
	time,
	factor,
}: {
	time: MediaTime;
	factor: number;
}) {
	return mediaTimeFromSeconds({
		seconds: mediaTimeToSeconds({ time }) * factor,
	});
}

function stretchElement({
	element,
	factor,
	slotDurationSec,
	mediaDurationSec,
}: {
	element: TimelineElement;
	factor: number;
	slotDurationSec: number;
	mediaDurationSec: number;
}): TimelineElement {
	if (!VISUAL_STRETCH_TYPES.has(element.type)) {
		return element;
	}

	const startSec = mediaTimeToSeconds({ time: element.startTime });
	const endSec = startSec + mediaTimeToSeconds({ time: element.duration });

	// A full-span overlay — one that starts at the top and reaches (or overruns)
	// the template clip's end — is meant to last the whole video. Pin it to the
	// full media length so "as long as the media" holds even when factor ≈ 1 or
	// the template baked a duration longer than its own clip. Timed overlays
	// (intros, mid-clip callouts) keep their relative position via factor.
	const isFullSpan =
		mediaDurationSec > 0 &&
		startSec <= FULL_SPAN_EPS_SEC &&
		endSec >= slotDurationSec - FULL_SPAN_EPS_SEC;
	if (isFullSpan) {
		return {
			...element,
			startTime: ZERO_MEDIA_TIME,
			duration: mediaTimeFromSeconds({ seconds: mediaDurationSec }),
		};
	}

	if (factor === 1 || factor <= 0) {
		return element;
	}
	return {
		...element,
		startTime: scaleMediaTime({ time: element.startTime, factor }),
		duration: scaleMediaTime({ time: element.duration, factor }),
	};
}

function substituteTitle({
	element,
	title,
}: {
	element: TimelineElement;
	title: string;
}): TimelineElement {
	if (element.type !== "text" || title.length === 0) {
		return element;
	}
	const content = element.params.content;
	if (typeof content !== "string" || !content.includes("{title}")) {
		return element;
	}
	return {
		...element,
		params: { ...element.params, content: content.replaceAll("{title}", title) },
	};
}

function fillSlotElement({
	element,
	slot,
	mediaAssetId,
	media,
	canvasWidth,
	canvasHeight,
}: {
	element: TimelineElement;
	slot: TemplateSlot | undefined;
	mediaAssetId: string;
	media: ApplyMediaInfo;
	canvasWidth: number;
	canvasHeight: number;
}): TimelineElement {
	if (!isSlotElement(element)) {
		return element;
	}

	const scaleX = Number(element.params["transform.scaleX"] ?? 1);
	const scaleY = Number(element.params["transform.scaleY"] ?? 1);
	const adjusted = slot
		? coverScaleAdjust({
				canvasWidth,
				canvasHeight,
				sourceWidth: slot.sourceWidth,
				sourceHeight: slot.sourceHeight,
				scaleX,
				scaleY,
				newWidth: media.width,
				newHeight: media.height,
			})
		: { scaleX, scaleY };

	const duration = mediaTimeFromSeconds({ seconds: media.duration });

	return {
		...element,
		mediaId: mediaAssetId,
		duration,
		sourceDuration: duration,
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: {
			...element.params,
			"transform.scaleX": adjusted.scaleX,
			"transform.scaleY": adjusted.scaleY,
		},
	};
}

export function buildProjectFromTemplate({
	template,
	projectName,
	mediaAssetId,
	media,
}: {
	template: TTemplate;
	projectName: string;
	mediaAssetId: string;
	media: ApplyMediaInfo;
}): TProject {
	const canvasWidth = template.settings.canvasSize.width;
	const canvasHeight = template.settings.canvasSize.height;
	const slot = template.slots[0];

	const factor =
		slot && slot.sourceDuration > 0 ? media.duration / slot.sourceDuration : 1;
	const captionText =
		media.caption && media.caption.trim().length > 0
			? media.caption.trim()
			: media.title;

	const transformTrack = <T extends TimelineTrack>(track: T): T => {
		const sourceElements: readonly TimelineElement[] = track.elements;
		const elements = sourceElements.map((element) => {
			// Check slot-ness on the ORIGINAL element: fillSlotElement rewrites a
			// slot element's mediaId to the new asset id, after which
			// isSlotElement() would no longer recognize it.
			const wasSlot = isSlotElement(element);
			const filled = fillSlotElement({
				element,
				slot,
				mediaAssetId,
				media,
				canvasWidth,
				canvasHeight,
			});
			const stretched = wasSlot
				? filled
				: stretchElement({
						element: filled,
						factor,
						slotDurationSec: slot?.sourceDuration ?? 0,
						mediaDurationSec: media.duration,
					});
			const substituted = substituteTitle({
				element: stretched,
				title: captionText,
			});
			return { ...substituted, id: generateUUID() };
		});
		return { ...track, id: generateUUID(), elements } as T;
	};

	// Deep-clone so projects never share nested objects (params, effects) with
	// the stored template — built-ins are module-level constants.
	const templateScenes = structuredClone(template.scenes);

	const scenes: TScene[] = templateScenes.map((serializedScene) => ({
		id: generateUUID(),
		name: serializedScene.name,
		isMain: serializedScene.isMain,
		tracks: {
			main: transformTrack(serializedScene.tracks.main),
			overlay: serializedScene.tracks.overlay.map(transformTrack),
			audio: serializedScene.tracks.audio.map(transformTrack),
		},
		bookmarks: serializedScene.bookmarks,
		createdAt: new Date(),
		updatedAt: new Date(),
	}));

	const mainScene = scenes.find((scene) => scene.isMain) ?? scenes[0];

	return {
		metadata: {
			id: generateUUID(),
			name: projectName,
			thumbnail: undefined,
			duration: getProjectDurationFromScenes({ scenes }),
			createdAt: new Date(),
			updatedAt: new Date(),
		},
		scenes,
		currentSceneId: mainScene.id,
		settings: structuredClone(template.settings),
		version: CURRENT_PROJECT_VERSION,
	};
}
