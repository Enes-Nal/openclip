"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useEditor } from "@/editor/use-editor";
import {
	downloadBuffer,
	getExportFileExtension,
	getExportMimeType,
} from "@/export";
import { takeAutoExportRequest } from "@/export/auto-export";
import { DEFAULT_EXPORT_OPTIONS } from "@/export/defaults";

/**
 * Fires an export automatically when this project was opened via a template's
 * "Apply & Export" action. Waits for the project to become active, runs once,
 * and downloads the result with default export options.
 */
export function AutoExport({ projectId }: { projectId: string }) {
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActiveOrNull());
	const started = useRef(false);

	useEffect(() => {
		if (started.current) return;
		if (!activeProject || activeProject.metadata.id !== projectId) return;
		if (!takeAutoExportRequest({ projectId })) return;
		started.current = true;

		void (async () => {
			const format = DEFAULT_EXPORT_OPTIONS.format;
			const toastId = toast.loading("Auto-exporting…");
			try {
				const result = await editor.project.export({
					options: {
						format,
						quality: DEFAULT_EXPORT_OPTIONS.quality,
						fps: activeProject.settings.fps,
						includeAudio: DEFAULT_EXPORT_OPTIONS.includeAudio ?? true,
					},
				});

				if (result.cancelled) {
					toast.dismiss(toastId);
					return;
				}
				if (result.success && result.buffer) {
					downloadBuffer({
						buffer: result.buffer,
						filename: `${activeProject.metadata.name}${getExportFileExtension({ format })}`,
						mimeType: getExportMimeType({ format }),
					});
					toast.success("Exported", { id: toastId });
				} else {
					toast.error(result.error ?? "Export failed", { id: toastId });
				}
			} finally {
				editor.project.clearExportState();
			}
		})();
	}, [editor, activeProject, projectId]);

	return null;
}
