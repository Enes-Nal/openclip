export const DOWNLOAD_SERVER_URL = "http://localhost:8765";

const JOB_STATUSES = [
	"starting",
	"downloading",
	"processing",
	"done",
	"error",
] as const;

export type DownloadJobStatus = (typeof JOB_STATUSES)[number];

export interface DownloadJobState {
	status: DownloadJobStatus;
	percent: number;
	title: string;
	error?: string;
	errorCode?: "YTDLP_NOT_FOUND" | "DOWNLOAD_FAILED";
}

export interface DownloadServerHealth {
	ok: boolean;
	ytdlp: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isJobStatus(value: unknown): value is DownloadJobStatus {
	return (
		typeof value === "string" &&
		(JOB_STATUSES as readonly string[]).includes(value)
	);
}

export async function checkHealth(): Promise<DownloadServerHealth | null> {
	try {
		const response = await fetch(`${DOWNLOAD_SERVER_URL}/health`, {
			signal: AbortSignal.timeout(1500),
		});
		if (!response.ok) return null;
		const data: unknown = await response.json();
		if (!isRecord(data)) return null;
		return { ok: data.ok === true, ytdlp: data.ytdlp === true };
	} catch {
		return null;
	}
}

export async function startJob({ url }: { url: string }): Promise<string> {
	const response = await fetch(`${DOWNLOAD_SERVER_URL}/jobs`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ url }),
	});
	const data: unknown = await response.json();
	const body = isRecord(data) ? data : {};
	if (!response.ok || typeof body.id !== "string") {
		throw new Error(
			typeof body.error === "string" ? body.error : "Failed to start download",
		);
	}
	return body.id;
}

export async function getJob({
	id,
}: {
	id: string;
}): Promise<DownloadJobState> {
	const response = await fetch(`${DOWNLOAD_SERVER_URL}/jobs/${id}`);
	if (!response.ok) {
		throw new Error("Download job not found");
	}
	const data: unknown = await response.json();
	if (!isRecord(data) || !isJobStatus(data.status)) {
		throw new Error("Malformed job state from download server");
	}
	return {
		status: data.status,
		percent: typeof data.percent === "number" ? data.percent : 0,
		title: typeof data.title === "string" ? data.title : "",
		...(typeof data.error === "string" && { error: data.error }),
		...((data.errorCode === "YTDLP_NOT_FOUND" ||
			data.errorCode === "DOWNLOAD_FAILED") && {
			errorCode: data.errorCode,
		}),
	};
}

export async function fetchJobFile({ id }: { id: string }): Promise<Blob> {
	const response = await fetch(`${DOWNLOAD_SERVER_URL}/jobs/${id}/file`);
	if (!response.ok) {
		throw new Error("Failed to fetch downloaded file");
	}
	return response.blob();
}

export interface RewriteResult {
	caption: string;
	/** True when the caption is just the original title (Codex unavailable). */
	fellBack: boolean;
}

/**
 * Rewrite a raw video title into a short caption via Codex on the server.
 * Never throws: if the server or Codex is unavailable it falls back to the
 * original title so the template flow is never blocked by the AI step.
 */
export async function rewriteTitle({
	title,
}: {
	title: string;
}): Promise<RewriteResult> {
	try {
		const response = await fetch(`${DOWNLOAD_SERVER_URL}/rewrite`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title }),
		});
		const data: unknown = await response.json();
		const body = isRecord(data) ? data : {};
		if (response.ok && typeof body.caption === "string" && body.caption) {
			return { caption: body.caption, fellBack: false };
		}
	} catch {
		// fall through to the fallback below
	}
	return { caption: title, fellBack: true };
}

export interface SavedClip {
	name: string;
	path: string;
	bytes: number;
	modifiedMs: number;
}

/**
 * Save an exported clip to the server's clips folder (used by the x.com
 * extension's headless export). Returns the final saved name.
 */
export async function saveClip({
	data,
	name,
}: {
	data: ArrayBuffer | Blob;
	name: string;
}): Promise<{ name: string; path: string }> {
	const response = await fetch(`${DOWNLOAD_SERVER_URL}/save`, {
		method: "POST",
		headers: {
			"Content-Type": "video/mp4",
			// HTTP headers are latin-1; percent-encode so unicode titles survive.
			// Both servers decodeURIComponent this back.
			"X-Clip-Name": encodeURIComponent(name),
		},
		body: data,
	});
	const parsed: unknown = await response.json();
	const body = isRecord(parsed) ? parsed : {};
	if (!response.ok || body.ok !== true || typeof body.name !== "string") {
		throw new Error(
			typeof body.error === "string" ? body.error : "Failed to save clip",
		);
	}
	return { name: body.name, path: String(body.path ?? "") };
}

/** List clips already saved on the server (newest first). */
export async function listClips(): Promise<SavedClip[]> {
	const response = await fetch(`${DOWNLOAD_SERVER_URL}/clips`);
	if (!response.ok) return [];
	const parsed: unknown = await response.json();
	if (!isRecord(parsed) || !Array.isArray(parsed.clips)) return [];
	return parsed.clips.flatMap((clip) => {
		if (!isRecord(clip) || typeof clip.name !== "string") return [];
		return [
			{
				name: clip.name,
				path: typeof clip.path === "string" ? clip.path : "",
				bytes: typeof clip.bytes === "number" ? clip.bytes : 0,
				modifiedMs: typeof clip.modifiedMs === "number" ? clip.modifiedMs : 0,
			},
		];
	});
}

export function sanitizeFileName({ name }: { name: string }): string {
	const cleaned = name.replace(/[\\/:*?"<>|]/g, "").trim();
	return cleaned.length > 0 ? cleaned : "download";
}
