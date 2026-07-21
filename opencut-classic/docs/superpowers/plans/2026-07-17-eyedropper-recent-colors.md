# Color Eyedropper + Recent Colors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a shared, persisted "recent colors" swatch row to the one color-picker component every editor surface uses (text / stroke / shape / gradient-background), and confirm the already-present eyedropper is reachable on all of them.

**Architecture:** All color pickers render `apps/web/src/components/ui/color-picker.tsx` (`ColorPicker` wraps `ColorPickerContent`). A new global store persists the last 12 committed colors to `localStorage` via `useSyncExternalStore` (copying the pattern in `custom-presets-store.ts`). Recording happens on commit only, inside `color-picker.tsx`, so no consumer changes. A swatch row in the popover reads the store and applies a color on click. The eyedropper already exists in `ColorPickerContent` and needs no code change.

**Tech Stack:** Next.js 16, React (`useSyncExternalStore`), TypeScript, Bun (`bun:test`), Tailwind. Package dir: `apps/web`.

## Global Constraints

- All commands run from `apps/web` (`cd apps/web` first). Test runner: `bun test`.
- `bun test` requires the preload mock; it is already configured in `bunfig.toml` — do not change it.
- Recent-color values are stored as lowercase hex **without** a leading `#`, 6 or 8 hex digits (8 = alpha). Capacity is exactly **12** (`MAX_RECENT_COLORS = 12`).
- Colors are recorded on **commit** (`onChangeEnd` / swatch click / inline-input commit), never during live `onChange` preview/drag.
- The store's pure core (`normalizeHex`, `computeNextRecent`) must not touch `localStorage`, `window`, or React, so it is unit-testable under `bun:test` (which has no DOM).
- Follow existing file style: tabs for indentation, named exports, `{ }`-object function args as used across the codebase.

---

## File Structure

- **Create:** `apps/web/src/components/ui/recent-colors-store.ts` — pure helpers + `localStorage`-backed store + `useRecentColors` hook + `recordRecentColor`.
- **Create:** `apps/web/src/components/ui/__tests__/recent-colors-store.test.ts` — unit tests for the pure core.
- **Modify:** `apps/web/src/components/ui/color-picker.tsx` — record on commit (both paths), add swatch row, remove the dead Custom/Saved `Select`.

No changes to consumer call sites (`property-param-field.tsx`, `background.tsx`, bookmarks, masks).

---

### Task 1: Recent-colors store (pure core + persistence)

**Files:**
- Create: `apps/web/src/components/ui/recent-colors-store.ts`
- Test: `apps/web/src/components/ui/__tests__/recent-colors-store.test.ts`

**Interfaces:**
- Consumes: nothing (self-contained; mirrors `apps/web/src/timeline/components/graph-editor/custom-presets-store.ts`).
- Produces:
  - `MAX_RECENT_COLORS: number` (= 12)
  - `normalizeHex(hex: string): string | null` — strip leading `#`, lowercase, return `null` unless it matches `^[0-9a-f]{6}([0-9a-f]{2})?$`.
  - `computeNextRecent({ current, hex }: { current: string[]; hex: string }): string[]` — normalize `hex`; if invalid, return `current` unchanged; otherwise move-to-front dedupe (exact normalized string incl. alpha) and cap at `MAX_RECENT_COLORS`.
  - `useRecentColors(): string[]` — snapshot hook, `[]` on server.
  - `recordRecentColor(hex: string): void` — apply `computeNextRecent` against the stored list, persist, notify.

- [ ] **Step 1: Write the failing test**

Create `apps/web/src/components/ui/__tests__/recent-colors-store.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/web && bun test src/components/ui/__tests__/recent-colors-store.test.ts`
Expected: FAIL — cannot resolve `../recent-colors-store` (module does not exist yet).

- [ ] **Step 3: Write the store**

Create `apps/web/src/components/ui/recent-colors-store.ts`:

