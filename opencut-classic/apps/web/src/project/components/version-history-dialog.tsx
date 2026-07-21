import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { useEditor } from "@/editor/use-editor";
import type { SnapshotMeta } from "@/services/storage/types";
import { toast } from "sonner";

function formatRelative(iso: string): string {
	const then = Date.parse(iso);
	const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
	if (seconds < 60) return "just now";
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
	const days = Math.round(hours / 24);
	return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function VersionHistoryDialog({
	isOpen,
	onOpenChange,
}: {
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActive());
	const projectId = activeProject?.metadata.id ?? null;

	const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
	const [isLoading, setIsLoading] = useState(false);
	const [restoringId, setRestoringId] = useState<string | null>(null);

	useEffect(() => {
		if (!isOpen || !projectId) return;
		let cancelled = false;
		setIsLoading(true);
		editor.snapshots
			.listSnapshots({ projectId })
			.then((list) => {
				if (!cancelled) setSnapshots(list);
			})
			.catch(() => {
				if (!cancelled) toast.error("Failed to load version history");
			})
			.finally(() => {
				if (!cancelled) setIsLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [isOpen, projectId, editor]);

	const handleRestore = async (snapshotId: string) => {
		if (restoringId) return;
		setRestoringId(snapshotId);
		try {
			await editor.snapshots.restore({ snapshotId });
			toast.success("Version restored", {
				description: "Your previous state was saved to history first.",
			});
			onOpenChange(false);
		} catch (error) {
			toast.error("Failed to restore version", {
				description:
					error instanceof Error ? error.message : "Please try again",
			});
		} finally {
			setRestoringId(null);
		}
	};

	return (
		<Dialog open={isOpen} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Version history</DialogTitle>
				</DialogHeader>
				<DialogBody>
					{isLoading ? (
						<p className="text-muted-foreground text-sm">Loading…</p>
					) : snapshots.length === 0 ? (
						<p className="text-muted-foreground text-sm">
							No saved versions yet. As you edit, versions are captured
							automatically.
						</p>
					) : (
						<ul className="flex max-h-[360px] flex-col gap-1 overflow-y-auto">
							{snapshots.map((snap) => (
								<li
									key={snap.id}
									className="hover:bg-accent flex items-center justify-between gap-3 rounded-sm px-2 py-2"
								>
									<div className="flex flex-col">
										<span
											className="text-sm"
											title={new Date(snap.createdAt).toLocaleString()}
										>
											{formatRelative(snap.createdAt)}
										</span>
										{snap.reason === "before-restore" ? (
											<span className="text-muted-foreground text-xs">
												Auto-saved before a restore
											</span>
										) : null}
									</div>
									<Button
										variant="outline"
										size="sm"
										disabled={restoringId !== null}
										onClick={() => handleRestore(snap.id)}
									>
										{restoringId === snap.id ? "Restoring…" : "Restore"}
									</Button>
								</li>
							))}
						</ul>
					)}
				</DialogBody>
			</DialogContent>
		</Dialog>
	);
}
