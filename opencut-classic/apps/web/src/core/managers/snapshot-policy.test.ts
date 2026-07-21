import { describe, expect, test } from "bun:test";
import {
	shouldSnapshot,
	selectPrunedSnapshotIds,
} from "./snapshot-policy";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const INTERVAL = 2 * MINUTE;

describe("shouldSnapshot", () => {
	test("snapshots when there is no prior snapshot", () => {
		expect(
			shouldSnapshot({ now: 1_000, lastSnapshotAt: null, intervalMs: INTERVAL }),
		).toBe(true);
	});

	test("does not snapshot within the interval", () => {
		expect(
			shouldSnapshot({
				now: 5 * MINUTE,
				lastSnapshotAt: 5 * MINUTE - (INTERVAL - 1),
				intervalMs: INTERVAL,
			}),
		).toBe(false);
	});

	test("snapshots once the interval has elapsed", () => {
		expect(
			shouldSnapshot({
				now: 5 * MINUTE,
				lastSnapshotAt: 5 * MINUTE - INTERVAL,
				intervalMs: INTERVAL,
			}),
		).toBe(true);
	});
});

describe("selectPrunedSnapshotIds", () => {
	// Build metas at fixed ages (ms before `now`), newest first.
	function metaAt(id: string, ageMs: number, now: number) {
		return { id, createdAt: new Date(now - ageMs).toISOString() };
	}

	test("keeps everything when at or under keepRecent", () => {
		const now = 100 * DAY;
		const metas = [
			metaAt("a", 1 * MINUTE, now),
			metaAt("b", 2 * MINUTE, now),
		];
		expect(
			selectPrunedSnapshotIds({ metas, now, keepRecent: 20 }),
		).toEqual([]);
	});

	test("keeps the newest keepRecent verbatim", () => {
		const now = 100 * DAY;
		// 22 snapshots, 1 minute apart, all within the last hour.
		const metas = Array.from({ length: 22 }, (_, i) =>
			metaAt(`s${i}`, (i + 1) * MINUTE, now),
		);
		const deleted = selectPrunedSnapshotIds({ metas, now, keepRecent: 20 });
		// The 20 newest (s0..s19) are always kept.
		for (let i = 0; i < 20; i++) {
			expect(deleted).not.toContain(`s${i}`);
		}
	});

	test("thins older-than-keepRecent snapshots to one per hour within the past day", () => {
		const now = 100 * DAY;
		const keepRecent = 2;
		// Two recent (kept verbatim) + three in the SAME hour bucket (~5h ago).
		const metas = [
			metaAt("recent0", 1 * MINUTE, now),
			metaAt("recent1", 2 * MINUTE, now),
			metaAt("old_newest", 5 * HOUR + 1 * MINUTE, now),
			metaAt("old_mid", 5 * HOUR + 20 * MINUTE, now),
			metaAt("old_oldest", 5 * HOUR + 40 * MINUTE, now),
		];
		const deleted = selectPrunedSnapshotIds({ metas, now, keepRecent });
		// Same hour bucket: keep the newest of the bucket, delete the rest.
		expect(deleted).toContain("old_mid");
		expect(deleted).toContain("old_oldest");
		expect(deleted).not.toContain("old_newest");
		expect(deleted).not.toContain("recent0");
		expect(deleted).not.toContain("recent1");
	});

	test("thins snapshots older than a day to one per day", () => {
		const now = 100 * DAY;
		const keepRecent = 1;
		// One recent + three within the same day bucket (~3 days ago).
		const metas = [
			metaAt("recent", 1 * MINUTE, now),
			metaAt("d_newest", 3 * DAY + 1 * HOUR, now),
			metaAt("d_mid", 3 * DAY + 5 * HOUR, now),
			metaAt("d_oldest", 3 * DAY + 9 * HOUR, now),
		];
		const deleted = selectPrunedSnapshotIds({ metas, now, keepRecent });
		expect(deleted).toContain("d_mid");
		expect(deleted).toContain("d_oldest");
		expect(deleted).not.toContain("d_newest");
		expect(deleted).not.toContain("recent");
	});
});
