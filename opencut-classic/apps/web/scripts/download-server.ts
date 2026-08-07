/**
 * Local companion server for "Download from URL" in the media panel.
 *
 * yt-dlp is a native binary the browser can't run, so this tiny Bun server
 * exposes it as a job API on localhost:
 *
 *   GET  /health        -> { ok: true, ytdlp: boolean }
 *   POST /jobs { url }  -> { id }
 *   GET  /jobs/:id      -> { status, percent, title, error?, errorCode? }
 *   GET  /jobs/:id/file -> finished MP4
 *   POST /rewrite { title } -> { caption } | { error, errorCode }
 *
 * `/rewrite` shells out to the Codex CLI (signed in with the user's ChatGPT
 * account) to turn a raw video title into a short caption in the user's style.
 *
 * Start with: bun run download-server (requires yt-dlp on PATH)
 */
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseProgressLine } from "./download/parse";

const PORT = 8765;
const DOWNLOADS_DIR = join(tmpdir(), "opencut-downloads");
/** Auto-exported clips (x.com extension writes here; upload-queue reads here). */
const CLIPS_DIR =
	process.env.OPENCUT_CLIPS_DIR || join(homedir(), ".opencut", "clips");
/** Global template store (shared by the editor and the x.com extension). */
const TEMPLATES_DIR =
	process.env.OPENCUT_TEMPLATES_DIR || join(homedir(), ".opencut", "templates");
const YTDLP_FORMAT =
	"bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best";

type JobStatus = "starting" | "downloading" | "processing" | "done" | "error";

interface Job {
	id: string;
	url: string;
	status: JobStatus;
	percent: number;
	title: string;
	error?: string;
	errorCode?: "YTDLP_NOT_FOUND" | "DOWNLOAD_FAILED";
	path: string;
}

const jobs = new Map<string, Job>();

function jobFilePath({ id }: { id: string }): string {
	return join(DOWNLOADS_DIR, `${id}.mp4`);
}

function isSpawnMissingBinaryError(error: unknown): boolean {
	return (
		error instanceof Error &&
		("code" in error
			? (error as { code?: string }).code === "ENOENT"
			: /no such file|not found|ENOENT/i.test(error.message))
	);
}

async function checkYtdlp(): Promise<boolean> {
	try {
		const proc = Bun.spawn(["yt-dlp", "--version"], {
			stdout: "ignore",
			stderr: "ignore",
		});
		return (await proc.exited) === 0;
	} catch {
		return false;
	}
}

// Spawning yt-dlp costs ~1.6s on Windows (the .exe self-extracts), which blows
// the 1.5s timeout the client puts on /health. Whether the binary exists can't
// change while the server runs, so probe once and reuse the answer.
let ytdlpProbe: Promise<boolean> | null = null;

function checkYtdlpCached(): Promise<boolean> {
	if (!ytdlpProbe) {
		ytdlpProbe = checkYtdlp();
	}
	return ytdlpProbe;
}

async function fetchTitle({ url }: { url: string }): Promise<string> {
	try {
		const proc = Bun.spawn(
			["yt-dlp", "--skip-download", "--no-playlist", "--print", "title", url],
			{ stdout: "pipe", stderr: "ignore" },
		);
		const timeout = setTimeout(() => proc.kill(), 15_000);
		const output = await new Response(proc.stdout).text();
		clearTimeout(timeout);
		return output.trim().split("\n")[0] ?? "";
	} catch {
		return "";
	}
}

// ---------------------------------------------------------------------------
// Codex caption rewriting (mirror of the Rust server's /rewrite)
// ---------------------------------------------------------------------------

/** Repo default; also seeded to the user-editable file on first run. */
const DEFAULT_STYLE = (() => {
	try {
		return readFileSync(
			join(import.meta.dir, "..", "..", "desktop", "style.md"),
			"utf8",
		);
	} catch {
		return "Rewrite the title into a short caption. Output ONLY the caption text.\n";
	}
})();

function styleFilePath(): string {
	return process.env.OPENCUT_STYLE_PATH || join(homedir(), ".opencut", "style.md");
}

function loadStyle(): string {
	const path = styleFilePath();
	try {
		return readFileSync(path, "utf8");
	} catch {
		try {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, DEFAULT_STYLE);
		} catch {
			// best-effort seed; fall back to the embedded default below
		}
		return DEFAULT_STYLE;
	}
}

// npm ships `codex.cmd` on Windows (no `codex.exe`); prefer it there.
const CODEX_BIN =
	process.env.OPENCUT_CODEX_BIN ||
	(process.platform === "win32" ? "codex.cmd" : "codex");

