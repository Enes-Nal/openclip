export type SnapshotMetaLike = {
	id: string;
	createdAt: string;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function shouldSnapshot({
	now,
	lastSnapshotAt,
	intervalMs,
}: {
	now: number;
	lastSnapshotAt: number | null;
	intervalMs: number;
}): boolean {
	if (lastSnapshotAt === null) return true;
	return now - lastSnapshotAt >= intervalMs;
}

/**
 * Given all snapshot metadata for one project, return the ids that should be
 * DELETED. Keeps the newest `keepRecent` verbatim; thins the remainder to one
 * per hour (past day) then one per day (beyond). Deterministic given `now`.
 */
export function selectPrunedSnapshotIds({
	metas,
	now,
	keepRecent,
}: {
	metas: SnapshotMetaLike[];
	now: number;
	keepRecent: number;
}): string[] {
	// Newest first.
	const sorted = [...metas].sort(
		(a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
	);

	const recent = sorted.slice(0, keepRecent);
	const older = sorted.slice(keepRecent);

	const keep = new Set(recent.map((m) => m.id));
	const seenBuckets = new Set<string>();

	// `older` is already newest-first, so the first entry in each bucket is the
	// newest and is the one we keep.
	for (const meta of older) {
		const age = now - Date.parse(meta.createdAt);
		const bucket =
			age < DAY_MS
				? `h:${Math.floor(age / HOUR_MS)}`
				: `d:${Math.floor(age / DAY_MS)}`;
		if (!seenBuckets.has(bucket)) {
			seenBuckets.add(bucket);
			keep.add(meta.id);
		}
	}

	return sorted.filter((m) => !keep.has(m.id)).map((m) => m.id);
}
