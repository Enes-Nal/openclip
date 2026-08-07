"use client";

/**
 * Headless bridge for the OpenClip Chrome extension.
 *
 * The extension can't render video or read the editor's templates itself, so it
 * drives this hidden page (kept open in a background tab at `/x-bridge`). It
 * runs the exact same download → rewrite → template → export pipeline the
 * in-app template dialog uses, then saves the finished clip to the server's
 * clips folder via `POST /save`.
 *
 * Communication is `window.postMessage`. The extension's content script (running
 * in this tab's isolated world) relays messages between the background worker
 * and this page. Every request carries a `reqId` that is echoed on the reply.
 *
 *   in : { source: "openclip-x-ext",    type, reqId, ...payload }
 *   out: { source: "openclip-x-bridge", type, reqId, ...payload }
 */

import { useEffect, useRef, useState } from "react";
import { EditorCore } from "@/core";
import {
	getExportFileExtension,
	getExportMimeType,
} from "@/export";
import { DEFAULT_EXPORT_OPTIONS } from "@/export/defaults";
import { loadFontAtlas } from "@/fonts/google-fonts";
import {
	initializeGpuRenderer,
	isGpuAvailable,
} from "@/services/renderer/gpu-renderer";
import {
	fetchJobFile,
	getJob,
	rewriteTitle,
	sanitizeFileName,
	saveClip,
	startJob,
} from "@/media/download/client";
import { createProjectFromTemplateFile } from "@/templates/create-project";
import { templateStorage } from "@/templates/storage";

const EXT_SOURCE = "openclip-x-ext";
const BRIDGE_SOURCE = "openclip-x-bridge";
const POLL_INTERVAL_MS = 500;

interface PreparedJob {
	file: File;
	title: string;
	caption: string;
}

/** Files downloaded during PREPARE, held until the matching COMMIT arrives. */
const preparedJobs = new Map<string, PreparedJob>();

export default function XBridgePage() {
	const [log, setLog] = useState<string[]>([]);
	const logRef = useRef((line: string) => {
		setLog((prev) => [...prev.slice(-40), line]);
	});

	useEffect(() => {
		const reply = (message: Record<string, unknown>) => {
			window.postMessage({ source: BRIDGE_SOURCE, ...message }, window.origin);
		};
		const note = (line: string) => logRef.current(line);

		const onMessage = (event: MessageEvent) => {
			if (event.source !== window) return;
			const data: unknown = event.data;
			if (!isExtMessage({ value: data })) return;
			void handle({ data, reply, note });
		};

		window.addEventListener("message", onMessage);
		// Announce readiness so the extension knows the pipeline is live.
		reply({ type: "READY" });
		note("Bridge ready.");

		return () => window.removeEventListener("message", onMessage);
	}, []);

	return (
		<div
			style={{
				fontFamily: "ui-monospace, monospace",
				background: "#0d0d0d",
				color: "#dedede",
				minHeight: "100vh",
				padding: "16px",
				fontSize: "12px",
			}}
		>
			<strong>OpenClip × extension bridge</strong>
			<p style={{ color: "#8a8a8a", marginTop: 4 }}>
				This tab powers the x.com “Clip” button. Leave it open in the
				background — you don’t need to interact with it.
			</p>
			<pre style={{ whiteSpace: "pre-wrap", marginTop: 12, lineHeight: 1.5 }}>
				{log.join("\n")}
			</pre>
		</div>
	);
}

type Reply = (message: Record<string, unknown>) => void;
type Note = (line: string) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isExtMessage({
	value,
}: {
	value: unknown;
}): value is Record<string, unknown> {
	return (
		isRecord(value) &&
		value.source === EXT_SOURCE &&
		typeof value.type === "string"
	);
}

async function handle({
	data,
	reply,
	note,
}: {
	data: Record<string, unknown>;
	reply: Reply;
	note: Note;
}): Promise<void> {
	const type = typeof data.type === "string" ? data.type : "";
	const reqId = typeof data.reqId === "string" ? data.reqId : undefined;

	switch (type) {
		case "PING":
			reply({ type: "READY", reqId });
			return;

		case "LIST_TEMPLATES":
			await listTemplates({ reqId, reply, note });
			return;

		case "PREPARE":
			await prepare({ data, reqId, reply, note });
			return;

		case "COMMIT":
			await commit({ data, reqId, reply, note });
			return;

		default:
			return;
	}
}

async function listTemplates({
	reqId,
	reply,
	note,
}: {
	reqId: string | undefined;
	reply: Reply;
	note: Note;
}): Promise<void> {
	try {
		const templates = await templateStorage.list();
		reply({
			type: "TEMPLATES",
			reqId,
			templates: templates.map((template) => ({
				id: template.id,
				name: template.name,
				thumbnail: template.thumbnail ?? null,
				builtin: template.builtin === true,
				width: template.settings.canvasSize?.width ?? null,
				height: template.settings.canvasSize?.height ?? null,
			})),
		});
		note(`Sent ${templates.length} templates.`);
	} catch (error) {
		reply({ type: "ERROR", reqId, message: describe(error) });
	}
}