```typescript
"use client";

import { useSyncExternalStore } from "react";

const STORAGE_KEY = "recent-colors";
export const MAX_RECENT_COLORS = 12;

const HEX_PATTERN = /^[0-9a-f]{6}([0-9a-f]{2})?$/;

export function normalizeHex(hex: string): string | null {
	const normalized = hex.replace(/^#/, "").toLowerCase();
	return HEX_PATTERN.test(normalized) ? normalized : null;
}

export function computeNextRecent({
	current,
	hex,
}: {
	current: string[];
	hex: string;
}): string[] {
	const normalized = normalizeHex(hex);
	if (!normalized) return current;
	const withoutDuplicate = current.filter((color) => color !== normalized);
	return [normalized, ...withoutDuplicate].slice(0, MAX_RECENT_COLORS);
}

let cachedColors: string[] | null = null;
const listeners = new Set<() => void>();

function isValidColorArray(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

function readFromStorage(): string[] {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		return isValidColorArray(parsed) ? parsed : [];
	} catch {
		// Silently recover — corrupted localStorage shouldn't crash the editor
		return [];
	}
}

function writeToStorage({ colors }: { colors: string[] }): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(colors));
	} catch {
		// Storage may be unavailable (private mode, quota) — ignore
	}
}

function getSnapshot(): string[] {
	cachedColors ??= readFromStorage();
	return cachedColors;
}

function getServerSnapshot(): string[] {
	return [];
}

function notify(): void {
	cachedColors = null;
	for (const listener of listeners) {
		listener();
	}
}

function onStorageChange(event: StorageEvent): void {
	if (event.key === STORAGE_KEY) notify();
}

function subscribe(listener: () => void): () => void {
	if (listeners.size === 0 && typeof window !== "undefined") {
		window.addEventListener("storage", onStorageChange);
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0 && typeof window !== "undefined") {
			window.removeEventListener("storage", onStorageChange);
		}
	};
}

export function useRecentColors(): string[] {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function recordRecentColor(hex: string): void {
	const next = computeNextRecent({ current: getSnapshot(), hex });
	if (next === getSnapshot()) return;
	writeToStorage({ colors: next });
	notify();
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/web && bun test src/components/ui/__tests__/recent-colors-store.test.ts`
Expected: PASS (all cases in both describe blocks).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/ui/recent-colors-store.ts apps/web/src/components/ui/__tests__/recent-colors-store.test.ts
git commit -m "feat: add persisted recent-colors store"
```

---

### Task 2: Wire recording + swatch row into the color picker

**Files:**
- Modify: `apps/web/src/components/ui/color-picker.tsx`

**Interfaces:**
- Consumes from Task 1: `useRecentColors()`, `recordRecentColor(hex)`.
- Produces: no new exported API. `ColorPicker` and `ColorPickerContent` keep their existing prop signatures; behavior gains recording-on-commit and a swatch row.

This task has no unit test (the store is already covered; the picker is a DOM/interaction component). Verification is done in the browser preview at the end. Make the three edits below, then verify.

- [ ] **Step 1: Import the store**

In `apps/web/src/components/ui/color-picker.tsx`, add to the imports near the top (after the `@/utils/color` import block, around line 29):

```typescript
import { recordRecentColor, useRecentColors } from "./recent-colors-store";
```

- [ ] **Step 2: Record on commit inside `ColorPickerContent`**

`ColorPickerContent` receives `onChangeEnd` as a prop and calls it from several commit paths (drag end, eyedropper, input commit, paste). Wrap it once so every commit records. Immediately after the props destructure in `ColorPickerContent` (right after line 57, `}: ColorPickerContentProps) {`), add:

```typescript
	const commitColor = (hex: string) => {
		recordRecentColor(hex);
		onChangeEnd?.(hex);
	};
```

Then replace **every** `onChangeEnd?.(...)` call inside `ColorPickerContent` with `commitColor(...)`:
- in `handleMouseUp` (currently `onChangeEnd(latestDragColorRef.current)`), change to `commitColor(latestDragColorRef.current)` (drop the `if (... && onChangeEnd)` guard's `onChangeEnd` term — keep the null check on the ref):

```typescript
		const handleMouseUp = () => {
			if (latestDragColorRef.current !== null) {
				commitColor(latestDragColorRef.current);
				latestDragColorRef.current = null;
			}
			setIsDragging(null);
		};
```

- in `handleEyeDropper`: replace `onChangeEnd?.(finalHex);` with `commitColor(finalHex);`
- in `commitInputValue` (two branches): replace both `onChangeEnd?.(nextHex);` and `onChangeEnd?.(finalHex);` with `commitColor(nextHex);` / `commitColor(finalHex);`
- in `handlePaste`: replace `onChangeEnd?.(finalHex);` with `commitColor(finalHex);`

Leave every `onChange?.(...)` (preview) call exactly as-is. `commitColor` is now the single commit path in `ColorPickerContent`; `onChangeEnd` is only referenced inside it.

- [ ] **Step 3: Record on commit inside the outer `ColorPicker` inline input**

The outer `ColorPicker` component has its own `commitInputValue(raw)` (around line 438) that calls `onChangeEnd?.(...)` for the inline hex field, which does not go through `ColorPickerContent`. Add recording there. Replace the two `onChangeEnd?.(...)` calls in the outer `commitInputValue` with a local commit that records first. Change the body of `commitInputValue` so both success branches record:

```typescript
		const commitInputValue = (raw: string) => {
			const input = raw.replace("#", "");
			const parsed = parseColorInput({ input, format: "hex" });
			if (parsed) {
				const nextHex = appendAlpha({ rgbHex: parsed, alpha });
				onChange?.(nextHex);
				recordRecentColor(nextHex);
				onChangeEnd?.(nextHex);
				return;
			}
			const extracted = extractColorFromText({ text: input });
			if (extracted) {
				const hasExplicitAlpha = extracted.length > 6;
				const finalHex = hasExplicitAlpha
					? extracted
					: appendAlpha({ rgbHex: extracted, alpha });
				onChange?.(finalHex);
				recordRecentColor(finalHex);
				onChangeEnd?.(finalHex);
			}
		};
```

Also update the outer `handlePaste` (around line 473) the same way — after `onChange?.(finalHex);` add `recordRecentColor(finalHex);` before `onChangeEnd?.(finalHex);`:

```typescript
		const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
			const pastedText = event.clipboardData.getData("text");
			const extractedHex = extractColorFromText({ text: pastedText });
			if (!extractedHex) return;
			event.preventDefault();
			const hasExplicitAlpha = extractedHex.length > 6;
			const finalHex = hasExplicitAlpha
				? extractedHex
				: appendAlpha({ rgbHex: extractedHex, alpha });
			onChange?.(finalHex);
			recordRecentColor(finalHex);
			onChangeEnd?.(finalHex);
		};
