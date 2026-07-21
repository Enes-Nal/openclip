import { clamp } from "@/utils/math";
import type { NumberParamDefinition, ParamValues } from "@/params";

/**
 * Color adjustments applied to a visual element. Every field maps to a native
 * CSS canvas filter primitive so the exact same result is produced in the live
 * preview and in export (both go through the same canvas renderer). Because of
 * that, adjustments need no GPU shader — they are baked into the source texture
 * via `ctx.filter` in the frame descriptor.
 */
export interface Adjustments {
	/** -100..100, 0 = unchanged. Maps to `brightness(1 + v/100)`. */
	brightness: number;
	/** -100..100, 0 = unchanged. Maps to `contrast(1 + v/100)`. */
	contrast: number;
	/** -100..100, 0 = unchanged. Maps to `saturate(1 + v/100)`. */
	saturation: number;
	/** -180..180 degrees, 0 = unchanged. Maps to `hue-rotate(v deg)`. */
	hue: number;
	/** 0..100, 0 = off. Maps to `sepia(v/100)`. */
	sepia: number;
	/** 0..100, 0 = off. Maps to `grayscale(v/100)`. */
	grayscale: number;
	/** 0..100, 0 = off. Maps to `invert(v/100)`. */
	invert: number;
}

export const IDENTITY_ADJUSTMENTS: Adjustments = {
	brightness: 0,
	contrast: 0,
	saturation: 0,
	hue: 0,
	sepia: 0,
	grayscale: 0,
	invert: 0,
};

/** Prefix used for adjustment keys inside an element's `params` bag. */
export const ADJUSTMENT_PARAM_PREFIX = "adjustment.";

/**
 * Slider definitions rendered in the Adjustment panel. Keys live in the same
 * `params` bag as transform/opacity, so they persist and undo/redo for free.
 */
export const ADJUSTMENT_PARAMS: NumberParamDefinition[] = [
	{
		key: "adjustment.brightness",
		label: "Brightness",
		type: "number",
		default: 0,
		min: -100,
		max: 100,
		step: 1,
		shortLabel: "Br",
		keyframable: false,
	},
	{
		key: "adjustment.contrast",
		label: "Contrast",
		type: "number",
		default: 0,
		min: -100,
		max: 100,
		step: 1,
		shortLabel: "Co",
		keyframable: false,
	},
	{
		key: "adjustment.saturation",
		label: "Saturation",
		type: "number",
		default: 0,
		min: -100,
		max: 100,
		step: 1,
		shortLabel: "Sa",
		keyframable: false,
	},
	{
		key: "adjustment.hue",
		label: "Hue",
		type: "number",
		default: 0,
		min: -180,
		max: 180,
		step: 1,
		shortLabel: "Hu",
		keyframable: false,
	},
	{
		key: "adjustment.sepia",
		label: "Sepia",
		type: "number",
		default: 0,
		min: 0,
		max: 100,
		step: 1,
		shortLabel: "Se",
		keyframable: false,
	},
	{
		key: "adjustment.grayscale",
		label: "Grayscale",
		type: "number",
		default: 0,
		min: 0,
		max: 100,
		step: 1,
		shortLabel: "Gr",
		keyframable: false,
	},
	{
		key: "adjustment.invert",
		label: "Invert",
		type: "number",
		default: 0,
		min: 0,
		max: 100,
		step: 1,
		shortLabel: "In",
		keyframable: false,
	},
];

/** Element types the Adjustment panel operates on (raster/visual sources). */
export const ADJUSTMENT_TARGET_ELEMENT_TYPES = [
	"video",
	"image",
	"sticker",
	"graphic",
] as const;

export function canAdjustElementType(type: string): boolean {
	return (ADJUSTMENT_TARGET_ELEMENT_TYPES as readonly string[]).includes(type);
}

function readNumber({
	params,
	key,
	fallback,
}: {
	params: ParamValues;
	key: string;
	fallback: number;
}): number {
	const value = params[key];
	return typeof value === "number" ? value : fallback;
}

export function buildAdjustmentsFromParams({
	params,
}: {
	params: ParamValues;
}): Adjustments {
	return {
		brightness: readNumber({ params, key: "adjustment.brightness", fallback: 0 }),
		contrast: readNumber({ params, key: "adjustment.contrast", fallback: 0 }),
		saturation: readNumber({ params, key: "adjustment.saturation", fallback: 0 }),
		hue: readNumber({ params, key: "adjustment.hue", fallback: 0 }),
		sepia: readNumber({ params, key: "adjustment.sepia", fallback: 0 }),
		grayscale: readNumber({ params, key: "adjustment.grayscale", fallback: 0 }),
		invert: readNumber({ params, key: "adjustment.invert", fallback: 0 }),
	};
}

export function adjustmentsAreIdentity(adjustments: Adjustments): boolean {
	return (
		adjustments.brightness === 0 &&
		adjustments.contrast === 0 &&
		adjustments.saturation === 0 &&
		adjustments.hue === 0 &&
		adjustments.sepia === 0 &&
		adjustments.grayscale === 0 &&
		adjustments.invert === 0
	);
}

/**
 * Build a CSS filter string for the adjustments, or `null` when nothing is
 * changed (so callers can keep the cheap, un-filtered texture path).
 */
export function buildAdjustmentFilter(adjustments: Adjustments): string | null {
	if (adjustmentsAreIdentity(adjustments)) {
		return null;
	}

	const parts: string[] = [];
	if (adjustments.brightness !== 0) {
		parts.push(
			`brightness(${clamp({ value: 1 + adjustments.brightness / 100, min: 0, max: 2 })})`,
		);
	}
	if (adjustments.contrast !== 0) {
		parts.push(`contrast(${Math.max(0, 1 + adjustments.contrast / 100)})`);
	}
	if (adjustments.saturation !== 0) {
		parts.push(`saturate(${Math.max(0, 1 + adjustments.saturation / 100)})`);
	}
	if (adjustments.hue !== 0) {
		parts.push(`hue-rotate(${adjustments.hue}deg)`);
	}
	if (adjustments.sepia !== 0) {
		parts.push(`sepia(${clamp({ value: adjustments.sepia / 100, min: 0, max: 1 })})`);
	}
	if (adjustments.grayscale !== 0) {
		parts.push(
			`grayscale(${clamp({ value: adjustments.grayscale / 100, min: 0, max: 1 })})`,
		);
	}
	if (adjustments.invert !== 0) {
		parts.push(`invert(${clamp({ value: adjustments.invert / 100, min: 0, max: 1 })})`);
	}

	return parts.length > 0 ? parts.join(" ") : null;
}
