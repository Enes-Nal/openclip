"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useDownload } from "@/media/download/use-download";
import { cn } from "@/utils/ui";
import { Cancel01Icon, Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

export function DownloadSection() {
	const { jobs, serverStatus, start, refreshHealth, dismiss } = useDownload();
	const [url, setUrl] = useState("");

	const handleStart = () => {
		const trimmed = url.trim();
		if (!trimmed) return;
		start({ url: trimmed });
		setUrl("");
	};

	if (serverStatus === "offline") {
		return (
			<div className="mb-2 rounded-md border border-dashed p-2 text-xs text-muted-foreground">
				<p>
					Download from URL requires the local server. Start it with{" "}
					<code className="rounded bg-muted px-1 py-0.5">
						bun run download-server
					</code>
				</p>
				<Button
					variant="ghost"
					size="sm"
					className="mt-1 h-6 px-2 text-xs"
					onClick={() => refreshHealth()}
				>
					Retry
				</Button>
			</div>
		);
	}

	if (serverStatus === "no-ytdlp") {
		return (
			<div className="mb-2 rounded-md border border-dashed p-2 text-xs text-muted-foreground">
				<p>
					yt-dlp is not installed. Install it with{" "}
					<code className="rounded bg-muted px-1 py-0.5">
						brew install yt-dlp
					</code>{" "}
					and restart the download server.
				</p>
				<Button
					variant="ghost"
					size="sm"
					className="mt-1 h-6 px-2 text-xs"
					onClick={() => refreshHealth()}
				>
					Retry
				</Button>
			</div>
		);
	}

	return (
		<div className="mb-2 flex flex-col gap-2">
			<div className="flex gap-2">
				<Input
					placeholder="Paste a video URL (YouTube, Twitch, …)"
					value={url}
					disabled={serverStatus !== "ready"}
					onChange={(event) => setUrl(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							handleStart();
						}
					}}
					className="h-8 text-xs"
				/>
				<Button
					size="sm"
					variant="secondary"
					className="h-8 shrink-0"
					disabled={serverStatus !== "ready" || url.trim().length === 0}
					onClick={handleStart}
					aria-label="Download from URL"
				>
					<HugeiconsIcon icon={Download04Icon} className="size-4" />
				</Button>
			</div>

			{jobs.map((job) => (
				<div
					key={job.id}
					className="flex flex-col gap-1 rounded-md border p-2 text-xs"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="truncate font-medium">
							{job.title || job.url}
						</span>
						<button
							type="button"
							aria-label="Dismiss download"
							className="text-muted-foreground hover:text-foreground"
							onClick={() => dismiss({ id: job.id })}
						>
							<HugeiconsIcon icon={Cancel01Icon} className="size-3" />
						</button>
					</div>
					{job.status === "error" ? (
						<p className="whitespace-pre-wrap break-words text-destructive">
							{job.error}
						</p>
					) : (
						<div className="flex items-center gap-2">
							<Progress value={job.percent} className="h-1.5 flex-1" />
							<span
								className={cn(
									"w-16 shrink-0 text-right text-muted-foreground",
								)}
							>
								{job.status === "importing"
									? "Importing…"
									: job.status === "processing"
										? "Merging…"
										: `${Math.round(job.percent)}%`}
							</span>
						</div>
					)}
				</div>
			))}
		</div>
	);
}
