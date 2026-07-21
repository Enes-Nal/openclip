"use client";

import { HugeiconsIcon } from "@hugeicons/react";
import { PaintBoardIcon } from "@hugeicons/core-free-icons";
import { ADJUSTMENT_PARAMS, canAdjustElementType } from "@/adjustments";
import { useEditor } from "@/editor/use-editor";
import { useElementSelection } from "@/timeline/hooks/element/use-element-selection";
import { useElementPreview } from "@/timeline/hooks/use-element-preview";
import type { ParamValue, ParamValues } from "@/params";
import type { VisualElement } from "@/timeline";
import { PropertyParamField } from "@/components/editor/panels/properties/components/property-param-field";
import {
	SectionFields,
	SectionTitle,
} from "@/components/section";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";

export function AdjustmentView() {
	const editor = useEditor();
	const { selectedElements } = useElementSelection();

	if (selectedElements.length === 0) {
		return (
			<EmptyState message="Select a clip on the timeline to adjust its colors." />
		);
	}

	if (selectedElements.length > 1) {
		return (
			<EmptyState message="Select a single clip to edit its adjustments." />
		);
	}

	const withTrack = editor.timeline.getElementsWithTracks({
		elements: selectedElements,
	})[0];

	if (!withTrack) {
		return <EmptyState message="Select a clip on the timeline to adjust its colors." />;
	}

	const { element, track } = withTrack;

	if (!canAdjustElementType(element.type)) {
		return (
			<EmptyState message="Adjustments aren't available for this element type." />
		);
	}

	return (
		<AdjustmentEditor element={element as VisualElement} trackId={track.id} />
	);
}

function AdjustmentEditor({
	element,
	trackId,
}: {
	element: VisualElement;
	trackId: string;
}) {
	const { renderElement, previewUpdates, commit } =
		useElementPreview<VisualElement>({
			trackId,
			elementId: element.id,
			fallback: element,
		});

	const params: ParamValues = renderElement.params ?? {};

	const previewParam = (key: string) => (value: ParamValue) => {
		previewUpdates({ params: { ...params, [key]: value } });
	};

	const isModified = ADJUSTMENT_PARAMS.some(
		(param) => (params[param.key] ?? param.default) !== param.default,
	);

	const handleReset = () => {
		const cleared: ParamValues = { ...params };
		for (const param of ADJUSTMENT_PARAMS) {
			cleared[param.key] = param.default;
		}
		previewUpdates({ params: cleared });
		commit();
	};

	return (
		<div className="flex flex-col h-full">
			<div className="border-b px-3.5 h-11 shrink-0 flex items-center justify-between gap-2">
				<SectionTitle>Adjustments</SectionTitle>
				<Button
					variant="ghost"
					size="sm"
					disabled={!isModified}
					onClick={handleReset}
				>
					Reset
				</Button>
			</div>
			<SectionFields className="py-2">
				{ADJUSTMENT_PARAMS.map((param) => (
					<div key={param.key} className="flex flex-col gap-2">
						<div className="px-4">
							<PropertyParamField
								param={param}
								value={params[param.key] ?? param.default}
								onPreview={previewParam(param.key)}
								onCommit={commit}
							/>
						</div>
						<Separator />
					</div>
				))}
			</SectionFields>
		</div>
	);
}

function EmptyState({ message }: { message: string }) {
	return (
		<div className="flex flex-col h-full items-center justify-center gap-4 text-center px-6">
			<HugeiconsIcon
				icon={PaintBoardIcon}
				className="size-10 text-muted-foreground"
				strokeWidth={1}
			/>
			<div className="flex flex-col gap-2">
				<h3 className="font-medium text-foreground">Adjustments</h3>
				<p className="text-muted-foreground text-sm text-balance max-w-52">
					{message}
				</p>
			</div>
		</div>
	);
}
