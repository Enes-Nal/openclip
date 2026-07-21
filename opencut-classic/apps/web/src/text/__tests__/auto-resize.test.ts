import { describe, expect, it } from "bun:test";

import { fitFontSize } from "../auto-resize";
import type { TextCanvasContext } from "../layout";

/**
 * Deterministic fake 2D context: each character is exactly 1 unit wide at the
 * font size encoded into `ctx.font` as "<size>px". So a line's measured width
 * == charCount × size. Lets tests reason about wrap + shrink without a canvas.
 */
function fakeCtx(): TextCanvasContext {
	let sizePx = 1;
	return {
		set font(value: string) {
			const m = /(\d+(?:\.\d+)?)px/.exec(value);
			sizePx = m ? Number(m[1]) : 1;
		},
		get font() {
			return `${sizePx}px sans-serif`;
		},
		letterSpacing: "0px",
		textBaseline: "",
		save() {},
		restore() {},
		measureText(text: string) {
			return { width: text.length * sizePx } as TextMetrics;
		},
	} as unknown as TextCanvasContext;
}

const base = {
	content: "aa bb cc dd",
	fontSize: 10,
	minFontSize: 2,
	frameWidthPx: 50, // canvasHeight 90 → frameWidth px unchanged in these tests
	lineHeight: 1,
	letterSpacingPx: 0,
	fontFamily: "Arial",
	fontWeight: "normal" as const,
	fontStyle: "normal" as const,
	canvasHeight: 90,
};

describe("fitFontSize", () => {
	it("keeps fontSize when the wrapped block already fits maxHeight", () => {
		// At size 10: chars/line = 50/10 = 5 → "aa bb"(5),"cc dd"(5) = 2 lines.
		// block height = 2 × 10 × 1 = 20 ≤ 100 → no shrink.
		expect(
			fitFontSize({ ...base, maxHeightPx: 100, ctx: fakeCtx() }),
		).toBeCloseTo(10, 5);
	});

	it("shrinks until the wrapped block fits maxHeight", () => {
		// maxHeight 20 forces ≤ 2 lines worth of height at the chosen size.
		// Smaller size packs more chars/line (fewer lines) AND shorter lines,
		// so the largest size whose block ≤ 20 is below 10.
		const size = fitFontSize({ ...base, maxHeightPx: 20, ctx: fakeCtx() });
		expect(size).toBeLessThan(10);
		expect(size).toBeGreaterThanOrEqual(2);
	});

	it("returns minFontSize when nothing fits", () => {
		expect(
			fitFontSize({ ...base, maxHeightPx: 0.0001, ctx: fakeCtx() }),
		).toBeCloseTo(2, 5);
	});
});

import { measureTextLayout, type TextLayoutParams } from "../primitives";

describe("measureTextLayout auto-resize", () => {
	const base: TextLayoutParams = {
		content: "aa bb cc dd",
		fontSize: 10,
		fontFamily: "Arial",
		fontWeight: "normal",
		fontStyle: "normal",
		textAlign: "center",
		lineHeight: 1,
		frameWidth: 50, // canvasHeight 90 → px unchanged
	};

	it("shrinks the resolved font when the block exceeds maxHeight", () => {
		const shrunk = measureTextLayout({
			text: {
				...base,
				autoResize: { enabled: true, maxHeight: 20, minFontSize: 2 },
			},
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		const unshrunk = measureTextLayout({
			text: base,
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		expect(shrunk.scaledFontSize).toBeLessThan(unshrunk.scaledFontSize);
	});

	it("is a no-op when autoResize.enabled is false", () => {
		const off = measureTextLayout({
			text: {
				...base,
				autoResize: { enabled: false, maxHeight: 20, minFontSize: 2 },
			},
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		const plain = measureTextLayout({
			text: base,
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		expect(off.scaledFontSize).toBeCloseTo(plain.scaledFontSize, 5);
		expect(off.lines).toEqual(plain.lines);
	});
});
