"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { PanelView } from "@/components/editor/panels/assets/views/base-panel";
import { TemplateApplyDialog } from "@/components/editor/panels/assets/views/template-apply-dialog";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { useEditor } from "@/editor/use-editor";
import { createTemplateFromProject } from "@/templates/serialize";
import { templateStorage } from "@/templates/storage";
import type { TTemplate } from "@/templates/types";
import { Add01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

export function TemplatesView() {
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActive());
	const [templates, setTemplates] = useState<TTemplate[]>([]);
	const [applyTemplate, setApplyTemplate] = useState<TTemplate | null>(null);
	const [saveOpen, setSaveOpen] = useState(false);
	const [saveName, setSaveName] = useState("");

	const refresh = useCallback(async () => {
		try {
			setTemplates(await templateStorage.list());
		} catch (error) {
			console.error("Failed to load templates:", error);
		}
	}, []);

	useEffect(() => {
		let shouldIgnore = false;
		templateStorage
			.list()
			.then((list) => {
				if (!shouldIgnore) setTemplates(list);
			})
			.catch((error: unknown) => {
				console.error("Failed to load templates:", error);
			});
		return () => {
			shouldIgnore = true;
		};
	}, []);

	const handleSave = async () => {
		const name = saveName.trim();
		if (!name || !activeProject) return;

		const result = createTemplateFromProject({
			project: activeProject,
			mediaAssets: editor.media.getAssets(),
			name,
		});
		if ("error" in result) {
			toast.error("Add a video to the main track first", {
				description:
					"A template needs a main-track video to define its media slot.",
			});
			return;
		}

		try {
			await templateStorage.save({ template: result.template });
		} catch (error) {
			toast.error("Failed to save template", {
				description: error instanceof Error ? error.message : undefined,
			});
			return;
		}

		setSaveOpen(false);
		setSaveName("");
		toast.success(`Template "${name}" saved`, {
			description:
				result.excludedElementCount > 0
					? `${result.excludedElementCount} element${
							result.excludedElementCount === 1 ? "" : "s"
						} referencing other media were excluded.`
					: undefined,
		});
		refresh();
	};

	const handleDelete = async ({ template }: { template: TTemplate }) => {
		try {
			await templateStorage.remove({ id: template.id });
			toast.success(`Template "${template.name}" deleted`);
			refresh();
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Failed to delete template",
			);
		}
	};

	return (
		<PanelView
			title="Templates"
			actions={
				<Tooltip delayDuration={10}>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Save current project as template"
							onClick={() => {
								setSaveName(activeProject?.metadata.name ?? "");
								setSaveOpen(true);
							}}
						>
							<HugeiconsIcon icon={Add01Icon} className="size-4" />
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">
						Save current project as template
					</TooltipContent>
				</Tooltip>
			}
		>
			<div className="grid grid-cols-2 gap-2 p-1">
				{templates.map((template) => (
					<ContextMenu key={template.id}>
						<ContextMenuTrigger asChild>
							<button
								type="button"
								className="group flex flex-col gap-1 rounded-md border p-1.5 text-left transition-colors hover:bg-accent"
								onClick={() => setApplyTemplate(template)}
							>
								<div className="relative flex aspect-[9/16] max-h-40 w-full items-center justify-center overflow-hidden rounded-sm bg-muted">
									{template.thumbnail ? (
										<Image
											src={template.thumbnail}
											alt={template.name}
											fill
											unoptimized
											className="object-cover"
										/>
									) : (
										<span className="px-2 text-center text-xs text-muted-foreground">
											{template.name}
										</span>
									)}
								</div>
								<div className="flex items-center justify-between gap-1">
									<span className="truncate text-xs font-medium">
										{template.name}
									</span>
									{template.builtin && (
										<span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">
											Built-in
										</span>
									)}
								</div>
							</button>
						</ContextMenuTrigger>
						<ContextMenuContent>
							<ContextMenuItem onClick={() => setApplyTemplate(template)}>
								New project from template…
							</ContextMenuItem>
							{!template.builtin && (
								<ContextMenuItem
									variant="destructive"
									onClick={() => handleDelete({ template })}
								>
									Delete template
								</ContextMenuItem>
							)}
						</ContextMenuContent>
					</ContextMenu>
				))}
			</div>

			<TemplateApplyDialog
				template={applyTemplate}
				open={applyTemplate !== null}
				onOpenChange={(open) => {
					if (!open) setApplyTemplate(null);
				}}
			/>

			<Dialog open={saveOpen} onOpenChange={setSaveOpen}>
				<DialogContent className="sm:max-w-sm">
					<DialogHeader>
						<DialogTitle>Save as template</DialogTitle>
						<DialogDescription>
							Snapshots the timeline with the main-track video as a
							swappable slot. Text can use {"{title}"} as a placeholder.
						</DialogDescription>
					</DialogHeader>
					<Input
						placeholder="Template name"
						value={saveName}
						onChange={(event) => setSaveName(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") handleSave();
						}}
					/>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setSaveOpen(false)}>
							Cancel
						</Button>
						<Button
							disabled={saveName.trim().length === 0}
							onClick={handleSave}
						>
							Save template
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</PanelView>
	);
}
