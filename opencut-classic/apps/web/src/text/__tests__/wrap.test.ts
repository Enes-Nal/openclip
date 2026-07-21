import { describe, expect, it } from "bun:test";

import { wrapTextToWidth, type TextCanvasContext } from "../layout";
import { measureTextLayout, type TextLayoutParams } from "../primitives";

/**
 * Deterministic fake 2D context: each character is exactly 1 unit wide, so
 * `maxWidth` reads as "max characters per line". This keeps wrapping tests
 * font-independent (no real canvas needed under bun).
 */
function fakeCtx(): TextCanvasContext {
	return {
		letterSpacing: "0px",
		font: "",
		textBaseline: "",
		save() {},
		restore() {},
		measureText(text: string) {
			return { width: text.length } as TextMetrics;
		},
	} as unknown as TextCanvasContext;
}

describe("wrapTextToWidth", () => {
	it("returns paragraphs untouched when maxWidth <= 0", () => {
		expect(
			wrapTextToWidth({ ctx: fakeCtx(), text: "a b c\nd e", maxWidth: 0 }),
		).toEqual(["a b c", "d e"]);
	});

	it("greedily wraps a long paragraph to the width", () => {
		// "aa bb cc dd" with maxWidth 5 → "aa bb" (5), "cc dd" (5)
		expect(
			wrapTextToWidth({ ctx: fakeCtx(), text: "aa bb cc dd", maxWidth: 5 }),
		).toEqual(["aa bb", "cc dd"]);
	});

	it("preserves explicit newlines as hard breaks and wraps each side", () => {
		expect(
			wrapTextToWidth({
				ctx: fakeCtx(),
				text: "aa bb cc\ndd ee ff",
				maxWidth: 5,
			}),
		).toEqual(["aa bb", "cc", "dd ee", "ff"]);
	});

	it("keeps a word longer than maxWidth on its own line", () => {
		expect(
			wrapTextToWidth({
				ctx: fakeCtx(),
				text: "hi supercalifragilistic yo",
				maxWidth: 5,
			}),
		).toEqual(["hi", "supercalifragilistic", "yo"]);
	});
});

describe("measureTextLayout wrapping", () => {
	const base: TextLayoutParams = {
		content: "aa bb cc dd",
		fontSize: 15,
		fontFamily: "Arial",
		fontWeight: "normal",
		fontStyle: "normal",
		textAlign: "center",
	};

	// canvasHeight === FONT_SIZE_SCALE_REFERENCE (90) makes frameWidthPx === frameWidth.
	const canvasHeight = 90;

	it("wraps into multiple lines when frameWidth is set", () => {
		const layout = measureTextLayout({
			text: { ...base, frameWidth: 5 },
			canvasHeight,
			ctx: fakeCtx(),
		});
		expect(layout.lines).toEqual(["aa bb", "cc dd"]);
	});

	it("only splits on explicit newlines when frameWidth is unset/0", () => {
		const layout = measureTextLayout({
			text: { ...base, content: "aa bb\ncc dd", frameWidth: 0 },
			canvasHeight,
			ctx: fakeCtx(),
		});
		expect(layout.lines).toEqual(["aa bb", "cc dd"]);
	});

	it("keeps explicit newlines as hard breaks while wrapping", () => {
		const layout = measureTextLayout({
			text: { ...base, content: "aa bb cc\ndd", frameWidth: 5 },
			canvasHeight,
			ctx: fakeCtx(),
		});
		expect(layout.lines).toEqual(["aa bb", "cc", "dd"]);
	});
});
