import { describe, expect, test } from "bun:test";
import { parseProgressLine } from "../parse";

describe("parseProgressLine", () => {
	test("parses a standard download progress line", () => {
		expect(
			parseProgressLine({
				line: "[download]  42.3% of 10.00MiB at 2.00MiB/s ETA 00:03",
			}),
		).toEqual({ percent: 42.3 });
	});

	test("parses 100%", () => {
		expect(
			parseProgressLine({ line: "[download] 100% of 10.00MiB in 00:05" }),
		).toEqual({ percent: 100 });
	});

	test("parses fragment-style progress", () => {
		expect(
			parseProgressLine({
				line: "[download]   0.1% of ~120.42MiB at 512.00KiB/s ETA 04:01 (frag 0/212)",
			}),
		).toEqual({ percent: 0.1 });
	});

	test("ignores non-progress lines", () => {
		expect(parseProgressLine({ line: "[Merger] Merging formats" })).toBeNull();
		expect(parseProgressLine({ line: "" })).toBeNull();
		expect(
			parseProgressLine({ line: "[download] Destination: /tmp/x.mp4" }),
		).toBeNull();
		expect(
			parseProgressLine({ line: "[youtube] abc: Downloading webpage" }),
		).toBeNull();
	});
});