```

- [ ] **Step 4: Add the swatch row in `ColorPickerContent`**

Read recent colors at the top of `ColorPickerContent` (add near the other hooks, after `const [colorFormat, setColorFormat] = useState<ColorFormat>("hex");`):

```typescript
	const recentColors = useRecentColors();
```

Add a swatch-applying handler alongside `commitColor` (below the `commitColor` definition from Step 2):

```typescript
	const applyRecentColor = (hex: string) => {
		onChange?.(hex);
		commitColor(hex);
	};
```

Then, inside the popover body `<div className="px-2 flex flex-col gap-3">` (the one that closes just before line 403's `</div>`), add this block as the **last child**, immediately after the closing `</div>` of the format-select + input `<div className="flex items-center gap-2">` row (i.e. right before that outer `px-2` div closes):

```tsx
					{recentColors.length > 0 && (
						<div className="flex flex-col gap-1.5">
							<span className="text-muted-foreground text-xs">Recent</span>
							<div className="flex flex-wrap gap-1.5">
								{recentColors.map((hex) => (
									<button
										key={hex}
										type="button"
										title={`#${hex}`}
										aria-label={`Use color #${hex}`}
										onClick={() => applyRecentColor(hex)}
										className="size-5 relative cursor-pointer overflow-hidden rounded-sm border hover:ring-1 hover:ring-foreground/20"
									>
										<span
											className="absolute inset-0 dark:invert"
											style={CHECKERBOARD_STYLE}
										/>
										<span
											className="absolute inset-0"
											style={{ backgroundColor: `#${hex}` }}
										/>
									</button>
								))}
							</div>
						</div>
					)}
