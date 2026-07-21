import { FONT_SIZE_SCALE_REFERENCE } from "@/text/typography";
import type { SerializedScene } from "@/services/storage/types";
import type { TimelineElement } from "@/timeline/types";
import type { TTemplate } from "./types";

/**
 * Turns an arbitrary saved template into one whose caption behaves like the
 * built-ins: the primary text element becomes the `{title}` caption slot and
 * every text element gets wrap + shrink-to-fit so a typed caption of any length
 * wraps and resizes instead of overflowing.
 *
 * Without this, "Save current project as template" captured text verbatim, so a
 * user template whose text was literal (no `{title}`) never received the typed
 * caption, and none of its text had `frameWidth`/`autoResize` set.
 */

const TITLE_PLACEHOLDER = "{title}";

/** Fraction of the canvas the caption box may span. */
const WRAP_WIDTH_RATIO = 0.9;
const MAX_HEIGHT_RATIO = 0.28;
const MIN_FONT_SIZE_RATIO = 0.35;

type ParamRecord = Record<string, unknown>;

function sceneElements(scene: SerializedScene): TimelineElement[] {
	const tracks = [
		scene.tracks.main,
		...scene.tracks.overlay,
		...scene.tracks.audio,
	];
	const elements: TimelineElement[] = [];
	for (const track of tracks) {
		for (const element of track.elements as readonly TimelineElement[]) {
			elements.push(element);
		}
	}
	return elements;
}

function isTextElement(element: TimelineElement): boolean {
	return element.type === "text";
}

function textIsAutoFit(element: TimelineElement): boolean {
	return (element.params as ParamRecord)["autoResize.enabled"] === true;
}

/**
 * True when the template has text but none of it is set up for auto-fit — i.e.
 * it predates the caption feature (or was hand-authored without it) and should
 * be upgraded on load.
 */
export function templateNeedsCaptionAutoFit({
	template,
}: {
	template: TTemplate;
}): boolean {
	let hasText = false;
	for (const scene of template.scenes) {
		for (const element of sceneElements(scene)) {
			if (!isTextElement(element)) continue;
			hasText = true;
			if (textIsAutoFit(element)) return false;
		}
	}
	return hasText;
}

function autoFitParams({
	fontSize,
	canvasWidth,
	canvasHeight,
}: {
	fontSize: number;
	canvasWidth: number;
	canvasHeight: number;
}): { frameWidth: number; maxHeight: number; minFontSize: number } {
	// frameWidth/maxHeight are reference units: rendered px = value × canvasHeight / 90.
	const frameWidth = Math.max(
		1,
		Math.round(
			(WRAP_WIDTH_RATIO * canvasWidth * FONT_SIZE_SCALE_REFERENCE) /
				canvasHeight,
		),
	);
	const maxHeight = Math.max(
		1,
		Math.round(MAX_HEIGHT_RATIO * FONT_SIZE_SCALE_REFERENCE),
	);
	const minFontSize = Math.max(
		1,
		Math.round(fontSize * MIN_FONT_SIZE_RATIO * 10) / 10,
	);
	return { frameWidth, maxHeight, minFontSize };
}

/**
 * Returns a deep clone of `template` with the caption slot + auto-fit applied.
 * The first text element (traversal order: each scene's main, overlay, then
 * audio tracks) becomes the `{title}` caption; every text element gains
 * `frameWidth` + `autoResize.*` unless it already has them.
 */
export function withCaptionAutoFit({
	template,
}: {
	template: TTemplate;
}): TTemplate {
	const clone = structuredClone(template);
	const canvasWidth = clone.settings.canvasSize.width;
	const canvasHeight = clone.settings.canvasSize.height;
	let primaryAssigned = false;

	for (const scene of clone.scenes) {
		for (const element of sceneElements(scene)) {
			if (!isTextElement(element)) continue;
			const params = element.params as ParamRecord;
			const fontSize =
				typeof params.fontSize === "number" ? params.fontSize : 15;
			const fit = autoFitParams({ fontSize, canvasWidth, canvasHeight });

			if (typeof params.frameWidth !== "number" || params.frameWidth <= 0) {
				params.frameWidth = fit.frameWidth;
			}
			if (params["autoResize.enabled"] !== true) {
				params["autoResize.enabled"] = true;
				params["autoResize.maxHeight"] = fit.maxHeight;
				params["autoResize.minFontSize"] = fit.minFontSize;
			}

			if (!primaryAssigned) {
				primaryAssigned = true;
				const content =
					typeof params.content === "string" ? params.content : "";
				if (!content.includes(TITLE_PLACEHOLDER)) {
					params.content = TITLE_PLACEHOLDER;
				}
			}
		}
	}

	return clone;
}
