import type { SerializedScene } from "@/services/storage/types";
import type {
	GraphicElement,
	TextElement,
	VideoElement,
} from "@/timeline/types";
import { mediaTimeFromSeconds, ZERO_MEDIA_TIME } from "@/wasm";
import {
	MAIN_SLOT_ID,
	slotMediaId,
	TEMPLATE_VERSION,
	type TTemplate,
} from "../types";
import {
	boxTransformParams,
	BUILTIN_CANVAS,
	BUILTIN_SLOT_SOURCE,
	rectangleBoxParams,
} from "./geometry";

const SLOT_DURATION = mediaTimeFromSeconds({
	seconds: BUILTIN_SLOT_SOURCE.durationSeconds,
});

const BASE_TIMING = {
	startTime: ZERO_MEDIA_TIME,
	duration: SLOT_DURATION,
	trimStart: ZERO_MEDIA_TIME,
	trimEnd: ZERO_MEDIA_TIME,
};

function slotVideoElement({
	id,
	box,
}: {
	id: string;
	box: { x: number; y: number; width: number; height: number };
}): VideoElement {
	return {
		id,
		type: "video",
		name: "Video",
		mediaId: slotMediaId({ slotId: MAIN_SLOT_ID }),
		...BASE_TIMING,
		sourceDuration: SLOT_DURATION,
		params: {
			...boxTransformParams({
				sourceWidth: BUILTIN_SLOT_SOURCE.width,
				sourceHeight: BUILTIN_SLOT_SOURCE.height,
				...box,
			}),
			opacity: 1,
			blendMode: "normal",
		},
	};
}

function titleTextElement({
	id,
	fontSize,
	centerY,
	maxHeight,
}: {
	id: string;
	fontSize: number;
	centerY: number;
	maxHeight: number;
}): TextElement {
	return {
		id,
		type: "text",
		name: "Title",
		...BASE_TIMING,
		params: {
			content: "{title}",
			fontFamily: "Arial",
			fontSize,
			color: "#ffffff",
			textAlign: "center",
			fontWeight: "bold",
			fontStyle: "normal",
			textDecoration: "none",
			letterSpacing: 0,
			lineHeight: 1.2,
			// ~90% of the 1080px canvas in reference units:
			// 0.9 × 1080 × 90 / 1920 ≈ 46.
			frameWidth: 46,
			"autoResize.enabled": true,
			"autoResize.maxHeight": maxHeight,
			"autoResize.minFontSize": Math.round(fontSize * 0.4 * 10) / 10,
			"background.enabled": false,
			"background.color": "#000000",
			"background.cornerRadius": 0,
			"background.paddingX": 30,
			"background.paddingY": 42,
			"background.offsetX": 0,
			"background.offsetY": 0,
			"transform.positionX": 0,
			"transform.positionY": centerY - BUILTIN_CANVAS.height / 2,
			"transform.scaleX": 1,
			"transform.scaleY": 1,
			"transform.rotate": 0,
			opacity: 1,
			blendMode: "normal",
		},
	};
}

function rectangleElement({
	id,
	name,
	box,
	fill,
	opacity,
}: {
	id: string;
	name: string;
	box: { x: number; y: number; width: number; height: number };
	fill: string;
	opacity: number;
}): GraphicElement {
	return {
		id,
		type: "graphic",
		name,
		definitionId: "rectangle",
		...BASE_TIMING,
		params: rectangleBoxParams({ ...box, fill, opacity }),
	};
}

function builtinScene({
	id,
	mainElement,
	textElement,
	graphicElements,
}: {
	id: string;
	mainElement: VideoElement;
	textElement: TextElement;
	graphicElements: GraphicElement[];
}): SerializedScene {
	return {
		id,
		name: "Main scene",
		isMain: true,
		tracks: {
			main: {
				id: `${id}-track-main`,
				name: "Main Track",
				type: "video",
				muted: false,
				hidden: false,
				elements: [mainElement],
			},
			overlay: [
				{
					id: `${id}-track-text`,
					name: "Text",
					type: "text",
					hidden: false,
					elements: [textElement],
				},
				{
					id: `${id}-track-graphics`,
					name: "Graphics",
					type: "graphic",
					hidden: false,
					elements: graphicElements,
				},
			],
			audio: [],
		},
		bookmarks: [],
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	};
}

const BUILTIN_BASE = {
	settings: {
		fps: { numerator: 30, denominator: 1 },
		canvasSize: BUILTIN_CANVAS,
		canvasSizeMode: "preset" as const,
		background: { type: "color" as const, color: "#000000" },
	},
	slots: [
		{
			id: MAIN_SLOT_ID,
			kind: "video" as const,
			sourceWidth: BUILTIN_SLOT_SOURCE.width,
			sourceHeight: BUILTIN_SLOT_SOURCE.height,
			sourceDuration: BUILTIN_SLOT_SOURCE.durationSeconds,
		},
	],
	version: TEMPLATE_VERSION,
	builtin: true,
	createdAt: "2026-01-01T00:00:00.000Z",
};

/** Adapted from autoclipper templates/builtin/podcast.json. */
export const PODCAST_TEMPLATE: TTemplate = {
	...BUILTIN_BASE,
	id: "builtin-podcast",
	name: "Podcast",
	scenes: [
		builtinScene({
			id: "builtin-podcast-scene",
			mainElement: slotVideoElement({
				id: "builtin-podcast-video",
				box: { x: 0, y: 0, width: 1080, height: 1920 },
			}),
			textElement: titleTextElement({
				id: "builtin-podcast-title",
				// Rendered px = fontSize * canvasHeight / 90 (FONT_SIZE_SCALE_REFERENCE),
				// so 4 ≈ 85px on the 1920-high canvas (autoclipper used 68px absolute).
				fontSize: 4,
				centerY: 1520,
				maxHeight: 19,
			}),
			graphicElements: [
				rectangleElement({
					id: "builtin-podcast-bar",
					name: "Lower third",
					box: { x: 0, y: 1400, width: 1080, height: 520 },
					fill: "#000000",
					opacity: 0.82,
				}),
			],
		}),
	],
};

/** Adapted from autoclipper templates/builtin/minimal.json. */
export const MINIMAL_TEMPLATE: TTemplate = {
	...BUILTIN_BASE,
	id: "builtin-minimal",
	name: "Minimal",
	scenes: [
		builtinScene({
			id: "builtin-minimal-scene",
			mainElement: slotVideoElement({
				id: "builtin-minimal-video",
				box: { x: 54, y: 686.625, width: 972, height: 546.75 },
			}),
			textElement: titleTextElement({
				id: "builtin-minimal-title",
				fontSize: 3,
				centerY: 200,
				maxHeight: 10,
			}),
			graphicElements: [
				rectangleElement({
					id: "builtin-minimal-bg",
					name: "Background",
					box: { x: 0, y: 0, width: 1080, height: 1920 },
					fill: "#000000",
					opacity: 1,
				}),
			],
		}),
	],
};