```

(`CHECKERBOARD_STYLE` is already defined at module scope in this file — reuse it.)

- [ ] **Step 5: Remove the dead Custom/Saved select**

In the `<header>` of `ColorPickerContent` (around lines 291-318), delete the `<Select>…</Select>` block that renders the `custom`/`saved` items. Keep the `<div>` holding the eyedropper `Button` and `PopoverClose`. To preserve the header's `justify-between` spacing, replace the removed select with an empty flex spacer or move the button group; simplest is to leave the header as `justify-end`:

Change:
```tsx
			<header className="border-b flex justify-between items-center pb-2 px-2">
				<Select defaultValue="custom">
					...
				</Select>
				<div>
```
to:
```tsx
			<header className="border-b flex justify-end items-center pb-2 px-2">
				<div>
```

Then remove now-unused imports if nothing else in the file uses them. `Select`, `SelectContent`, `SelectItem`, `SelectTrigger`, `SelectValue` are still used lower down for the color-format dropdown (`colorFormat`), so **keep** those imports. Verify by searching the file for `<Select` after the edit — the format dropdown should remain.

- [ ] **Step 6: Typecheck / lint the changed file**

Run: `cd apps/web && bun run lint && bunx tsc --noEmit`
Expected: `lint` passes clean; `tsc --noEmit` reports no new errors referencing `color-picker.tsx` or `recent-colors-store.ts`. (`apps/web` has no dedicated typecheck script — `lint` is `eslint src --ext .ts,.tsx`; `bunx tsc --noEmit` covers type errors.)

- [ ] **Step 7: Verify in the browser preview**

Start the dev server (via the preview tooling / `.claude/launch.json`, not raw bash) and open the editor. Then:
1. Select a text element → open its color param picker. Confirm the eyedropper icon button is present in the popover header.
2. Pick a couple of distinct colors (via saturation drag + commit, and via the eyedropper). Reopen the picker → confirm a "Recent" swatch row shows those colors, most-recent-first.
3. Click a recent swatch → confirm it applies to the element and moves to the front of the row.
4. Repeat the "recent row appears" check on a shape stroke/fill param and on the background custom-color picker (`Colors` section → custom swatch) to confirm the shared row works across surfaces.
5. Reload the page → confirm the recent row persists.

Capture a screenshot of the picker showing the eyedropper + recent row as proof.

- [ ] **Step 8: Commit**

```bash
git add apps/web/src/components/ui/color-picker.tsx
git commit -m "feat: recent colors swatch row across color pickers; drop dead saved-select"
```

---

## Self-Review

**Spec coverage:**
- Eyedropper across all surfaces → already present in shared `ColorPickerContent`; Task 2 Step 7.1 verifies. ✓
- Global localStorage store, 12, cross-tab sync → Task 1. ✓
- Record on commit only, both paths → Task 2 Steps 2-3. ✓
- Always-visible swatch row, hidden when empty, click applies + re-records → Task 2 Step 4. ✓
- Remove dead Custom/Saved select → Task 2 Step 5. ✓
- Unit test for store (normalize/dedupe/cap/invalid) → Task 1 Step 1. ✓
- No schema/migration → confirmed, none added. ✓

**Placeholder scan:** No TBD/TODO; all steps show concrete code/commands.

**Type consistency:** `normalizeHex`, `computeNextRecent({ current, hex })`, `MAX_RECENT_COLORS`, `useRecentColors`, `recordRecentColor` are named identically in Task 1's definition, its tests, and Task 2's usage. `commitColor` / `applyRecentColor` are local to `ColorPickerContent`. ✓
