"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { requestAutoExport } from "@/export/auto-export";
import { useEditor } from "@/editor/use-editor";
import {
	fetchJobFile,
	getJob,
	rewriteTitle,
	sanitizeFileName,
	startJob,
} from "@/media/download/client";
import {
	createProjectFromTemplateAsset,
	createProjectFromTemplateFile,
} from "@/templates/create-project";
import type { TTemplate } from "@/templates/types";

const POLL_INTERVAL_MS = 500;

type Phase =
	| { kind: "idle" }
	| { kind: "downloading"; percent: number; title: string }
	| { kind: "rewriting"; title: string }
	| { kind: "review"; file: File; title: string; fellBack: boolean }
	| { kind: "creating" }
	| { kind: "error"; message: string };

export function TemplateApplyDialog({
	template,
	open,
	onOpenChange,
}: {
	template: TTemplate | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const mediaAssets = useEditor((e) => e.media.getAssets());
	const [url, setUrl] = useState("");
	const [caption, setCaption] = useState("");
	const [phase, setPhase] = useState<Phase>({ kind: "idle" });

	const videoAssets = mediaAssets.filter(
		(asset) => asset.type === "video" && !asset.ephemeral,
	);
	const busy =
		phase.kind === "downloading" ||
		phase.kind === "rewriting" ||
		phase.kind === "creating";

	const close = () => {
		if (busy) return;
		setPhase({ kind: "idle" });
		setUrl("");
		setCaption("");
		onOpenChange(false);
	};

	const openProject = (projectId: string) => {
		// Full navigation on purpose: client-side routing keeps the current
		// EditorCore state (canvas size, media) until a remount.
		window.location.assign(`/editor/${projectId}`);
	};

	const applyWithAsset = async (assetId: string) => {
		if (!template) return;
		const asset = videoAssets.find((item) => item.id === assetId);
		if (!asset) return;
		setPhase({ kind: "creating" });
		try {
			const projectId = await createProjectFromTemplateAsset({
				template,
				asset,
				caption,
			});
			toast.success(`Project created from "${template.name}"`);
			openProject(projectId);
		} catch (error) {
			setPhase({
				kind: "error",
				message:
					error instanceof Error ? error.message : "Failed to create project",
			});
		}
	};

	const applyWithUrl = async () => {
		if (!template) return;
		const trimmed = url.trim();
		if (!trimmed) return;

		setPhase({ kind: "downloading", percent: 0, title: "" });
		let jobId: string;
		try {
			jobId = await startJob({ url: trimmed });
		} catch (error) {
			setPhase({
				kind: "error",
				message:
					error instanceof Error
						? `${error.message}. Is the download server running? Start it with \`bun run download-server\`.`
						: "Failed to start download",
			});
			return;
		}

		const poll = async () => {
			let state: Awaited<ReturnType<typeof getJob>>;
			try {
				state = await getJob({ id: jobId });
			} catch {
				setPhase({ kind: "error", message: "Lost contact with server" });
				return;
			}

			if (state.status === "error") {
				setPhase({
					kind: "error",
					message:
						state.errorCode === "YTDLP_NOT_FOUND"
							? "yt-dlp is not installed. Install it with `brew install yt-dlp`."
							: (state.error ?? "Download failed"),
				});
				return;
			}

			if (state.status !== "done") {
				setPhase({
					kind: "downloading",
					percent: state.percent,
					title: state.title,
				});
				setTimeout(poll, POLL_INTERVAL_MS);
				return;
			}

			// The server fetches the title asynchronously, so it's often not ready
			// the instant the download completes. Wait briefly for it to populate
			// (the whole caption flow depends on having the real title).
			let title = state.title;
			for (let attempt = 0; attempt < 12 && !title; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 400));
				try {
					title = (await getJob({ id: jobId })).title;
				} catch {
					break;
				}
			}
			if (!title) title = "Download";

			// Fetch the file, then rewrite the title into a caption for review.
			let file: File;
			try {
				const blob = await fetchJobFile({ id: jobId });
				file = new File([blob], `${sanitizeFileName({ name: title })}.mp4`, {
					type: "video/mp4",
				});
			} catch (error) {
				setPhase({
					kind: "error",
					message:
						error instanceof Error
							? error.message
							: "Failed to fetch the downloaded file",
				});
				return;
			}

			setPhase({ kind: "rewriting", title });
			const { caption: rewritten, fellBack } = await rewriteTitle({ title });
			setCaption(rewritten);
			setPhase({ kind: "review", file, title, fellBack });
		};
		setTimeout(poll, POLL_INTERVAL_MS);
	};

	const applyFromReview = async ({ exportAfter }: { exportAfter: boolean }) => {
		if (!template || phase.kind !== "review") return;
		const { file, title } = phase;
		setPhase({ kind: "creating" });
		try {
			const projectId = await createProjectFromTemplateFile({
				template,
				file,
				title,
				caption,
			});
			if (exportAfter) requestAutoExport({ projectId });
			toast.success(`Project created from "${template.name}"`);
			openProject(projectId);
		} catch (error) {
			setPhase({
				kind: "error",
				message:
					error instanceof Error ? error.message : "Failed to create project",
			});
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Use template “{template?.name}”</DialogTitle>
					<DialogDescription>
						Pick a video for the template’s main slot. A new project is
						created; this one is left untouched.
					</DialogDescription>
				</DialogHeader>

				<DialogBody>
					{phase.kind === "downloading" ? (
						<div className="flex flex-col gap-2">
							<span className="truncate text-sm font-medium">
								{phase.title || "Fetching video…"}
							</span>
							<div className="flex items-center gap-2">
								<Progress value={phase.percent} className="h-1.5 flex-1" />
								<span className="w-12 shrink-0 text-right text-xs text-muted-foreground">
									{Math.round(phase.percent)}%
								</span>
							</div>
						</div>
					) : phase.kind === "rewriting" ? (
						<div className="flex flex-col gap-1.5">
							<span className="truncate text-sm font-medium">{phase.title}</span>
							<p className="text-xs text-muted-foreground">
								Rewriting the title into your caption style…
							</p>
						</div>
					) : phase.kind === "creating" ? (
						<p className="text-sm text-muted-foreground">Creating project…</p>
					) : phase.kind === "review" ? (
						<div className="flex flex-col gap-3">
							<div className="flex flex-col gap-1">
								<span className="text-xs font-medium text-muted-foreground">
									Original title
								</span>
								<span className="truncate text-xs text-muted-foreground/80">
									{phase.title}
								</span>
							</div>

							<div className="flex flex-col gap-2">
								<span className="text-xs font-medium text-muted-foreground">
									Caption {phase.fellBack ? "" : "(AI rewritten — edit as needed)"}
								</span>
								<Textarea
									value={caption}
									onChange={(event) => setCaption(event.target.value)}
									rows={2}
									className="min-h-0 resize-none px-2 py-1.5 text-xs"
								/>
								{phase.fellBack && (
									<p className="text-[0.7rem] text-muted-foreground">
										AI rewrite unavailable — using the original title. Install
										Codex and run <code>codex login</code> to enable it.
									</p>
								)}
							</div>

							<div className="flex gap-2">
								<Button
									size="sm"
									variant="outline"
									className="h-8 flex-1"
									onClick={() => applyFromReview({ exportAfter: false })}
								>
									Apply
								</Button>
								<Button
									size="sm"
									className="h-8 flex-1"
									onClick={() => applyFromReview({ exportAfter: true })}
								>
									Apply & Export
								</Button>
							</div>
						</div>
					) : (
						<>
							<div className="flex flex-col gap-2">
								<span className="text-xs font-medium text-muted-foreground">
									Caption
								</span>
								<Textarea
									placeholder="Caption to overlay on the video (optional)"
									value={caption}
									onChange={(event) => setCaption(event.target.value)}
									rows={2}
									className="min-h-0 resize-none px-2 py-1.5 text-xs"
								/>
							</div>

							<div className="flex flex-col gap-2">
								<span className="text-xs font-medium text-muted-foreground">
									Download from URL
								</span>
								<div className="flex gap-2">
									<Input
										placeholder="Paste a video URL"
										value={url}
										onChange={(event) => setUrl(event.target.value)}
										onKeyDown={(event) => {
											if (event.key === "Enter") applyWithUrl();
										}}
										className="h-8 text-xs"
									/>
									<Button
										size="sm"
										className="h-8 shrink-0"
										disabled={url.trim().length === 0}
										onClick={applyWithUrl}
									>
										Download
									</Button>
								</div>
								<p className="text-[0.7rem] text-muted-foreground">
									The title is fetched and rewritten into your caption style for
									review before export.
								</p>
							</div>

							{videoAssets.length > 0 && (
								<div className="flex flex-col gap-2">
									<span className="text-xs font-medium text-muted-foreground">
										Or use a video from this project
									</span>
									<div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
										{videoAssets.map((asset) => (
											<Button
												key={asset.id}
												variant="ghost"
												size="sm"
												className="h-8 justify-start gap-2 px-2 text-xs"
												onClick={() => applyWithAsset(asset.id)}
											>
												{asset.thumbnailUrl ? (
													// eslint-disable-next-line @next/next/no-img-element
													<img
														src={asset.thumbnailUrl}
														alt=""
														className="h-5 w-8 rounded-sm object-cover"
													/>
												) : null}
												<span className="truncate">{asset.name}</span>
											</Button>
										))}
									</div>
								</div>
							)}

							{phase.kind === "error" && (
								<p className="whitespace-pre-wrap break-words text-xs text-destructive">
									{phase.message}
								</p>
							)}
						</>
					)}
				</DialogBody>
			</DialogContent>
		</Dialog>
	);
}