async function rewriteCaption({
	title,
}: {
	title: string;
}): Promise<{ caption?: string; error?: string; errorCode?: string }> {
	const prompt = `${loadStyle()}\n\nTitle: ${title}`;
	// Codex writes its final message here — more reliable than scraping stdout.
	const outPath = join(tmpdir(), `opencut-caption-${crypto.randomUUID()}.txt`);

	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn(
			[
				CODEX_BIN,
				"exec",
				"--skip-git-repo-check",
				"--sandbox",
				"read-only",
				"--ephemeral",
				"--output-last-message",
				outPath,
			],
			{ cwd: tmpdir(), stdin: "pipe", stdout: "ignore", stderr: "pipe" },
		);
	} catch (error) {
		if (isSpawnMissingBinaryError(error)) {
			return {
				errorCode: "CODEX_NOT_FOUND",
				error: "Codex CLI not found. Install it and run `codex login`.",
			};
		}
		return {
			errorCode: "REWRITE_FAILED",
			error: error instanceof Error ? error.message : String(error),
		};
	}

	// Feed the prompt over stdin (no arg escaping), then close it so Codex
	// stops waiting for input.
	const stdin = proc.stdin as {
		write(data: string): void;
		end(): Promise<number> | number;
	};
	stdin.write(prompt);
	await stdin.end();

	const timeout = setTimeout(() => proc.kill(), 90_000);
	const [stderr, exitCode] = await Promise.all([
		new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
		proc.exited,
	]);
	clearTimeout(timeout);

	const cleanup = () => {
		try {
			rmSync(outPath, { force: true });
		} catch {
			// best-effort
		}
	};

	if (exitCode !== 0) {
		cleanup();
		return {
			errorCode: "REWRITE_FAILED",
			error: `Codex exited with code ${exitCode}\n${stderr
				.split("\n")
				.slice(-5)
				.join("\n")}`,
		};
	}

	let raw = "";
	try {
		raw = readFileSync(outPath, "utf8");
	} catch {
		// no output file written
	}
	cleanup();

	const caption = raw
		.trim()
		.replace(/^["'`]+|["'`]+$/g, "")
		.trim();
	if (!caption) {
		return { errorCode: "REWRITE_FAILED", error: "Codex returned an empty caption" };
	}
	return { caption };
}

async function runDownload({ job }: { job: Job }): Promise<void> {
	mkdirSync(DOWNLOADS_DIR, { recursive: true });

	fetchTitle({ url: job.url }).then((title) => {
		job.title = title;
	});

	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn(
			[
				"yt-dlp",
				"--format",
				YTDLP_FORMAT,
				"--merge-output-format",
				"mp4",
				"--no-playlist",
				"--newline",
				"--output",
				job.path,
				job.url,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
	} catch (error) {
		job.status = "error";
		if (isSpawnMissingBinaryError(error)) {
			job.errorCode = "YTDLP_NOT_FOUND";
			job.error = "yt-dlp was not found on PATH.";
		} else {
			job.errorCode = "DOWNLOAD_FAILED";
			job.error = error instanceof Error ? error.message : String(error);
		}
		return;
	}

	const outputLines: string[] = [];
	const decoder = new TextDecoder();
	let pending = "";

	const consume = async (stream: ReadableStream<Uint8Array> | null) => {
		if (!stream) return;
		const reader = stream.getReader();
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			pending += decoder.decode(value, { stream: true });
			const lines = pending.split("\n");
			pending = lines.pop() ?? "";
			for (const rawLine of lines) {
				const line = rawLine.trim();
				if (!line) continue;
				outputLines.push(line);
				const progress = parseProgressLine({ line });
				if (progress) {
					job.status = "downloading";
					job.percent = progress.percent;
					if (progress.percent >= 100) {
						job.status = "processing";
					}
				}
			}
		}
	};

	await Promise.all([
		consume(proc.stdout as ReadableStream<Uint8Array>),
		consume(proc.stderr as ReadableStream<Uint8Array>),
	]);
	const exitCode = await proc.exited;

	if (exitCode !== 0) {
		job.status = "error";
		job.errorCode = "DOWNLOAD_FAILED";
		job.error = `yt-dlp exited with code ${exitCode}\n${outputLines
			.slice(-20)
			.join("\n")}`;
		return;
	}

	if (!(await Bun.file(job.path).exists())) {
		job.status = "error";
		job.errorCode = "DOWNLOAD_FAILED";
		job.error = "yt-dlp finished but no output file was produced.";
		return;
	}

	job.percent = 100;
	job.status = "done";
}

function corsHeaders({ request }: { request: Request }): HeadersInit {
	const origin = request.headers.get("origin") ?? "";
	const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
	return {
		"Access-Control-Allow-Origin": isLocal ? origin : "null",
		"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, X-Clip-Name",
	};
}

function json({
	request,
	body,
	status = 200,
}: {
	request: Request;
	body: unknown;
	status?: number;
}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			...corsHeaders({ request }),
		},
	});
}

