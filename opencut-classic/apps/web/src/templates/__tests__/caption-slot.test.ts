import { describe, expect, test } from "bun:test";
import type { SerializedScene } from "@/services/storage/types";
import type { TextElement } from "@/timeline/types";
import { mediaTimeFromSeconds, ZERO_MEDIA_TIME } from "@/wasm";
import {
	templateNeedsCaptionAutoFit,
	withCaptionAutoFit,
} from "../caption-slot";
import { TEMPLATE_VERSION, type TTemplate } from "../types";

function textElement(overrides: Partial<TextElement> = {}): TextElement {
	return {
		id: "el-text",
		type: "text",
		name: "Title",
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTimeFromSeconds({ seconds: 5 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: { content: "Me at the zoo", fontSize: 4 },
		...overrides,
	};
}

function scene(elements: TextElement[]): SerializedScene {
	return {
		id: "scene-1",
		name: "Main scene",
		isMain: true,
		tracks: {
			main: {
				id: "track-main",
				name: "Main Track",
				type: "video",
				muted: false,
				hidden: false,
				elements: [],
			},
			overlay: [
				{
					id: "track-text",
					name: "Text",
					type: "text",
					hidden: false,
					elements,
				},
			],
			audio: [],
		},
		bookmarks: [],
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
	};
}

function template(elements: TextElement[]): TTemplate {
	return {
		id: "user-template-1",
		name: "My Zoo Layout",
		settings: {
			fps: { numerator: 30, denominator: 1 },
			canvasSize: { width: 1080, height: 1920 },
			canvasSizeMode: "preset",
			background: { type: "color", color: "#000000" },
		},
		scenes: [scene(elements)],
		slots: [
			{
				id: "main",
				kind: "video",
				sourceWidth: 1920,
				sourceHeight: 1080,
				sourceDuration: 45,
			},
		],
		version: TEMPLATE_VERSION,
		createdAt: "2026-01-01T00:00:00.000Z",
	};
}

function firstText(t: TTemplate): TextElement {
	const el = t.scenes[0].tracks.overlay[0].elements[0];
	if (el.type !== "text") throw new Error("expected text");
	return el;
}

describe("templateNeedsCaptionAutoFit", () => {
	test("true for literal text without auto-fit", () => {
		expect(
			templateNeedsCaptionAutoFit({ template: template([textElement()]) }),
		).toBe(true);
	});

	test("false when a text element already has auto-fit", () => {
		expect(
			templateNeedsCaptionAutoFit({
				template: template([
					textElement({
						params: { content: "{title}", "autoResize.enabled": true },
					}),
				]),
			}),
		).toBe(false);
	});

	test("false when there is no text at all", () => {
		expect(templateNeedsCaptionAutoFit({ template: template([]) })).toBe(false);
	});
});

describe("withCaptionAutoFit", () => {
	test("makes the primary text the {title} caption and adds auto-fit", () => {
		const result = withCaptionAutoFit({ template: template([textElement()]) });
		const text = firstText(result);
		expect(text.params.content).toBe("{title}");
		// 0.9 × 1080 × 90 / 1920 = 45.5 → 46
		expect(text.params.frameWidth).toBe(46);
		expect(text.params["autoResize.enabled"]).toBe(true);
		// round(0.28 × 90) = 25
		expect(text.params["autoResize.maxHeight"]).toBe(25);
		// round(4 × 0.35 × 10)/10 = 1.4
		expect(text.params["autoResize.minFontSize"]).toBe(1.4);
	});

	test("preserves an existing {title} placeholder in the primary text", () => {
		const result = withCaptionAutoFit({
			template: template([
				textElement({ params: { content: "Hi {title}!", fontSize: 4 } }),
			]),
		});
		expect(firstText(result).params.content).toBe("Hi {title}!");
	});

	test("secondary text keeps its content but still gets auto-fit", () => {
		const result = withCaptionAutoFit({
			template: template([
				textElement({ id: "primary" }),
				textElement({
					id: "secondary",
					params: { content: "Subscribe", fontSize: 3 },
				}),
			]),
		});
		const secondary = result.scenes[0].tracks.overlay[0].elements[1];
		if (secondary.type !== "text") throw new Error("expected text");
		expect(secondary.params.content).toBe("Subscribe");
		expect(secondary.params["autoResize.enabled"]).toBe(true);
		expect(secondary.params["autoResize.minFontSize"]).toBe(1); // 3×0.35 ≈ 1.05 (float 1.0499…) → 1.0, floored at 1
	});

	test("does not mutate the input template", () => {
		const input = template([textElement()]);
		withCaptionAutoFit({ template: input });
		expect(firstText(input).params.content).toBe("Me at the zoo");
		expect(firstText(input).params.frameWidth).toBeUndefined();
	});
});
