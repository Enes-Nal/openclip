import type { MediaAsset } from "@/media/types";
import type { TProject } from "@/project/types";
import type {
	AudioTrack,
	TextElement,
	TimelineElement,
	TimelineTrack,
	TScene,
	VideoElement,
	VideoTrack,
	GraphicTrack,
	ImageElement,
	LibraryAudioElement,
} from "@/timeline/types";
import { mediaTimeFromSeconds, ZERO_MEDIA_TIME } from "@/wasm";

export const MAIN_MEDIA_ID = "m1";
export const OTHER_MEDIA_ID = "m2";

export function requireVideoElement(
	element: TimelineElement | undefined,
): VideoElement {
	if (!element || element.type !== "video") {
		throw new Error("expected a video element");
	}
	return element;
}

export function requireTextElement(
	element: TimelineElement | undefined,
): TextElement {
	if (!element || element.type !== "text") {
		throw new Error("expected a text element");
	}
	return element;
}

export function requireVideoTrack(
	track: TimelineTrack | undefined,
): VideoTrack {
	if (!track || track.type !== "video") {
		throw new Error("expected a video track");
	}
	return track;
}

export function buildMainVideoElement(
	overrides: Partial<VideoElement> = {},
): VideoElement {
	return {
		id: "el-video-main",
		type: "video",
		name: "Main clip",
		mediaId: MAIN_MEDIA_ID,
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTimeFromSeconds({ seconds: 45 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		sourceDuration: mediaTimeFromSeconds({ seconds: 45 }),
		params: {
			"transform.positionX": 0,
			"transform.positionY": 0,
			"transform.scaleX": 1,
			"transform.scaleY": 1,
			"transform.rotate": 0,
			opacity: 1,
		},
		...overrides,
	};
}

export function buildTitleTextElement(
	overrides: Partial<TextElement> = {},
): TextElement {
	return {
		id: "el-text-title",
		type: "text",
		name: "Title",
		startTime: mediaTimeFromSeconds({ seconds: 1 }),
		duration: mediaTimeFromSeconds({ seconds: 5 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: {
			content: "{title}",
			fontSize: 68,
			color: "#ffffff",
			"transform.positionX": 0,
			"transform.positionY": 520,
			"transform.scaleX": 1,
			"transform.scaleY": 1,
			"transform.rotate": 0,
			opacity: 1,
		},
		...overrides,
	};
}

export function buildOverlayImageElement(
	overrides: Partial<ImageElement> = {},
): ImageElement {
	return {
		id: "el-image-logo",
		type: "image",
		name: "Logo",
		mediaId: OTHER_MEDIA_ID,
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTimeFromSeconds({ seconds: 10 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: {},
		...overrides,
	};
}

export function buildLibraryAudioElement(): LibraryAudioElement {
	return {
		id: "el-audio-music",
		type: "audio",
		sourceType: "library",
		sourceUrl: "https://example.com/music.mp3",
		name: "Music",
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTimeFromSeconds({ seconds: 30 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: { volume: 0 },
	};
}

export function buildFixtureProject(): TProject {
	const mainTrack: VideoTrack = {
		id: "track-main",
		name: "Main Track",
		type: "video",
		muted: false,
		hidden: false,
		elements: [buildMainVideoElement()],
	};

	const overlayVideoTrack: VideoTrack = {
		id: "track-overlay-video",
		name: "Overlay video",
		type: "video",
		muted: false,
		hidden: false,
		elements: [
			buildOverlayImageElement(),
			buildMainVideoElement({
				id: "el-video-pip",
				name: "PiP copy",
				startTime: mediaTimeFromSeconds({ seconds: 2 }),
			}),
		],
	};

	const textTrack: GraphicTrack = {
		id: "track-graphics",
		name: "Graphics",
		type: "graphic",
		hidden: false,
		elements: [],
	};

	const audioTrack: AudioTrack = {
		id: "track-audio",
		name: "Audio",
		type: "audio",
		muted: false,
		elements: [buildLibraryAudioElement()],
	};

	const scene: TScene = {
		id: "scene-1",
		name: "Main scene",
		isMain: true,
		tracks: {
			main: mainTrack,
			overlay: [
				overlayVideoTrack,
				{
					id: "track-text",
					name: "Text",
					type: "text",
					hidden: false,
					elements: [buildTitleTextElement()],
				},
				textTrack,
			],
			audio: [audioTrack],
		},
		bookmarks: [],
		createdAt: new Date("2026-01-01T00:00:00Z"),
		updatedAt: new Date("2026-01-02T00:00:00Z"),
	};

	return {
		metadata: {
			id: "project-1",
			name: "Fixture project",
			thumbnail: "data:image/png;base64,abc",
			duration: mediaTimeFromSeconds({ seconds: 45 }),
			createdAt: new Date("2026-01-01T00:00:00Z"),
			updatedAt: new Date("2026-01-02T00:00:00Z"),
		},
		scenes: [scene],
		currentSceneId: "scene-1",
		settings: {
			fps: { numerator: 30, denominator: 1 },
			canvasSize: { width: 1080, height: 1920 },
			canvasSizeMode: "preset",
			background: { type: "color", color: "#000000" },
		},
		version: 1,
	};
}

export function buildFixtureMediaAssets(): Pick<
	MediaAsset,
	"id" | "width" | "height" | "duration"
>[] {
	return [
		{ id: MAIN_MEDIA_ID, width: 1920, height: 1080, duration: 45 },
		{ id: OTHER_MEDIA_ID, width: 512, height: 512, duration: undefined },
	];
}
