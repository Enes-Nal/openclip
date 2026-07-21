import type { ParamValues } from "@/params";
import { DEFAULT_GRAPHIC_SOURCE_SIZE } from "@/graphics";

export const BUILTIN_CANVAS = { width: 1080, height: 1920 };

/** Placeholder source the built-in slots were "saved" from (16:9 landscape). */
export const BUILTIN_SLOT_SOURCE = {
	width: 1920,
	height: 1080,
	durationSeconds: 45,
};

function containScale({
	sourceWidth,
	sourceHeight,
}: {
	sourceWidth: number;
	sourceHeight: number;
}): number {
	return Math.min(
		BUILTIN_CANVAS.width / sourceWidth,
		BUILTIN_CANVAS.height / sourceHeight,
	);
}

/**
 * Transform params that make an element with the given source dimensions
 * occupy a top-left-anchored box (autoclipper layer coordinates) on the
 * built-in canvas. Elements render centered at canvas/2 + position with base
 * size source × containScale (see src/preview/element-bounds.ts).
 */
export function boxTransformParams({
	sourceWidth,
	sourceHeight,
	x,
	y,
	width,
	height,
}: {
	sourceWidth: number;
	sourceHeight: number;
	x: number;
	y: number;
	width: number;
	height: number;
}): ParamValues {
	const contain = containScale({ sourceWidth, sourceHeight });
	return {
		"transform.positionX": x + width / 2 - BUILTIN_CANVAS.width / 2,
		"transform.positionY": y + height / 2 - BUILTIN_CANVAS.height / 2,
		"transform.scaleX": width / (sourceWidth * contain),
		"transform.scaleY": height / (sourceHeight * contain),
		"transform.rotate": 0,
	};
}

export function rectangleBoxParams({
	x,
	y,
	width,
	height,
	fill,
	opacity,
}: {
	x: number;
	y: number;
	width: number;
	height: number;
	fill: string;
	opacity: number;
}): ParamValues {
	return {
		...boxTransformParams({
			sourceWidth: DEFAULT_GRAPHIC_SOURCE_SIZE,
			sourceHeight: DEFAULT_GRAPHIC_SOURCE_SIZE,
			x,
			y,
			width,
			height,
		}),
		fill,
		stroke: "#000000",
		strokeWidth: 0,
		cornerRadius: 0,
		opacity,
		blendMode: "normal",
	};
}
