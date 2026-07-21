import { describe, expect, test } from "bun:test";
import { buildProjectFromTemplate } from "../apply";
import { BUILTIN_TEMPLATES } from "../builtin";
import { MINIMAL_TEMPLATE, PODCAST_TEMPLATE } from "../builtin/definitions";
import { requireTextElement, requireVideoElement } from "./fixtures";

describe("built-in templates", () => {
	test("ship Podcast and Minimal", () => {
		expect(BUILTIN_TEMPLATES.map((template) => template.name)).toEqual([
			"Podcast",
			"Minimal",
		]);
		for (const template of BUILTIN_TEMPLATES) {
			expect(template.builtin).toBe(true);
			expect(template.slots).toHaveLength(1);
		}
	});

	test.each(BUILTIN_TEMPLATES.map((template) => [template.name, template]))(
		"%s applies cleanly to a 4k landscape video",
		(_name, template) => {
			const project = buildProjectFromTemplate({
				template,
				projectName: "Test",
				mediaAssetId: "asset-1",
				media: { width: 3840, height: 2160, duration: 300, title: "Hello" },
			});

			const main = requireVideoElement(project.scenes[0].tracks.main.elements[0]);
			expect(main.mediaId).toBe("asset-1");
			expect(main.duration).toBeGreaterThan(0);

			const textTrack = project.scenes[0].tracks.overlay.find(
				(track) => track.type === "text",
			);
			const title = requireTextElement(textTrack?.elements[0]);
			expect(title.params.content).toBe("Hello");

			expect(project.settings.canvasSize).toEqual({
				width: 1080,
				height: 1920,
			});
		},
	);

	test("does not mutate builtin constants across applies", () => {
		const before = JSON.stringify(BUILTIN_TEMPLATES);
		for (const template of BUILTIN_TEMPLATES) {
			buildProjectFromTemplate({
				template,
				projectName: "x",
				mediaAssetId: "a",
				media: { width: 100, height: 100, duration: 1, title: "t" },
			});
		}
		expect(JSON.stringify(BUILTIN_TEMPLATES)).toBe(before);
	});

	for (const template of [PODCAST_TEMPLATE, MINIMAL_TEMPLATE]) {
		test(`${template.name} title text opts into wrap + auto-resize`, () => {
			const scene = template.scenes[0];
			const textTrack = scene.tracks.overlay.find((t) => t.type === "text");
			const title = textTrack?.elements[0];
			expect(title?.type).toBe("text");
			const params = title?.type === "text" ? title.params : {};
			expect(Number(params.frameWidth)).toBeGreaterThan(0);
			expect(params["autoResize.enabled"]).toBe(true);
			expect(Number(params["autoResize.maxHeight"])).toBeGreaterThan(0);
			expect(Number(params["autoResize.minFontSize"])).toBeGreaterThan(0);
		});
	}
});
