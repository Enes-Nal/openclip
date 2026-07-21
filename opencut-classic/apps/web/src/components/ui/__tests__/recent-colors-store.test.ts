import { describe, expect, it } from "bun:test";
import {
	MAX_RECENT_COLORS,
	computeNextRecent,
	normalizeHex,
} from "../recent-colors-store";

describe("normalizeHex", () => {
	it("strips leading # and lowercases", () => {
		expect(normalizeHex("#FF8800")).toBe("ff8800");
		expect(normalizeHex("AABBCC")).toBe("aabbcc");
	});

	it("accepts 8-digit alpha hex", () => {
		expect(normalizeHex("#FF8800CC")).toBe("ff8800cc");
	});

	it("rejects invalid input", () => {
		expect(normalizeHex("")).toBeNull();
		expect(normalizeHex("nothex")).toBeNull();
		expect(normalizeHex("fff")).toBeNull();
		expect(normalizeHex("ff88")).toBeNull();
	});
});

describe("computeNextRecent", () => {
	it("prepends a new color", () => {
		expect(computeNextRecent({ current: ["aabbcc"], hex: "ff8800" })).toEqual([
			"ff8800",
			"aabbcc",
		]);
	});

	it("normalizes before storing", () => {
		expect(computeNextRecent({ current: [], hex: "#FF8800" })).toEqual([
			"ff8800",
		]);
	});

	it("moves an existing color to the front without duplicating", () => {
		expect(
			computeNextRecent({ current: ["aabbcc", "ff8800"], hex: "#FF8800" }),
		).toEqual(["ff8800", "aabbcc"]);
	});

	it("treats a differing alpha as a distinct color", () => {
		expect(
			computeNextRecent({ current: ["ff8800"], hex: "ff8800cc" }),
		).toEqual(["ff8800cc", "ff8800"]);
	});

	it("caps the list at MAX_RECENT_COLORS, evicting the oldest", () => {
		const current = Array.from({ length: MAX_RECENT_COLORS }, (_, index) =>
			index.toString(16).padStart(6, "0"),
		);
		const next = computeNextRecent({ current, hex: "ffffff" });
		expect(next).toHaveLength(MAX_RECENT_COLORS);
		expect(next[0]).toBe("ffffff");
		expect(next).not.toContain(current[current.length - 1]);
	});

	it("returns the current list unchanged for invalid input", () => {
		const current = ["aabbcc"];
		expect(computeNextRecent({ current, hex: "nope" })).toBe(current);
	});
});
