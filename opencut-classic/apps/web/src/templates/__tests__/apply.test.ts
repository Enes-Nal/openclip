import { describe, expect, test } from "bun:test";
import { mediaTimeFromSeconds, ZERO_MEDIA_TIME } from "@/wasm";
import { buildProjectFromTemplate } from "../apply";
import { createTemplateFromProject } from "../serialize";
import type { TTemplate } from "../types";
import {
	buildFixtureMediaAssets,
	buildFixtureProject,
	requireTextElement,
	requireVideoElement,
	requireVideoTrack,
} from "./fixtures";

const NEW_MEDIA = {
	width: 1080,
	height: 1920,
	duration: 720,
	title: "My new episode",
};

function createFixtureTemplate(): TTemplate {
	const result = createTemplateFromProject({
		project: buildFixtureProject(),
		mediaAssets: buildFixtureMediaAssets(),
		name: "Fixture template",
	});
	if ("error" in result) throw new Error("fixture template failed");
	return result.template;
}

function applyFixture() {
	return buildProjectFromTemplate({
		template: createFixtureTemplate(),
		projectName: "From template",
		mediaAssetId: "new-asset-1",
		media: NEW_MEDIA,
	});
}

function findMainElement(project: ReturnType<typeof applyFixture>) {
	return requireVideoElement(project.scenes[0].tracks.main.elements[0]);
}

describe("buildProjectFromTemplate", () => {
	test("regenerates all ids", () => {
		const template = createFixtureTemplate();
		const project = applyFixture();

		expect(project.metadata.id).not.toBe("project-1");
		expect(project.scenes[0].id).not.toBe(template.scenes[0].id);
		expect(project.scenes[0].tracks.main.id).not.toBe(
			template.scenes[0].tracks.main.id,
		);
		expect(findMainElement(project).id).not.toBe("el-video-main");
		expect(project.currentSceneId).toBe(project.scenes[0].id);
	});

	test("fills the slot: full new duration, zero trims, preserved startTime", () => {
		const project = applyFixture();
		const main = findMainElement(project);

		expect(main.mediaId).toBe("new-asset-1");
		expect(main.duration).toBe(mediaTimeFromSeconds({ seconds: 720 }));
		expect(main.sourceDuration).toBe(mediaTimeFromSeconds({ seconds: 720 }));
		expect(main.trimStart).toBe(ZERO_MEDIA_TIME);
		expect(main.trimEnd).toBe(ZERO_MEDIA_TIME);
		expect(main.startTime).toBe(ZERO_MEDIA_TIME);

		const overlayTrack = requireVideoTrack(
			project.scenes[0].tracks.overlay.find(
				(track) => track.name === "Overlay video",
			),
		);
		const pip = requireVideoElement(
			overlayTrack.elements.find((element) => element.name === "PiP copy"),
		);
		expect(pip.mediaId).toBe("new-asset-1");
		expect(pip.startTime).toBe(mediaTimeFromSeconds({ seconds: 2 }));
	});

	test("cover-adjusts slot transform scale for the new aspect", () => {
		const project = applyFixture();
		const main = findMainElement(project);
		// Slot source 1920x1080 at scale 1 on a 1080x1920 canvas -> box
		// 1080x607.5; new 1080x1920 media contain-fits at 1080x1920, so no
		// upscale is needed to cover: t = 1.
		expect(Number(main.params["transform.scaleX"])).toBeCloseTo(1, 4);
		expect(Number(main.params["transform.scaleY"])).toBeCloseTo(1, 4);
		expect(main.params["transform.positionX"]).toBe(0);
	});

	test("substitutes {title} in text content and stretches its timing", () => {
		const project = applyFixture();
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("My new episode");
		expect(text.params.fontSize).toBe(68);
		// factor = 720 / 45 = 16; fixture text was startTime 1s, duration 5s.
		expect(text.startTime).toBe(mediaTimeFromSeconds({ seconds: 16 }));
		expect(text.duration).toBe(mediaTimeFromSeconds({ seconds: 80 }));
	});

	test("caption overrides {title} when provided", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, caption: "Hello 👋 world" },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("Hello 👋 world");
	});

	test("blank caption falls back to the media title", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, caption: "   " },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("My new episode");
	});

	test("zero-duration media does not collapse non-slot overlay timing to zero", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, duration: 0 },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		// factor would be 0 / 45 = 0; guard must treat this as a no-op, keeping
		// the original fixture timing (startTime 1s, duration 5s).
		expect(text.startTime).toBe(mediaTimeFromSeconds({ seconds: 1 }));
		expect(text.duration).toBe(mediaTimeFromSeconds({ seconds: 5 }));
	});

	test("trims a padded caption before substituting it", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, caption: "  Padded  " },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("Padded");
	});

	test("leaves audio elements verbatim (not stretched)", () => {
		const project = applyFixture();
		const audio = project.scenes[0].tracks.audio[0].elements[0];
		expect(audio.duration).toBe(mediaTimeFromSeconds({ seconds: 30 }));
		expect(audio.startTime).toBe(ZERO_MEDIA_TIME);
	});

	test("keeps non-slot elements otherwise verbatim", () => {
		const project = applyFixture();
		const audio = project.scenes[0].tracks.audio[0].elements[0];
		expect(audio).toMatchObject({
			sourceType: "library",
			sourceUrl: "https://example.com/music.mp3",
		});
		expect(audio.duration).toBe(mediaTimeFromSeconds({ seconds: 30 }));
	});

	test("copies settings and names the project", () => {
		const project = applyFixture();
		expect(project.settings.canvasSize).toEqual({ width: 1080, height: 1920 });
		expect(project.metadata.name).toBe("From template");
		expect(project.metadata.duration).toBeGreaterThan(0);
	});

	test("escaped literal without title data leaves placeholder alone", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, title: "" },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("{title}");
	});
});

