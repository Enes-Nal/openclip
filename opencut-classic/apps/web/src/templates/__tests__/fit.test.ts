import { describe, expect, test } from "bun:test";
import { coverScaleAdjust } from "../fit";

describe("coverScaleAdjust", () => {
	test("same aspect ratio keeps the original scale", () => {
		const result = coverScaleAdjust({
			canvasWidth: 1080,
			canvasHeight: 1920,
			sourceWidth: 1920,
			sourceHeight: 1080,
			scaleX: 2,
			scaleY: 2,
			newWidth: 3840,
			newHeight: 2160,
		});
		expect(result.scaleX).toBeCloseTo(2, 5);
		expect(result.scaleY).toBeCloseTo(2, 5);
	});

	test("covers the old box when the new media is a different aspect", () => {
		// Old: 16:9 media on a 9:16 canvas at scale 1 -> contain box 1080x607.5.
		// New: 9:16 media (1080x1920) contain-fits to 1080x1920 at scale 1,
		// so covering the old 1080x607.5 box needs no upscale (t = 1).
		const wide = coverScaleAdjust({
			canvasWidth: 1080,
			canvasHeight: 1920,
			sourceWidth: 1920,
			sourceHeight: 1080,
			scaleX: 1,
			scaleY: 1,
			newWidth: 1080,
			newHeight: 1920,
		});
		expect(wide.scaleX).toBeCloseTo(1, 5);
		expect(wide.scaleY).toBeCloseTo(1, 5);

		// Old: 9:16 media full-bleed on 9:16 canvas (box 1080x1920). New: 16:9
		// media contain-fits to 1080x607.5, so covering needs t = 1920/607.5.
		const tall = coverScaleAdjust({
			canvasWidth: 1080,
			canvasHeight: 1920,
			sourceWidth: 1080,
			sourceHeight: 1920,
			scaleX: 1,
			scaleY: 1,
			newWidth: 1920,
			newHeight: 1080,
		});
		expect(tall.scaleX).toBeCloseTo(1920 / 607.5, 4);
		expect(tall.scaleY).toBeCloseTo(1920 / 607.5, 4);
	});

	test("honors a scaled-down slot box", () => {
		// Slot at scale 0.5: box is 540x303.75. New 9:16 media contain base is
		// 1080x1920; covering the box needs t = max(540/1080, 303.75/1920).
		const result = coverScaleAdjust({
			canvasWidth: 1080,
			canvasHeight: 1920,
			sourceWidth: 1920,
			sourceHeight: 1080,
			scaleX: 0.5,
			scaleY: 0.5,
			newWidth: 1080,
			newHeight: 1920,
		});
		expect(result.scaleX).toBeCloseTo(0.5, 5);
		expect(result.scaleY).toBeCloseTo(0.5, 5);
	});

	test("falls back to unchanged scale when dimensions are unknown", () => {
		const result = coverScaleAdjust({
			canvasWidth: 1080,
			canvasHeight: 1920,
			sourceWidth: 0,
			sourceHeight: 0,
			scaleX: 1.5,
			scaleY: 1.5,
			newWidth: 1920,
			newHeight: 1080,
		});
		expect(result).toEqual({ scaleX: 1.5, scaleY: 1.5 });
	});
});