/** Keep only filename-safe chars so a template id can't escape TEMPLATES_DIR. */
function sanitizeId({ id }: { id: string }): string {
	return id.replace(/[^A-Za-z0-9_-]/g, "");
}

/** Strip directory components / illegal chars so writes stay inside CLIPS_DIR. */
function sanitizeClipName({ name }: { name: string }): string {
	const base = name.split(/[\\/]/).pop() ?? name;
	const cleaned = base
		.replace(/[\\/:*?"<>|]/g, "")
		.trim()
		.replace(/^\.+/, "");
	if (!cleaned) return `clip-${crypto.randomUUID()}.mp4`;
	return cleaned.toLowerCase().endsWith(".mp4") ? cleaned : `${cleaned}.mp4`;
}

function isValidHttpUrl({ url }: { url: string }): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

const server = Bun.serve({
	port: PORT,
	async fetch(request) {
		const { pathname } = new URL(request.url);

		if (request.method === "OPTIONS") {
			return new Response(null, {
				status: 204,
				headers: corsHeaders({ request }),
			});
		}

		if (request.method === "GET" && pathname === "/health") {
			return json({
				request,
				body: { ok: true, ytdlp: await checkYtdlpCached() },
			});
		}

		if (request.method === "POST" && pathname === "/jobs") {
			let url: unknown;
			try {
				({ url } = (await request.json()) as { url?: unknown });
			} catch {
				return json({ request, body: { error: "Invalid JSON" }, status: 400 });
			}
			if (typeof url !== "string" || !isValidHttpUrl({ url })) {
				return json({
					request,
					body: { error: "A valid http(s) URL is required" },
					status: 400,
				});
			}

			const id = crypto.randomUUID();
			const job: Job = {
				id,
				url,
				status: "starting",
				percent: 0,
				title: "",
				path: jobFilePath({ id }),
			};
			jobs.set(id, job);
			runDownload({ job });
			return json({ request, body: { id }, status: 201 });
		}

		if (request.method === "POST" && pathname === "/rewrite") {
			let title: unknown;
			try {
				({ title } = (await request.json()) as { title?: unknown });
			} catch {
				return json({ request, body: { error: "Invalid JSON" }, status: 400 });
			}
			if (typeof title !== "string" || !title.trim()) {
				return json({
					request,
					body: { error: "A non-empty title is required" },
					status: 400,
				});
			}
			const result = await rewriteCaption({ title: title.trim() });
			if (result.caption) {
				return json({ request, body: { caption: result.caption } });
			}
			return json({
				request,
				body: { error: result.error, errorCode: result.errorCode },
				status: result.errorCode === "CODEX_NOT_FOUND" ? 503 : 502,
			});
		}

		// Save a finished clip (raw MP4 body, name in X-Clip-Name header).
		if (request.method === "POST" && pathname === "/save") {
			const bytes = new Uint8Array(await request.arrayBuffer());
			if (bytes.byteLength === 0) {
				return json({
					request,
					body: { error: "Empty clip body" },
					status: 400,
				});
			}
			let rawName = request.headers.get("x-clip-name") ?? "clip.mp4";
			try {
				rawName = decodeURIComponent(rawName);
			} catch {
				// Leave as-is if it isn't valid percent-encoding.
			}
			const name = sanitizeClipName({ name: rawName });
			mkdirSync(CLIPS_DIR, { recursive: true });
			let target = join(CLIPS_DIR, name);
			if (await Bun.file(target).exists()) {
				const stem = name.replace(/\.mp4$/i, "");
				target = join(CLIPS_DIR, `${stem}-${crypto.randomUUID().slice(0, 8)}.mp4`);
			}
			await Bun.write(target, bytes);
			return json({
				request,
				body: {
					ok: true,
					name: target.split(/[\\/]/).pop(),
					path: target,
					bytes: bytes.byteLength,
				},
				status: 201,
			});
		}

		// List saved clips (newest first).
		if (request.method === "GET" && pathname === "/clips") {
			let clips: Array<{
				name: string;
				path: string;
				bytes: number;
				modifiedMs: number;
			}> = [];
			try {
				clips = readdirSync(CLIPS_DIR)
					.filter((file) => file.toLowerCase().endsWith(".mp4"))
					.map((file) => {
						const full = join(CLIPS_DIR, file);
						const stat = statSync(full);
						return {
							name: file,
							path: full,
							bytes: stat.size,
							modifiedMs: stat.mtimeMs,
						};
					})
					.sort((a, b) => b.modifiedMs - a.modifiedMs);
			} catch {
				// No dir yet -> no clips.
			}
			return json({ request, body: { clips } });
		}

		// Serve a saved clip's bytes (the upload-queue extension fetches these).
		const clipFileMatch = pathname.match(new RegExp("^/clips/(.+)$"));
		if (request.method === "GET" && clipFileMatch) {
			let requested = clipFileMatch[1];
			try {
				requested = decodeURIComponent(requested);
			} catch {
				// Leave as-is if it isn't valid percent-encoding.
			}
			const name = sanitizeClipName({ name: requested });
			const file = Bun.file(join(CLIPS_DIR, name));
			if (!(await file.exists())) {
				return json({ request, body: { error: "Clip not found" }, status: 404 });
			}
			return new Response(file, {
				headers: {
					"Content-Type": "video/mp4",
					...corsHeaders({ request }),
				},
			});
		}

		// List all templates (global store).
		if (request.method === "GET" && pathname === "/templates") {
			let templates: unknown[] = [];
			try {
				templates = readdirSync(TEMPLATES_DIR)
					.filter((file) => file.toLowerCase().endsWith(".json"))
					.flatMap((file) => {
						try {
							return [JSON.parse(readFileSync(join(TEMPLATES_DIR, file), "utf8"))];
						} catch {
							return [];
						}
					});
			} catch {
				// No dir yet -> no templates.
			}
			return json({ request, body: { templates } });
		}

		// Save (create or overwrite) a template.
		if (request.method === "POST" && pathname === "/templates") {
			let template: { id?: unknown };
			let raw: string;
			try {
				raw = await request.text();
				template = JSON.parse(raw) as { id?: unknown };
			} catch {
				return json({ request, body: { error: "Invalid JSON" }, status: 400 });
			}
			const id = typeof template.id === "string" ? sanitizeId({ id: template.id }) : "";
			if (!id) {
				return json({
					request,
					body: { error: "Template must have a valid id" },
					status: 400,
				});
			}
			mkdirSync(TEMPLATES_DIR, { recursive: true });
			writeFileSync(join(TEMPLATES_DIR, `${id}.json`), raw);
			return json({ request, body: { ok: true, id: template.id }, status: 201 });
		}

		// Delete a template.
		const templateMatch = pathname.match(/^\/templates\/(.+)$/);
		if (request.method === "DELETE" && templateMatch) {
			const id = sanitizeId({ id: decodeURIComponent(templateMatch[1]) });
			if (id) {
				try {
					rmSync(join(TEMPLATES_DIR, `${id}.json`));
				} catch {
					// Already gone -> treat as success.
				}
			}
			return json({ request, body: { ok: true } });
		}

		const jobMatch = pathname.match(/^\/jobs\/([\w-]+)(\/file)?$/);
		if (request.method === "GET" && jobMatch) {
			const job = jobs.get(jobMatch[1]);
			if (!job) {
				return json({ request, body: { error: "Unknown job" }, status: 404 });
			}

			if (jobMatch[2] === "/file") {
				if (job.status !== "done") {
					return json({
						request,
						body: { error: "Job is not finished" },
						status: 409,
					});
				}
				return new Response(Bun.file(job.path), {
					headers: {
						"Content-Type": "video/mp4",
						...corsHeaders({ request }),
					},
				});
			}

			return json({
				request,
				body: {
					status: job.status,
					percent: job.percent,
					title: job.title,
					...(job.error !== undefined && { error: job.error }),
					...(job.errorCode !== undefined && { errorCode: job.errorCode }),
				},
			});
		}

		return json({ request, body: { error: "Not found" }, status: 404 });
	},
});

console.log(`[download-server] listening on http://localhost:${server.port}`);
console.log(`[download-server] downloads dir: ${DOWNLOADS_DIR}`);
checkYtdlpCached().then((ok) => {
	if (!ok) {
		console.warn(
			"[download-server] WARNING: yt-dlp not found on PATH. Install it (e.g. `brew install yt-dlp`) before downloading.",
		);
	}
});
