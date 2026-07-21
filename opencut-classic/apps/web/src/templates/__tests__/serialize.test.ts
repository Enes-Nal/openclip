import { describe, expect, test } from "bun:test";
import { createTemplateFromProject } from "../serialize";
import { slotMediaId, MAIN_SLOT_ID } from "../types";
import {
	buildFixtureMediaAssets,
	buildFixtureProject,
	MAIN_MEDIA_ID,
	requireTextElement,
	requireVideoElement,
	requireVideoTrack,
} from "./fixtures";

function createFixtureTemplate() {
	const result = createTemplateFromProject({
		project: buildFixtureProject(),
		mediaAssets: buildFixtureMediaAssets(),
		name: "My template",
	});
	if ("error" in result) {
		throw new Error(`Unexpected error: ${result.error}`);
	}
	return result;
}

describe("createTemplateFromProject", () => {
	test("errors when the main track has no video element", () => {
		const project = buildFixtureProject();
		project.scenes[0].tracks.main.elements = [];
		const result = createTemplateFromProject({
			project,
			mediaAssets: buildFixtureMediaAssets(),
			name: "x",
		});
		expect(result).toEqual({ error: "NO_MAIN_VIDEO" });
	});

	test("creates a single video slot from the main asset's metadata", () => {
		const { template } = createFixtureTemplate();
		expect(template.slots).toEqual([
			{
				id: MAIN_SLOT_ID,
				kind: "video",
				sourceWidth: 1920,
				sourceHeight: 1080,
				sourceDuration: 45,
			},
		]);
	});

	test("rewires every element referencing the main asset to the slot", () => {
		const { template } = createFixtureTemplate();
		const scene = template.scenes[0];
		const mainElement = requireVideoElement(scene.tracks.main.elements[0]);
		expect(mainElement.mediaId).toBe(slotMediaId({ slotId: MAIN_SLOT_ID }));

		const overlayVideoTrack = requireVideoTrack(
			scene.tracks.overlay.find((track) => track.id === "track-overlay-video"),
		);
		const pip = requireVideoElement(
			overlayVideoTrack.elements.find(
				(element) => element.id === "el-video-pip",
			),
		);
		expect(pip.mediaId).toBe(slotMediaId({ slotId: MAIN_SLOT_ID }));
		expect(pip.startTime).toBe(mainElementStartOffsetOfPip());

		function mainElementStartOffsetOfPip() {
			const source = buildFixtureProject();
			const track = requireVideoTrack(
				source.scenes[0].tracks.overlay.find(
					(t) => t.id === "track-overlay-video",
				),
			);
			const el = track.elements.find((e) => e.id === "el-video-pip");
			if (!el) throw new Error("fixture missing pip");
			return el.startTime;
		}
	});

	test("drops elements referencing other media and counts them", () => {
		const { template, excludedElementCount } = createFixtureTemplate();
		expect(excludedElementCount).toBe(1);
		const scene = template.scenes[0];
		const overlayVideoTrack = requireVideoTrack(
			scene.tracks.overlay.find((track) => track.id === "track-overlay-video"),
		);
		expect(
			overlayVideoTrack.elements.some(
				(element) => element.id === "el-image-logo",
			),
		).toBe(false);
	});

	test("keeps text and library-audio elements verbatim", () => {
		const { template } = createFixtureTemplate();
		const scene = template.scenes[0];
		const textTrack = scene.tracks.overlay.find(
			(track) => track.id === "track-text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("{title}");
		expect(text.params.fontSize).toBe(68);

		const audio = scene.tracks.audio[0].elements[0];
		expect(audio).toMatchObject({
			id: "el-audio-music",
			sourceType: "library",
			sourceUrl: "https://example.com/music.mp3",
		});
	});

	test("serializes dates to ISO strings and copies settings + thumbnail", () => {
		const { template } = createFixtureTemplate();
		expect(template.scenes[0].createdAt).toBe("2026-01-01T00:00:00.000Z");
		expect(template.settings.canvasSize).toEqual({
			width: 1080,
			height: 1920,
		});
		expect(template.thumbnail).toBe("data:image/png;base64,abc");
		expect(template.name).toBe("My template");
		expect(template.version).toBe(1);
		expect(template.builtin).toBeUndefined();
	});

	test("does not mutate the source project", () => {
		const project = buildFixtureProject();
		const before = JSON.stringify(project);
		createTemplateFromProject({
			project,
			mediaAssets: buildFixtureMediaAssets(),
			name: "x",
		});
		expect(JSON.stringify(project)).toBe(before);
	});

	test("slot media asset missing from library still yields slot with zeroed source info", () => {
		const result = createTemplateFromProject({
			project: buildFixtureProject(),
			mediaAssets: buildFixtureMediaAssets().filter(
				(asset) => asset.id !== MAIN_MEDIA_ID,
			),
			name: "x",
		});
		if ("error" in result) throw new Error("unexpected error");
		expect(result.template.slots[0]).toMatchObject({
			sourceWidth: 0,
			sourceHeight: 0,
			sourceDuration: 0,
		});
	});
});