/** Template with one slot video (slotSec) and one overlay text (start/dur). */
function templateWithText({
	slotSec,
	textStartSec,
	textDurSec,
}: {
	slotSec: number;
	textStartSec: number;
	textDurSec: number;
}): TTemplate {
	return {
		id: "t-span",
		name: "Span",
		settings: {
			fps: { numerator: 30, denominator: 1 },
			canvasSize: { width: 1080, height: 1920 },
			canvasSizeMode: "preset",
			background: { type: "color", color: "#000000" },
		},
		scenes: [
			{
				id: "s1",
				name: "Main scene",
				isMain: true,
				tracks: {
					main: {
						id: "tm",
						name: "Main Track",
						type: "video",
						muted: false,
						hidden: false,
						elements: [
							{
								id: "v1",
								type: "video",
								name: "Video",
								mediaId: "slot:main",
								startTime: ZERO_MEDIA_TIME,
								duration: mediaTimeFromSeconds({ seconds: slotSec }),
								trimStart: ZERO_MEDIA_TIME,
								trimEnd: ZERO_MEDIA_TIME,
								sourceDuration: mediaTimeFromSeconds({ seconds: slotSec }),
								params: {
									"transform.positionX": 0,
									"transform.positionY": 0,
									"transform.scaleX": 1,
									"transform.scaleY": 1,
									"transform.rotate": 0,
									opacity: 1,
								},
							},
						],
					},
					overlay: [
						{
							id: "tt",
							name: "Text",
							type: "text",
							hidden: false,
							elements: [
								{
									id: "txt",
									type: "text",
									name: "Title",
									startTime: mediaTimeFromSeconds({ seconds: textStartSec }),
									duration: mediaTimeFromSeconds({ seconds: textDurSec }),
									trimStart: ZERO_MEDIA_TIME,
									trimEnd: ZERO_MEDIA_TIME,
									params: { content: "{title}", fontSize: 4 },
								},
							],
						},
						{
							id: "tg",
							name: "Graphics",
							type: "graphic",
							hidden: false,
							elements: [
								{
									id: "gfx",
									type: "graphic",
									name: "Bar",
									definitionId: "rectangle",
									// Full-span: covers the whole clip.
									startTime: ZERO_MEDIA_TIME,
									duration: mediaTimeFromSeconds({ seconds: slotSec }),
									trimStart: ZERO_MEDIA_TIME,
									trimEnd: ZERO_MEDIA_TIME,
									params: {},
								},
							],
						},
					],
					audio: [],
				},
				bookmarks: [],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
		slots: [
			{
				id: "main",
				kind: "video",
				sourceWidth: 1920,
				sourceHeight: 1080,
				sourceDuration: slotSec,
			},
		],
		version: 1,
		createdAt: "2026-01-01T00:00:00.000Z",
	} as TTemplate;
}

function applyText({
	template,
	mediaDuration,
}: {
	template: TTemplate;
	mediaDuration: number;
}) {
	const project = buildProjectFromTemplate({
		template,
		projectName: "x",
		mediaAssetId: "new-asset-1",
		media: { width: 1080, height: 1920, duration: mediaDuration, title: "T" },
	});
	const textTrack = project.scenes[0].tracks.overlay.find(
		(track) => track.type === "text",
	);
	return requireTextElement(textTrack?.elements[0]);
}

describe("buildProjectFromTemplate full-span overlays", () => {
	test("pins a full-span overlay to the media length when factor≈1", () => {
		// Template baked a 45s caption over a 19s clip; applying a 19s clip must
		// still cap the caption at the media length (not keep the baked 45s).
		const text = applyText({
			template: templateWithText({
				slotSec: 19,
				textStartSec: 0,
				textDurSec: 45,
			}),
			mediaDuration: 19,
		});
		expect(text.startTime).toBe(ZERO_MEDIA_TIME);
		expect(text.duration).toBe(mediaTimeFromSeconds({ seconds: 19 }));
	});

	test("pins a full-span overlay to a longer media length", () => {
		const text = applyText({
			template: templateWithText({ slotSec: 10, textStartSec: 0, textDurSec: 10 }),
			mediaDuration: 30,
		});
		expect(text.startTime).toBe(ZERO_MEDIA_TIME);
		expect(text.duration).toBe(mediaTimeFromSeconds({ seconds: 30 }));
	});

	test("scales a timed (non-full-span) overlay by factor instead", () => {
		// Intro at 2s..5s in a 10s clip, applied to 30s media (factor 3).
		const text = applyText({
			template: templateWithText({ slotSec: 10, textStartSec: 2, textDurSec: 3 }),
			mediaDuration: 30,
		});
		expect(text.startTime).toBe(mediaTimeFromSeconds({ seconds: 6 }));
		expect(text.duration).toBe(mediaTimeFromSeconds({ seconds: 9 }));
	});

	test("stretches a full-span graphic (watermark) to the media length too", () => {
		const project = buildProjectFromTemplate({
			template: templateWithText({ slotSec: 10, textStartSec: 0, textDurSec: 10 }),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { width: 1080, height: 1920, duration: 30, title: "T" },
		});
		const graphicTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "graphic",
		);
		const graphic = graphicTrack?.elements[0];
		expect(graphic?.type).toBe("graphic");
		expect(graphic?.startTime).toBe(ZERO_MEDIA_TIME);
		expect(graphic?.duration).toBe(mediaTimeFromSeconds({ seconds: 30 }));
	});
});
