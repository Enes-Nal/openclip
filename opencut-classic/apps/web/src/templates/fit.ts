/**
 * Rescale a slot element so new media covers the on-canvas box the original
 * media occupied.
 *
 * Rendering model (see src/preview/element-bounds.ts): a visual element's
 * base size is its source contain-fit to the canvas, then multiplied by
 * transform.scale. The returned scale is uniform — cover semantics preserve
 * the new media's aspect ratio, so the box may be overfilled on one axis.
 */
export function coverScaleAdjust({
	canvasWidth,
	canvasHeight,
	sourceWidth,
	sourceHeight,
	scaleX,
	scaleY,
	newWidth,
	newHeight,
}: {
	canvasWidth: number;
	canvasHeight: number;
	sourceWidth: number;
	sourceHeight: number;
	scaleX: number;
	scaleY: number;
	newWidth: number;
	newHeight: number;
}): { scaleX: number; scaleY: number } {
	if (
		sourceWidth <= 0 ||
		sourceHeight <= 0 ||
		newWidth <= 0 ||
		newHeight <= 0 ||
		canvasWidth <= 0 ||
		canvasHeight <= 0
	) {
		return { scaleX, scaleY };
	}

	const sourceContain = Math.min(
		canvasWidth / sourceWidth,
		canvasHeight / sourceHeight,
	);
	const boxWidth = sourceWidth * sourceContain * scaleX;
	const boxHeight = sourceHeight * sourceContain * scaleY;

	const newContain = Math.min(canvasWidth / newWidth, canvasHeight / newHeight);
	const scale = Math.max(
		boxWidth / (newWidth * newContain),
		boxHeight / (newHeight * newContain),
	);

	return { scaleX: scale, scaleY: scale };
}
