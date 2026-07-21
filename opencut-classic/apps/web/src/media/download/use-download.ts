import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useEditor } from "@/editor/use-editor";
import { processMediaAssets } from "@/media/processing";
import {
	checkHealth,
	fetchJobFile,
	getJob,
	sanitizeFileName,
	startJob,
	type DownloadJobStatus,
} from "./client";

const POLL_INTERVAL_MS = 500;

export type DownloadServerStatus = "unknown" | "offline" | "ready" | "no-ytdlp";

export interface DownloadJobView {
	id: string;
	url: string;
	status: DownloadJobStatus | "importing";
	percent: number;
	title: string;
	error?: string;
}

export function useDownload() {
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActive());
	const [jobs, setJobs] = useState<DownloadJobView[]>([]);
	const [serverStatus, setServerStatus] =
		useState<DownloadServerStatus>("unknown");
	const timersRef = useRef(new Map<string, ReturnType<typeof setInterval>>());

	const refreshHealth = useCallback(async () => {
		const health = await checkHealth();
		if (!health) {
			setServerStatus("offline");
		} else if (!health.ytdlp) {
			setServerStatus("no-ytdlp");
		} else {
			setServerStatus("ready");
		}
	}, []);

	useEffect(() => {
		let shouldIgnore = false;
		checkHealth().then((health) => {
			if (shouldIgnore) return;
			if (!health) {
				setServerStatus("offline");
			} else if (!health.ytdlp) {
				setServerStatus("no-ytdlp");
			} else {
				setServerStatus("ready");
			}
		});

		const timers = timersRef.current;
		return () => {
			shouldIgnore = true;
			timers.forEach((timer) => clearInterval(timer));
			timers.clear();
		};
	}, []);

	const patchJob = useCallback(
		({ id, patch }: { id: string; patch: Partial<DownloadJobView> }) => {
			setJobs((current) =>
				current.map((job) => (job.id === id ? { ...job, ...patch } : job)),
			);
		},
		[],
	);

	const stopPolling = useCallback(({ id }: { id: string }) => {
		const timer = timersRef.current.get(id);
		if (timer) {
			clearInterval(timer);
			timersRef.current.delete(id);
		}
	}, []);

	const importFinishedJob = useCallback(
		async ({ id, title }: { id: string; title: string }) => {
			const projectId = activeProject?.metadata.id;
			if (!projectId) {
				patchJob({
					id,
					patch: { status: "error", error: "No active project" },
				});
				return;
			}

			patchJob({ id, patch: { status: "importing", percent: 100, title } });
			try {
				const blob = await fetchJobFile({ id });
				const file = new File(
					[blob],
					`${sanitizeFileName({ name: title })}.mp4`,
					{ type: "video/mp4" },
				);
				const processedAssets = await processMediaAssets({ files: [file] });
				for (const asset of processedAssets) {
					await editor.media.addMediaAsset({ projectId, asset });
				}
				setJobs((current) => current.filter((job) => job.id !== id));
				toast.success(`Added "${title}" to media`);
			} catch (error) {
				patchJob({
					id,
					patch: {
						status: "error",
						error:
							error instanceof Error ? error.message : "Failed to import file",
					},
				});
			}
		},
		[activeProject?.metadata.id, editor, patchJob],
	);

	const start = useCallback(
		async ({ url }: { url: string }) => {
			let id: string;
			try {
				id = await startJob({ url });
			} catch (error) {
				toast.error(
					error instanceof Error ? error.message : "Failed to start download",
				);
				return;
			}

			setJobs((current) => [
				...current,
				{ id, url, status: "starting", percent: 0, title: "" },
			]);

			const timer = setInterval(async () => {
				let state: Awaited<ReturnType<typeof getJob>>;
				try {
					state = await getJob({ id });
				} catch {
					stopPolling({ id });
					patchJob({
						id,
						patch: { status: "error", error: "Lost contact with server" },
					});
					return;
				}

				if (state.status === "done") {
					stopPolling({ id });
					importFinishedJob({ id, title: state.title || "download" });
				} else if (state.status === "error") {
					stopPolling({ id });
					patchJob({
						id,
						patch: {
							status: "error",
							error:
								state.errorCode === "YTDLP_NOT_FOUND"
									? "yt-dlp is not installed. Install it with `brew install yt-dlp` and restart the server."
									: (state.error ?? "Download failed"),
						},
					});
				} else {
					patchJob({
						id,
						patch: {
							status: state.status,
							percent: state.percent,
							title: state.title,
						},
					});
				}
			}, POLL_INTERVAL_MS);
			timersRef.current.set(id, timer);
		},
		[importFinishedJob, patchJob, stopPolling],
	);

	const dismiss = useCallback(({ id }: { id: string }) => {
		setJobs((current) => current.filter((job) => job.id !== id));
	}, []);

	return { jobs, serverStatus, start, refreshHealth, dismiss };
}
