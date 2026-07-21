import { wrapTextToWidth, type TextCanvasContext } from "./layout";
import { FONT_SIZE_SCALE_REFERENCE } from "./typography";
import {
	buildTextFontString,
	type TextFontStyle,
	type TextFontWeight,
} from "./primitives";

const SEARCH_ITERATIONS = 24;

/**
 * Largest reference-unit font size in [minFontSize, fontSize] whose wrapped
 * block height fits `maxHeightPx`. Wrapping is measured at each candidate size
 * so line counts reflect that size. Returns `minFontSize` if nothing fits.
 */
export function fitFontSize({
	content,
	fontSize,
	minFontSize,
	maxHeightPx,
	frameWidthPx,
	lineHeight,
	letterSpacingPx,
	fontFamily,
	fontWeight,
	fontStyle,
	canvasHeight,
	ctx,
}: {
	content: string;
	fontSize: number;
	minFontSize: number;
	maxHeightPx: number;
	frameWidthPx: number;
	lineHeight: number;
	letterSpacingPx: number;
	fontFamily: string;
	fontWeight: TextFontWeight;
	fontStyle: TextFontStyle;
	canvasHeight: number;
	ctx: TextCanvasContext;
}): number {
	const scale = canvasHeight / FONT_SIZE_SCALE_REFERENCE;

	const blockHeightAt = (size: number): number => {
		const scaledFontSize = size * scale;
		ctx.save();
		ctx.font = buildTextFontString({
			fontFamily,
			fontWeight,
			fontStyle,
			scaledFontSize,
		});
		if ("letterSpacing" in ctx) {
			(ctx as { letterSpacing: string }).letterSpacing = `${letterSpacingPx}px`;
		}
		const lines =
			frameWidthPx > 0
				? wrapTextToWidth({ ctx, text: content, maxWidth: frameWidthPx })
				: content.split("\n");
		ctx.restore();
		return lines.length * scaledFontSize * lineHeight;
	};

	const lo = Math.max(0, Math.min(minFontSize, fontSize));
	const hi = Math.max(lo, fontSize);
	if (blockHeightAt(hi) < maxHeightPx) return hi;

	let low = lo;
	let high = hi;
	for (let i = 0; i < SEARCH_ITERATIONS; i++) {
		const mid = (low + high) / 2;
		if (blockHeightAt(mid) < maxHeightPx) {
			low = mid;
		} else {
			high = mid;
		}
	}
	return low;
}