async function prepare({
	data,
	reqId,
	reply,
	note,
}: {
	data: Record<string, unknown>;
	reqId: string | undefined;
	reply: Reply;
	note: Note;
}): Promise<void> {
	const tweetUrl = typeof data.tweetUrl === "string" ? data.tweetUrl.trim() : "";
	if (!tweetUrl) {
		reply({ type: "PREPARE_ERROR", reqId, message: "Missing tweet URL" });
		return;
	}
	note(`Preparing ${tweetUrl}`);

	let jobId: string;
	try {
		jobId = await startJob({ url: tweetUrl });
	} catch (error) {
		reply({
			type: "PREPARE_ERROR",
			reqId,
			message: `${describe(error)}. Is OpenClip running?`,
		});
		return;
	}

	// Poll the download to completion, streaming progress back to the popup.
	for (;;) {
		let state: Awaited<ReturnType<typeof getJob>>;
		try {
			state = await getJob({ id: jobId });
		} catch {
			reply({ type: "PREPARE_ERROR", reqId, message: "Lost contact with server" });
			return;
		}

		if (state.status === "error") {
			reply({
				type: "PREPARE_ERROR",
				reqId,
				message:
					state.errorCode === "YTDLP_NOT_FOUND"
						? "yt-dlp is not installed."
						: (state.error ?? "Download failed"),
			});
			return;
		}

		if (state.status !== "done") {
			reply({
				type: "PREPARE_PROGRESS",
				reqId,
				stage: "download",
				percent: state.percent,
				title: state.title,
			});
			await delay(POLL_INTERVAL_MS);
			continue;
		}
		break;
	}

	// The title lands slightly after the download finishes; wait briefly.
	let title = "";
	for (let attempt = 0; attempt < 12 && !title; attempt++) {
		try {
			title = (await getJob({ id: jobId })).title;
		} catch {
			break;
		}
		if (!title) await delay(400);
	}
	if (!title) title = "Tweet clip";

	let file: File;
	try {
		const blob = await fetchJobFile({ id: jobId });
		file = new File([blob], `${sanitizeFileName({ name: title })}.mp4`, {
			type: "video/mp4",
		});
	} catch (error) {
		reply({ type: "PREPARE_ERROR", reqId, message: describe(error) });
		return;
	}

	reply({ type: "PREPARE_PROGRESS", reqId, stage: "rewrite", title });
	const { caption, fellBack } = await rewriteTitle({ title });

	const jobKey =
		typeof reqId === "string" ? reqId : Math.random().toString(36).slice(2);
	preparedJobs.set(jobKey, { file, title, caption });

	reply({
		type: "PREPARE_DONE",
		reqId,
		jobKey,
		title,
		caption,
		fellBack,
	});
	note(`Prepared "${title}" (caption ${fellBack ? "fallback" : "AI"}).`);
}

async function commit({
	data,
	reqId,
	reply,
	note,
}: {
	data: Record<string, unknown>;
	reqId: string | undefined;
	reply: Reply;
	note: Note;
}): Promise<void> {
	const jobKey = typeof data.jobKey === "string" ? data.jobKey : "";
	const templateId = typeof data.templateId === "string" ? data.templateId : "";
	const caption = typeof data.caption === "string" ? data.caption : "";

	const prepared = preparedJobs.get(jobKey);
	if (!prepared) {
		reply({
			type: "COMMIT_ERROR",
			reqId,
			message: "This clip expired — please try again.",
		});
		return;
	}
	const template = await templateStorage.get({ id: templateId });
	if (!template) {
		reply({ type: "COMMIT_ERROR", reqId, message: "Template not found" });
		return;
	}

	note(`Exporting "${prepared.title}" with template "${template.name}"…`);
	try {
		const projectId = await createProjectFromTemplateFile({
			template,
			file: prepared.file,
			title: prepared.title,
			caption,
		});

		const editor = EditorCore.getInstance();
		// The editor UI normally does this on mount; the headless bridge must do
		// it too or the compositor throws "GPU context not initialized". Falls
		// back to degraded (CPU) rendering when WebGPU is unavailable.
		await initializeGpuRenderer();
		editor.renderer.setDegraded(!isGpuAvailable());
		await editor.project.loadProject({ id: projectId });
		await loadFontAtlas();
		const active = editor.project.getActiveOrNull();
		if (!active) throw new Error("Project failed to load for export");

		reply({ type: "COMMIT_PROGRESS", reqId, stage: "export", percent: 0 });
		// Stream export progress back while the render runs.
		const progressTimer = setInterval(() => {
			const percent = editor.project.getExportState().progress;
			reply({ type: "COMMIT_PROGRESS", reqId, stage: "export", percent });
		}, 400);

		let result: Awaited<ReturnType<typeof editor.project.export>>;
		try {
			result = await editor.project.export({
				options: {
					format: DEFAULT_EXPORT_OPTIONS.format,
					quality: DEFAULT_EXPORT_OPTIONS.quality,
					fps: active.settings.fps,
					includeAudio: DEFAULT_EXPORT_OPTIONS.includeAudio ?? true,
				},
			});
		} finally {
			clearInterval(progressTimer);
			editor.project.clearExportState();
		}

		if (result.cancelled) {
			reply({ type: "COMMIT_ERROR", reqId, message: "Export cancelled" });
			return;
		}
		if (!result.success || !result.buffer) {
			reply({
				type: "COMMIT_ERROR",
				reqId,
				message: result.error ?? "Export failed",
			});
			return;
		}

		const baseName = sanitizeFileName({
			name: caption || prepared.title || "clip",
		}).slice(0, 60);
		const filename = `${baseName}${getExportFileExtension({
			format: DEFAULT_EXPORT_OPTIONS.format,
		})}`;

		const saved = await saveClip({
			data: new Blob([result.buffer], {
				type: getExportMimeType({ format: DEFAULT_EXPORT_OPTIONS.format }),
			}),
			name: filename,
		});

		preparedJobs.delete(jobKey);
		reply({ type: "COMMIT_DONE", reqId, name: saved.name, path: saved.path });
		note(`Saved clip: ${saved.name}`);
	} catch (error) {
		reply({ type: "COMMIT_ERROR", reqId, message: describe(error) });
		note(`Export error: ${describe(error)}`);
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : "Something went wrong";
}
