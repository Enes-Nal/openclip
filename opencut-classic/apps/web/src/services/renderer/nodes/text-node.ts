import { BaseNode } from "./base-node";
import type { TextElement } from "@/timeline";
import type { EffectPass } from "@/effects/types";
import type { BlendMode, Transform } from "@/rendering";
import {
	drawMeasuredTextLayout,
	strokeMeasuredTextLayout,
} from "@/text/primitives";
import type { MeasuredTextElement } from "@/text/measure-element";
import { FONT_SIZE_SCALE_REFERENCE } from "@/text/typography";

export type TextNodeParams = TextElement & {
	transform: Transform;
	opacity: number;
	blendMode?: BlendMode;
	canvasCenter: { x: number; y: number };
	canvasHeight: number;
	textBaseline?: CanvasTextBaseline;
};

export interface ResolvedTextNodeState {
	transform: Transform;
	opacity: number;
	textColor: string;
	backgroundColor: string;
	stroke: { enabled: boolean; color: string; width: number };
	effectPasses: EffectPass[][];
	measuredText: MeasuredTextElement;
}

export class TextNode extends BaseNode<TextNodeParams, ResolvedTextNodeState> {}

export function renderTextToContext({
	node,
	ctx,
}: {
	node: TextNode;
	ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}): void {
	const resolved = node.resolved;
	if (!resolved) {
		return;
	}

	const x = resolved.transform.position.x + node.params.canvasCenter.x;
	const y = resolved.transform.position.y + node.params.canvasCenter.y;
	const baseline = node.params.textBaseline ?? "middle";

	ctx.save();
	ctx.translate(x, y);
	ctx.scale(resolved.transform.scaleX, resolved.transform.scaleY);
	if (resolved.transform.rotate) {
		ctx.rotate((resolved.transform.rotate * Math.PI) / 180);
	}

	if (resolved.stroke.enabled && resolved.stroke.width > 0) {
		// Stroke width is authored in the same reference units as font size, so
		// scale it by the canvas height the same way. The stroke is drawn behind
		// the fill (which is painted on top), so it reads as an outline hugging
		// the glyph edges.
		const scaledStrokeWidth =
			resolved.stroke.width *
			(node.params.canvasHeight / FONT_SIZE_SCALE_REFERENCE);
		strokeMeasuredTextLayout({
			ctx,
			layout: resolved.measuredText,
			strokeColor: resolved.stroke.color,
			strokeWidth: scaledStrokeWidth,
			textBaseline: baseline,
		});
	}

	drawMeasuredTextLayout({
		ctx,
		layout: resolved.measuredText,
		textColor: resolved.textColor,
		background: resolved.measuredText.resolvedBackground,
		backgroundColor: resolved.backgroundColor,
		textBaseline: baseline,
	});

	ctx.restore();
}
