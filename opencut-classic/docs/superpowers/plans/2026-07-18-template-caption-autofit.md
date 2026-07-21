# Template Caption + Auto-Resize Text + Media-Length Stretch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Applying a template from a clip URL prompts for a caption, substitutes it into the template text, auto-wraps and auto-shrinks that text to fit its box, and stretches the watermark/caption overlays to the media's length.

**Architecture:** Build on the existing (uncommitted) `frameWidth` word-wrap feature. Add a new `text/auto-resize.ts` module that binary-searches font size to fit a max height, wired into `measureTextLayout` behind new `autoResize.*` params. In `templates/apply.ts`, scale non-slot visual overlay timings by `mediaDuration / slotDuration` and substitute an optional caption for `{title}`. The apply dialog gains a caption input threaded through `create-project.ts`. Built-in templates opt into wrap + shrink.

**Tech Stack:** TypeScript, Next.js 16, Bun (`bun test`), React, HTML Canvas 2D text measurement. Repo: `opencut-classic/apps/web`, branch `feat/templates-and-url-download`.

## Global Constraints

- Work in `/Users/nal/Documents/opencutremix/opencut-classic`; all source paths below are under `apps/web/src/`.
- Run tests with `bun test` from `apps/web/` (needs the `opencut-wasm` mock preload via `bunfig.toml`/`test-setup.ts` — already configured).
- Text `fontSize`, `frameWidth`, and the new `autoResize.maxHeight`/`minFontSize` all use the **reference-unit** convention: rendered px = value × canvasHeight / `FONT_SIZE_SCALE_REFERENCE` (=90).
- MediaTime helpers from `@/wasm`: `mediaTimeFromSeconds({ seconds })`, `mediaTimeToSeconds({ time })`, `ZERO_MEDIA_TIME`.
- **Commit hygiene (critical):** the working tree already holds the user's uncommitted `frameWidth` WIP across ~14 files. Never run `git add -A`/`git add .`. Stage only the explicit file paths named in each task's commit step. Tasks 1, 3, 4, 5, 6 touch only new or non-WIP files (clean). Task 2 touches two WIP-modified files (`text/primitives.ts`, `text/measure-element.ts`) — its commit step calls this out and requires user confirmation before staging them.
- Default off: every new param defaults to a no-op so existing text and the WIP wrap behavior are byte-identical when the params are unset.

---

## File Structure

- **Create** `text/auto-resize.ts` — `fitFontSize` binary-search shrink (pure, testable).
- **Create** `text/__tests__/auto-resize.test.ts` — shrink unit tests (deterministic fake ctx).
- **Modify** `text/primitives.ts` (WIP) — extend `TextLayoutParams` with `autoResize` fields; call `fitFontSize` in `measureTextLayout`.
- **Modify** `text/measure-element.ts` (WIP) — read the three `autoResize.*` params.
- **Modify** `params/registry.ts` — register the three `autoResize.*` params.
- **Modify** `components/editor/panels/properties/registry.tsx` — surface them in the text spacing group.
- **Modify** `templates/apply.ts` — media-length stretch + caption substitution + `caption` in `ApplyMediaInfo`.
- **Modify** `templates/create-project.ts` — thread `caption` through.
- **Modify** `components/editor/panels/assets/views/template-apply-dialog.tsx` — caption input.
- **Modify** `templates/builtin/definitions.ts` — `frameWidth` + `autoResize.*` on the title element.
- **Modify** `templates/__tests__/apply.test.ts` — stretch + caption tests.

---

## Task 1: `fitFontSize` shrink module

**Files:**
- Create: `apps/web/src/text/auto-resize.ts`
- Test: `apps/web/src/text/__tests__/auto-resize.test.ts`

**Interfaces:**
- Consumes: `wrapTextToWidth` and `TextCanvasContext` from `@/text/layout`; `FONT_SIZE_SCALE_REFERENCE` from `@/text/typography`.
- Produces: `fitFontSize({ content, fontSize, minFontSize, maxHeightPx, frameWidthPx, lineHeight, letterSpacingPx, fontFamily, fontWeight, fontStyle, canvasHeight, ctx }): number` — returns the chosen (unscaled, reference-unit) font size.

**Design notes:** The block height at a candidate reference `size` is `lineCount × (size × canvasHeight/90) × lineHeight`, where `lineCount` comes from wrapping `content` at `frameWidthPx` **measured at that candidate's scaled font**. We must set `ctx.font`/`letterSpacing` per candidate before wrapping so `wrapTextToWidth`'s `ctx.measureText` reflects the candidate size. Binary-search the largest integer-free size in `[minFontSize, fontSize]` whose block height ≤ `maxHeightPx`; if even `minFontSize` overflows, return `minFontSize`. Search on a fixed number of iterations (e.g. 24) over the continuous range for determinism.

- [ ] **Step 1: Write the failing test**

Create `apps/web/src/text/__tests__/auto-resize.test.ts`:

```ts
import { describe, expect, it } from "bun:test";

import { fitFontSize } from "../auto-resize";
import type { TextCanvasContext } from "../layout";

/**
 * Deterministic fake 2D context: each character is exactly 1 unit wide at the
 * font size encoded into `ctx.font` as "<size>px". So a line's measured width
 * == charCount × size. Lets tests reason about wrap + shrink without a canvas.
 */
function fakeCtx(): TextCanvasContext {
	let sizePx = 1;
	return {
		set font(value: string) {
			const m = /(\d+(?:\.\d+)?)px/.exec(value);
			sizePx = m ? Number(m[1]) : 1;
		},
		get font() {
			return `${sizePx}px sans-serif`;
		},
		letterSpacing: "0px",
		textBaseline: "",
		save() {},
		restore() {},
		measureText(text: string) {
			return { width: text.length * sizePx } as TextMetrics;
		},
	} as unknown as TextCanvasContext;
}

const base = {
	content: "aa bb cc dd",
	fontSize: 10,
	minFontSize: 2,
	frameWidthPx: 50, // canvasHeight 90 → frameWidth px unchanged in these tests
	lineHeight: 1,
	letterSpacingPx: 0,
	fontFamily: "Arial",
	fontWeight: "normal" as const,
	fontStyle: "normal" as const,
	canvasHeight: 90,
};

describe("fitFontSize", () => {
	it("keeps fontSize when the wrapped block already fits maxHeight", () => {
		// At size 10: chars/line = 50/10 = 5 → "aa bb"(5),"cc dd"(5) = 2 lines.
		// block height = 2 × 10 × 1 = 20 ≤ 100 → no shrink.
		expect(
			fitFontSize({ ...base, maxHeightPx: 100, ctx: fakeCtx() }),
		).toBeCloseTo(10, 5);
	});

	it("shrinks until the wrapped block fits maxHeight", () => {
		// maxHeight 20 forces ≤ 2 lines worth of height at the chosen size.
		// Smaller size packs more chars/line (fewer lines) AND shorter lines,
		// so the largest size whose block ≤ 20 is below 10.
		const size = fitFontSize({ ...base, maxHeightPx: 20, ctx: fakeCtx() });
		expect(size).toBeLessThan(10);
		expect(size).toBeGreaterThanOrEqual(2);
	});

	it("returns minFontSize when nothing fits", () => {
		expect(
			fitFontSize({ ...base, maxHeightPx: 0.0001, ctx: fakeCtx() }),
		).toBeCloseTo(2, 5);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/web && bun test src/text/__tests__/auto-resize.test.ts`
Expected: FAIL — `Cannot find module '../auto-resize'` (or `fitFontSize is not a function`).

- [ ] **Step 3: Write minimal implementation**

Create `apps/web/src/text/auto-resize.ts`:

```ts
import { wrapTextToWidth, type TextCanvasContext } from "./layout";
import { FONT_SIZE_SCALE_REFERENCE } from "./typography";
import {
	buildTextFontString,
	type TextFontStyle,
	type TextFontWeight,
} from "./primitives";

const SEARCH_ITERATIONS = 24;

/**
 * Largest reference-unit font size in [minFontSize, fontSize] whose wrapped
 * block height fits `maxHeightPx`. Wrapping is measured at each candidate size
 * so line counts reflect that size. Returns `minFontSize` if nothing fits.
 */
export function fitFontSize({
	content,
	fontSize,
	minFontSize,
	maxHeightPx,
	frameWidthPx,
	lineHeight,
	letterSpacingPx,
	fontFamily,
	fontWeight,
	fontStyle,
	canvasHeight,
	ctx,
}: {
	content: string;
	fontSize: number;
	minFontSize: number;
	maxHeightPx: number;
	frameWidthPx: number;
	lineHeight: number;
	letterSpacingPx: number;
	fontFamily: string;
	fontWeight: TextFontWeight;
	fontStyle: TextFontStyle;
	canvasHeight: number;
	ctx: TextCanvasContext;
}): number {
	const scale = canvasHeight / FONT_SIZE_SCALE_REFERENCE;

	const blockHeightAt = (size: number): number => {
		const scaledFontSize = size * scale;
		ctx.save();
		ctx.font = buildTextFontString({
			fontFamily,
			fontWeight,
			fontStyle,
			scaledFontSize,
		});
		if ("letterSpacing" in ctx) {
			(ctx as { letterSpacing: string }).letterSpacing = `${letterSpacingPx}px`;
		}
		const lines =
			frameWidthPx > 0
				? wrapTextToWidth({ ctx, text: content, maxWidth: frameWidthPx })
				: content.split("\n");
		ctx.restore();
		return lines.length * scaledFontSize * lineHeight;
	};

	const lo = Math.max(0, Math.min(minFontSize, fontSize));
	const hi = Math.max(lo, fontSize);
	if (blockHeightAt(hi) <= maxHeightPx) return hi;

	let low = lo;
	let high = hi;
	for (let i = 0; i < SEARCH_ITERATIONS; i++) {
		const mid = (low + high) / 2;
		if (blockHeightAt(mid) <= maxHeightPx) {
			low = mid;
		} else {
			high = mid;
		}
	}
	return low;
}
```

Note: `buildTextFontString`, `TextFontWeight`, and `TextFontStyle` are already exported from `text/primitives.ts` (verified). Importing them here does not create a cycle at module-eval time because `auto-resize.ts` is only *called* from `primitives.ts`, not imported at its top level until Task 2 (Task 2 imports `fitFontSize` lazily inside the function body to avoid a static cycle — see Task 2).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/web && bun test src/text/__tests__/auto-resize.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Typecheck the new module**

Run: `cd apps/web && bunx tsc --noEmit 2>&1 | grep -E "auto-resize" || echo "no auto-resize type errors"`
Expected: `no auto-resize type errors`.

- [ ] **Step 6: Commit**

```bash
cd /Users/nal/Documents/opencutremix/opencut-classic
git add apps/web/src/text/auto-resize.ts apps/web/src/text/__tests__/auto-resize.test.ts
git commit -m "feat: fitFontSize shrink-to-fit for auto-resize text"
```

Both paths are net-new (the `__tests__` dir is untracked). This commit does not touch any WIP file.

---

## Task 2: Wire auto-resize into text measurement

**Files:**
- Modify: `apps/web/src/text/primitives.ts` (WIP-modified — see commit step)
- Modify: `apps/web/src/text/measure-element.ts` (WIP-modified — see commit step)
- Test: `apps/web/src/text/__tests__/auto-resize.test.ts` (add a `measureTextLayout` case)

**Interfaces:**
- Consumes: `fitFontSize` from `@/text/auto-resize` (Task 1).
- Produces: `TextLayoutParams` gains optional `autoResize?: { enabled: boolean; maxHeight: number; minFontSize: number }`. `measureTextLayout` applies shrink when `autoResize.enabled && frameWidthPx > 0 && autoResize.maxHeight > 0`. `buildTextLayoutParamsFromElement` reads params `autoResize.enabled` (bool, default `false`), `autoResize.maxHeight` (number, default `0`), `autoResize.minFontSize` (number, default `0`).

- [ ] **Step 1: Write the failing test**

Append to `apps/web/src/text/__tests__/auto-resize.test.ts`:

```ts
import { measureTextLayout, type TextLayoutParams } from "../primitives";

describe("measureTextLayout auto-resize", () => {
	const base: TextLayoutParams = {
		content: "aa bb cc dd",
		fontSize: 10,
		fontFamily: "Arial",
		fontWeight: "normal",
		fontStyle: "normal",
		textAlign: "center",
		lineHeight: 1,
		frameWidth: 50, // canvasHeight 90 → px unchanged
	};

	it("shrinks the resolved font when the block exceeds maxHeight", () => {
		const shrunk = measureTextLayout({
			text: {
				...base,
				autoResize: { enabled: true, maxHeight: 20, minFontSize: 2 },
			},
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		const unshrunk = measureTextLayout({
			text: base,
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		expect(shrunk.scaledFontSize).toBeLessThan(unshrunk.scaledFontSize);
	});

	it("is a no-op when autoResize.enabled is false", () => {
		const off = measureTextLayout({
			text: {
				...base,
				autoResize: { enabled: false, maxHeight: 20, minFontSize: 2 },
			},
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		const plain = measureTextLayout({
			text: base,
			canvasHeight: 90,
			ctx: fakeCtx(),
		});
		expect(off.scaledFontSize).toBeCloseTo(plain.scaledFontSize, 5);
		expect(off.lines).toEqual(plain.lines);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/web && bun test src/text/__tests__/auto-resize.test.ts`
Expected: FAIL — `autoResize` not a known property / `scaledFontSize` not shrunk (both layouts equal).

- [ ] **Step 3a: Extend `TextLayoutParams` in `text/primitives.ts`**

In `apps/web/src/text/primitives.ts`, add to the `TextLayoutParams` interface (after the `frameWidth?` field):

```ts
	/**
	 * Optional shrink-to-fit. When `enabled` and `frameWidth > 0` and
	 * `maxHeight > 0`, the font size is reduced (down to `minFontSize`) until
	 * the wrapped block fits `maxHeight` reference units tall.
	 */
	autoResize?: {
		enabled: boolean;
		maxHeight: number;
		minFontSize: number;
	};
```

- [ ] **Step 3b: Apply shrink in `measureTextLayout`**

In `apps/web/src/text/primitives.ts`, replace the body of `measureTextLayout` so it computes an effective font size before resolving. Change the current start:

```ts
export function measureTextLayout({
	text,
	canvasHeight,
	ctx,
}: {
	text: TextLayoutParams;
	canvasHeight: number;
	ctx: TextCanvasContext;
}): MeasuredTextLayout {
	const resolvedLayout = resolveTextLayout({ text, canvasHeight });
```

to:

```ts
export function measureTextLayout({
	text,
	canvasHeight,
	ctx,
}: {
	text: TextLayoutParams;
	canvasHeight: number;
	ctx: TextCanvasContext;
}): MeasuredTextLayout {
	const fittedText = applyAutoResize({ text, canvasHeight, ctx });
	const resolvedLayout = resolveTextLayout({ text: fittedText, canvasHeight });
```

Then, below `resolveTextLayout` in the same file, add the helper (lazy `require`/dynamic import avoided — use a static import at top: `import { fitFontSize } from "./auto-resize";`):

```ts
function applyAutoResize({
	text,
	canvasHeight,
	ctx,
}: {
	text: TextLayoutParams;
	canvasHeight: number;
	ctx: TextCanvasContext;
}): TextLayoutParams {
	const ar = text.autoResize;
	const resolved = resolveTextLayout({ text, canvasHeight });
	if (
		!ar?.enabled ||
		resolved.frameWidthPx <= 0 ||
		!(ar.maxHeight > 0)
	) {
		return text;
	}
	const maxHeightPx = ar.maxHeight * (canvasHeight / FONT_SIZE_SCALE_REFERENCE);
	const fontSize = fitFontSize({
		content: text.content,
		fontSize: text.fontSize,
		minFontSize: ar.minFontSize,
		maxHeightPx,
		frameWidthPx: resolved.frameWidthPx,
		lineHeight: text.lineHeight ?? DEFAULTS.text.lineHeight,
		letterSpacingPx: resolved.letterSpacing,
		fontFamily: text.fontFamily,
		fontWeight: text.fontWeight,
		fontStyle: text.fontStyle,
		canvasHeight,
		ctx,
	});
	return { ...text, fontSize };
}
```

Add the import at the top of `text/primitives.ts` if not present:

```ts
import { fitFontSize } from "./auto-resize";
```

`DEFAULTS` and `FONT_SIZE_SCALE_REFERENCE` are already imported in this file (verified). `frameWidthPx` is recomputed from `resolveTextLayout(text)` using the element's original `frameWidth`, which is font-size-independent, so recomputing after the font changes is unnecessary — the shrink only changes `fontSize`.

**Cycle note:** `auto-resize.ts` imports `buildTextFontString`/type aliases from `primitives.ts`, and `primitives.ts` imports `fitFontSize` from `auto-resize.ts`. This is a static import cycle but a safe one: neither module reads the other's bindings at module-eval time (both only use them inside function bodies), so ES module live bindings resolve correctly. Verify no runtime error in Step 5. If bun flags the cycle, break it by moving `buildTextFontString` + the `TextFontWeight`/`TextFontStyle` type aliases into `text/layout.ts` (which both import) — but only if needed.

- [ ] **Step 4a: Read the params in `measure-element.ts`**

In `apps/web/src/text/measure-element.ts`, inside `buildTextLayoutParamsFromElement`, add after the `frameWidth` field:

```ts
		autoResize: {
			enabled: readBooleanParam({
				params: element.params,
				key: "autoResize.enabled",
				fallback: false,
			}),
			maxHeight: readNumberParam({
				params: element.params,
				key: "autoResize.maxHeight",
				fallback: 0,
			}),
			minFontSize: readNumberParam({
				params: element.params,
				key: "autoResize.minFontSize",
				fallback: 0,
			}),
		},
```

`readBooleanParam` and `readNumberParam` already exist in this file (verified).

- [ ] **Step 4b: Run the auto-resize tests**

Run: `cd apps/web && bun test src/text/__tests__/auto-resize.test.ts`
Expected: PASS (5 tests total).

- [ ] **Step 4c: Run the existing wrap tests (no regression)**

Run: `cd apps/web && bun test src/text/__tests__/wrap.test.ts`
Expected: PASS (unchanged — `autoResize` unset is a no-op).

- [ ] **Step 5: Typecheck**

Run: `cd apps/web && bunx tsc --noEmit 2>&1 | grep -E "primitives|measure-element|auto-resize" || echo "no text type errors"`
Expected: `no text type errors`. Also confirm no module-cycle runtime error appeared in the test runs above.

- [ ] **Step 6: Commit (WIP-overlap — confirm staging with the user first)**

`text/primitives.ts` and `text/measure-element.ts` are part of the user's uncommitted `frameWidth` WIP. **Before staging, tell the user:** "Task 2 edits `text/primitives.ts` and `text/measure-element.ts`, which contain your uncommitted frameWidth WIP. Staging these files commits my auto-resize additions *and* your WIP lines in the same two files. OK to commit both files together, or do you want to commit your WIP first?" Then:

```bash
cd /Users/nal/Documents/opencutremix/opencut-classic
git add apps/web/src/text/primitives.ts apps/web/src/text/measure-element.ts apps/web/src/text/__tests__/auto-resize.test.ts
git commit -m "feat: apply auto-resize shrink in measureTextLayout"
```

---

## Task 3: Register `autoResize.*` params + properties panel

**Files:**
- Modify: `apps/web/src/params/registry.ts`
- Modify: `apps/web/src/components/editor/panels/properties/registry.tsx`

**Interfaces:**
- Consumes: nothing new.
- Produces: three registered text params (`autoResize.enabled`, `autoResize.maxHeight`, `autoResize.minFontSize`) shown in the text "spacing" group, so the fields are editable in the UI and round-trip through storage.

- [ ] **Step 1: Add the params to `params/registry.ts`**

In `apps/web/src/params/registry.ts`, immediately after the `frameWidth` entry (the block ending `keyframable: false,` around line 275), add:

```ts
	{
		key: "autoResize.enabled",
		label: "Auto Resize",
		type: "boolean",
		default: false,
		keyframable: false,
	},
	{
		key: "autoResize.maxHeight",
		label: "Auto Resize Max Height",
		type: "number",
		default: 0,
		min: 0,
		step: 1,
		keyframable: false,
		dependencies: [{ param: "autoResize.enabled", equals: true }],
	},
	{
		key: "autoResize.minFontSize",
		label: "Auto Resize Min Size",
		type: "number",
		default: 0,
		min: 0,
		step: 0.1,
		keyframable: false,
		dependencies: [{ param: "autoResize.enabled", equals: true }],
	},
```

The `dependencies` shape matches the existing `background.color` entry (verified: `dependencies: [{ param: "background.enabled", equals: true }]`).

- [ ] **Step 2: Add the keys to the properties panel group**

In `apps/web/src/components/editor/panels/properties/registry.tsx`, extend `TEXT_SPACING_PARAM_KEYS`:

```ts
const TEXT_SPACING_PARAM_KEYS = [
	"letterSpacing",
	"lineHeight",
	"frameWidth",
	"autoResize.enabled",
	"autoResize.maxHeight",
	"autoResize.minFontSize",
] as const;
```

- [ ] **Step 3: Typecheck**

Run: `cd apps/web && bunx tsc --noEmit 2>&1 | grep -E "params/registry|properties/registry" || echo "no registry type errors"`
Expected: `no registry type errors`.

- [ ] **Step 4: Commit**

```bash
cd /Users/nal/Documents/opencutremix/opencut-classic
git add apps/web/src/params/registry.ts apps/web/src/components/editor/panels/properties/registry.tsx
git commit -m "feat: register autoResize text params + properties panel controls"
```

`properties/registry.tsx` is a WIP-modified file (it added `frameWidth` to the group). This edit only appends three lines to an array the WIP already touched; the same confirmation as Task 2 applies if the user asked to keep commits WIP-free — mention it, then stage the two explicit paths above (do not `git add -A`).

---

## Task 4: Media-length stretch + caption in `templates/apply.ts`

**Files:**
- Modify: `apps/web/src/templates/apply.ts`
- Test: `apps/web/src/templates/__tests__/apply.test.ts`

**Interfaces:**
- Consumes: `mediaTimeToSeconds`, `mediaTimeFromSeconds`, `ZERO_MEDIA_TIME` from `@/wasm`.
- Produces: `ApplyMediaInfo` gains `caption?: string`. `buildProjectFromTemplate` scales non-slot visual overlay timings by `factor = media.duration / slot.sourceDuration` and substitutes `caption` (falling back to `title`) for `{title}`.

- [ ] **Step 1: Update existing tests + add new ones (write the failing tests)**

In `apps/web/src/templates/__tests__/apply.test.ts`:

Change the existing `{title}` test (currently asserting `text.startTime` is `1s`) to expect the stretched start time. The fixture slot media is 45s and `NEW_MEDIA.duration` is 720s → `factor = 16`. Replace the `substitutes {title}` test body with:

```ts
	test("substitutes {title} in text content and stretches its timing", () => {
		const project = applyFixture();
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("My new episode");
		expect(text.params.fontSize).toBe(68);
		// factor = 720 / 45 = 16; fixture text was startTime 1s, duration 5s.
		expect(text.startTime).toBe(mediaTimeFromSeconds({ seconds: 16 }));
		expect(text.duration).toBe(mediaTimeFromSeconds({ seconds: 80 }));
	});
```

Add two new tests to the `describe` block:

```ts
	test("caption overrides {title} when provided", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, caption: "Hello 👋 world" },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("Hello 👋 world");
	});

	test("blank caption falls back to the media title", () => {
		const project = buildProjectFromTemplate({
			template: createFixtureTemplate(),
			projectName: "x",
			mediaAssetId: "new-asset-1",
			media: { ...NEW_MEDIA, caption: "   " },
		});
		const textTrack = project.scenes[0].tracks.overlay.find(
			(track) => track.type === "text",
		);
		const text = requireTextElement(textTrack?.elements[0]);
		expect(text.params.content).toBe("My new episode");
	});

	test("leaves audio elements verbatim (not stretched)", () => {
		const project = applyFixture();
		const audio = project.scenes[0].tracks.audio[0].elements[0];
		expect(audio.duration).toBe(mediaTimeFromSeconds({ seconds: 30 }));
		expect(audio.startTime).toBe(ZERO_MEDIA_TIME);
	});
```

The existing `keeps non-slot elements otherwise verbatim` test already asserts audio duration 30s — leave it; the new test makes the intent explicit. The existing slot test asserting `pip.startTime` is `2s` stays valid (slot elements keep `startTime`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/web && bun test src/templates/__tests__/apply.test.ts`
Expected: FAIL — text `startTime` still `1s` (not stretched), `caption` not a known field / not applied.

- [ ] **Step 3: Implement the stretch + caption in `apply.ts`**

In `apps/web/src/templates/apply.ts`:

3a. Extend the import from `@/wasm` to include `mediaTimeToSeconds`:

```ts
import { mediaTimeFromSeconds, mediaTimeToSeconds, ZERO_MEDIA_TIME } from "@/wasm";
```

3b. Add `caption` to `ApplyMediaInfo`:

```ts
export interface ApplyMediaInfo {
	width: number;
	height: number;
	/** seconds */
	duration: number;
	title: string;
	/** Optional caption; when non-empty it replaces {title}. */
	caption?: string;
}
```

3c. Add a stretch helper near the top of the file (after the imports):

```ts
const VISUAL_STRETCH_TYPES = new Set(["text", "image", "graphic", "sticker"]);

function scaleMediaTime({
	time,
	factor,
}: {
	time: import("@/wasm").MediaTime;
	factor: number;
}) {
	return mediaTimeFromSeconds({
		seconds: mediaTimeToSeconds({ time }) * factor,
	});
}

function stretchElement({
	element,
	factor,
}: {
	element: TimelineElement;
	factor: number;
}): TimelineElement {
	if (factor === 1 || !VISUAL_STRETCH_TYPES.has(element.type)) {
		return element;
	}
	return {
		...element,
		startTime: scaleMediaTime({ time: element.startTime, factor }),
		duration: scaleMediaTime({ time: element.duration, factor }),
	};
}
```

If `MediaTime` is not importable as a type via `import("@/wasm").MediaTime`, import it directly at the top instead: `import type { MediaTime } from "@/wasm";` and use `time: MediaTime`. Confirm the exported type name during implementation (it is defined in `wasm/media-time.ts`).

3d. Compute `factor` and resolve the caption inside `buildProjectFromTemplate`. After the existing `const slot = template.slots[0];` line, add:

```ts
	const factor =
		slot && slot.sourceDuration > 0 ? media.duration / slot.sourceDuration : 1;
	const captionText =
		media.caption && media.caption.trim().length > 0
			? media.caption
			: media.title;
```

3e. In `transformTrack`, apply stretch to non-slot elements and pass `captionText` to `substituteTitle`. Change the `.map` body from:

```ts
			const filled = fillSlotElement({
				element,
				slot,
				mediaAssetId,
				media,
				canvasWidth,
				canvasHeight,
			});
			const substituted = substituteTitle({
				element: filled,
				title: media.title,
			});
			return { ...substituted, id: generateUUID() };
```

to:

```ts
			// Check slot-ness on the ORIGINAL element: fillSlotElement rewrites a
			// slot element's mediaId to the new asset id, after which
			// isSlotElement() would no longer recognize it.
			const wasSlot = isSlotElement(element);
			const filled = fillSlotElement({
				element,
				slot,
				mediaAssetId,
				media,
				canvasWidth,
				canvasHeight,
			});
			const stretched = wasSlot
				? filled
				: stretchElement({ element: filled, factor });
			const substituted = substituteTitle({
				element: stretched,
				title: captionText,
			});
			return { ...substituted, id: generateUUID() };
```

`isSlotElement` is already defined in this file (verified) and takes a `TimelineElement`. Slot elements are excluded from stretch so the video keeps its full-media duration and preserved `startTime`. Capturing `wasSlot` before `fillSlotElement` is essential — see the inline comment.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/web && bun test src/templates/__tests__/apply.test.ts`
Expected: PASS (all tests, including the updated `{title}` test and the three new ones).

- [ ] **Step 5: Typecheck**

Run: `cd apps/web && bunx tsc --noEmit 2>&1 | grep -E "templates/apply" || echo "no apply type errors"`
Expected: `no apply type errors`.

- [ ] **Step 6: Commit**

```bash
cd /Users/nal/Documents/opencutremix/opencut-classic
git add apps/web/src/templates/apply.ts apps/web/src/templates/__tests__/apply.test.ts
git commit -m "feat: stretch template overlays to media length + optional caption"
```

`apply.ts` is NOT in the WIP set — clean commit.

---

## Task 5: Caption input in the apply dialog

**Files:**
- Modify: `apps/web/src/templates/create-project.ts`
- Modify: `apps/web/src/components/editor/panels/assets/views/template-apply-dialog.tsx`

**Interfaces:**
- Consumes: `ApplyMediaInfo.caption` (Task 4).
- Produces: `createProjectFromTemplateAsset({ template, asset, caption? })` and `createProjectFromTemplateFile({ template, file, title, caption? })` thread a caption into `buildProjectFromTemplate`. The dialog collects it from a textarea.

- [ ] **Step 1: Thread `caption` through `create-project.ts`**

In `apps/web/src/templates/create-project.ts`:

1a. Add `caption` to `persistProjectFromTemplate`:

```ts
async function persistProjectFromTemplate({
	template,
	asset,
	title,
	caption,
}: {
	template: TTemplate;
	asset: MediaAsset;
	title: string;
	caption?: string;
}): Promise<string> {
	const project = buildProjectFromTemplate({
		template,
		projectName: title || template.name,
		mediaAssetId: asset.id,
		media: {
			width: asset.width ?? 0,
			height: asset.height ?? 0,
			duration: asset.duration ?? 0,
			title,
			caption,
		},
	});
```

(rest of the function unchanged.)

1b. Add `caption` to both public functions:

```ts
export async function createProjectFromTemplateAsset({
	template,
	asset,
	caption,
}: {
	template: TTemplate;
	asset: MediaAsset;
	caption?: string;
}): Promise<string> {
	return persistProjectFromTemplate({
		template,
		asset,
		title: stripExtension({ name: asset.name }),
		caption,
	});
}

export async function createProjectFromTemplateFile({
	template,
	file,
	title,
	caption,
}: {
	template: TTemplate;
	file: File;
	title: string;
	caption?: string;
}): Promise<string> {
	const [processed] = await processMediaAssets({ files: [file] });
	if (!processed) {
		throw new Error("Could not process the downloaded video");
	}
	const asset: MediaAsset = { ...processed, id: generateUUID() };
	return persistProjectFromTemplate({ template, asset, title, caption });
}
```

- [ ] **Step 2: Add the caption textarea + pass it through in the dialog**

In `apps/web/src/components/editor/panels/assets/views/template-apply-dialog.tsx`:

2a. Add a caption state next to `url`:

```tsx
	const [url, setUrl] = useState("");
	const [caption, setCaption] = useState("");
```

2b. Reset it in `close`:

```tsx
	const close = () => {
		if (busy) return;
		setPhase({ kind: "idle" });
		setUrl("");
		setCaption("");
		onOpenChange(false);
	};
```

2c. Pass `caption` in both apply calls:

In `applyWithAsset`, change the call to:

```tsx
			const projectId = await createProjectFromTemplateAsset({
				template,
				asset,
				caption,
			});
```

In `applyWithUrl`'s success branch, change the call to:

```tsx
					const projectId = await createProjectFromTemplateFile({
						template,
						file,
						title,
						caption,
					});
```

2d. Add the caption field at the top of the idle-phase form (inside the `else` branch's outer `<div className="flex flex-col gap-4">`, as the first child, before the "Download from URL" block):

```tsx
						<div className="flex flex-col gap-2">
							<span className="text-xs font-medium text-muted-foreground">
								Caption
							</span>
							<textarea
								placeholder="Caption to overlay on the video (optional)"
								value={caption}
								onChange={(event) => setCaption(event.target.value)}
								rows={2}
								className="resize-none rounded-md border bg-transparent px-2 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
							/>
						</div>
```

Use a plain `<textarea>` (multi-line captions) styled to match the existing `Input`. If the project exports a `Textarea` UI primitive, prefer it — check `@/components/ui/textarea`; otherwise the plain element above is fine.

- [ ] **Step 3: Typecheck**

Run: `cd apps/web && bunx tsc --noEmit 2>&1 | grep -E "create-project|template-apply-dialog" || echo "no dialog type errors"`
Expected: `no dialog type errors`.

- [ ] **Step 4: Verify in the running app (browser)**

Start the dev server (needs `apps/web/.env.local`, copied from `.env.example`) and the yt-dlp download server. Use the preview tools:
- `preview_start` with the dev-server launch config.
- Open a project, go to the templates panel, click a built-in template to open the apply dialog.
- Confirm the **Caption** textarea renders above the URL field. Type a caption, pick an existing project video (fastest path, no URL needed), and apply.
- After the new project opens, confirm the title text shows the typed caption, wrapped to the frame, shrunk if long. Take a screenshot to share as proof.

If a download server is not running, the URL path shows the existing "Is the download server running?" error — the asset path still exercises caption + stretch + auto-resize end-to-end, which is sufficient proof for this task.

- [ ] **Step 5: Commit**

```bash
cd /Users/nal/Documents/opencutremix/opencut-classic
git add apps/web/src/templates/create-project.ts apps/web/src/components/editor/panels/assets/views/template-apply-dialog.tsx
git commit -m "feat: caption input in template apply dialog"
```

Neither file is in the WIP set — clean commit.

---

## Task 6: Built-in templates opt into wrap + auto-resize

**Files:**
- Modify: `apps/web/src/templates/builtin/definitions.ts`
- Test: `apps/web/src/templates/__tests__/builtin.test.ts` (add an assertion)

**Interfaces:**
- Consumes: the `frameWidth` + `autoResize.*` params (Tasks 2–3).
- Produces: `titleTextElement` sets `frameWidth`, `autoResize.enabled/maxHeight/minFontSize` so shipped templates wrap + shrink long captions.

- [ ] **Step 1: Write the failing test**

In `apps/web/src/templates/__tests__/builtin.test.ts`, add (inside the existing describe, or create one referencing `PODCAST_TEMPLATE`):

```ts
	test("title text opts into wrap + auto-resize", () => {
		const scene = PODCAST_TEMPLATE.scenes[0];
		const textTrack = scene.tracks.overlay.find((t) => t.type === "text");
		const title = textTrack?.elements[0];
		expect(title?.type).toBe("text");
		const params = title?.type === "text" ? title.params : {};
		expect(Number(params.frameWidth)).toBeGreaterThan(0);
		expect(params["autoResize.enabled"]).toBe(true);
		expect(Number(params["autoResize.maxHeight"])).toBeGreaterThan(0);
		expect(Number(params["autoResize.minFontSize"])).toBeGreaterThan(0);
	});
```

Confirm `PODCAST_TEMPLATE` is imported in the test file; if not, add `import { PODCAST_TEMPLATE } from "../builtin/definitions";` (adjust the relative path to match the existing imports in `builtin.test.ts`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/web && bun test src/templates/__tests__/builtin.test.ts`
Expected: FAIL — `frameWidth` undefined / `autoResize.enabled` not `true`.

- [ ] **Step 3: Add the params to `titleTextElement`**

In `apps/web/src/templates/builtin/definitions.ts`, update the `titleTextElement` factory to accept and set the new params. Change the signature and `params` object:

```ts
function titleTextElement({
	id,
	fontSize,
	centerY,
	maxHeight,
}: {
	id: string;
	fontSize: number;
	centerY: number;
	maxHeight: number;
}): TextElement {
	return {
		id,
		type: "text",
		name: "Title",
		...BASE_TIMING,
		params: {
			content: "{title}",
			fontFamily: "Arial",
			fontSize,
			color: "#ffffff",
			textAlign: "center",
			fontWeight: "bold",
			fontStyle: "normal",
			textDecoration: "none",
			letterSpacing: 0,
			lineHeight: 1.2,
			// ~90% of the 1080px canvas in reference units:
			// 0.9 × 1080 × 90 / 1920 ≈ 46.
			frameWidth: 46,
			"autoResize.enabled": true,
			"autoResize.maxHeight": maxHeight,
			"autoResize.minFontSize": Math.round(fontSize * 0.4 * 10) / 10,
			"background.enabled": false,
			"background.color": "#000000",
			"background.cornerRadius": 0,
			"background.paddingX": 30,
			"background.paddingY": 42,
			"background.offsetX": 0,
			"background.offsetY": 0,
			"transform.positionX": 0,
			"transform.positionY": centerY - BUILTIN_CANVAS.height / 2,
			"transform.scaleX": 1,
			"transform.scaleY": 1,
			"transform.rotate": 0,
			opacity: 1,
			blendMode: "normal",
		},
	};
}
```

Then pass a `maxHeight` at each call site:

- Podcast (`PODCAST_TEMPLATE`): the lower-third bar is 520px tall (`box: { y: 1400, height: 520 }`). Allow ~3–4 lines: `maxHeight` in reference units = `400 × 90 / 1920 ≈ 18.75` → use `19`. Update the call:

```ts
				textElement: titleTextElement({
					id: "builtin-podcast-title",
					fontSize: 4,
					centerY: 1520,
					maxHeight: 19,
				}),
```

- Minimal (`MINIMAL_TEMPLATE`): top strip, smaller. Allow ~2 lines: `maxHeight` = `220 × 90 / 1920 ≈ 10.3` → use `10`. Update the call:

```ts
				textElement: titleTextElement({
					id: "builtin-minimal-title",
					fontSize: 3,
					centerY: 200,
					maxHeight: 10,
				}),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/web && bun test src/templates/__tests__/builtin.test.ts`
Expected: PASS.

- [ ] **Step 5: Full template + text suite (no regressions)**

Run: `cd apps/web && bun test src/templates/ src/text/`
Expected: PASS across serialize/apply/builtin/fit/wrap/auto-resize.

- [ ] **Step 6: Commit**

```bash
cd /Users/nal/Documents/opencutremix/opencut-classic
git add apps/web/src/templates/builtin/definitions.ts apps/web/src/templates/__tests__/builtin.test.ts
git commit -m "feat: built-in templates wrap + auto-resize the caption"
```

`definitions.ts` is NOT in the WIP set — clean commit.

---

## Final verification

- [ ] **Run the whole affected test surface**

Run: `cd apps/web && bun test src/templates/ src/text/`
Expected: all PASS.

- [ ] **End-to-end in the app**

With the dev server running (Task 5 setup), apply a built-in template with a **long, emoji-containing caption** to a project video:
- Confirm the caption wraps to multiple lines within the frame.
- Confirm a very long caption shrinks its font (does not overflow the bar).
- Confirm the caption text and any watermark/overlay elements span the full media duration on the timeline (open the timeline, check the overlay clip lengths match the video).
- Screenshot the preview + timeline as proof to share with the user.

- [ ] **Serialize round-trip check**

Confirm `templates/__tests__/serialize.test.ts` still passes (params are generic key/value, so `autoResize.*` and `frameWidth` survive serialization automatically). If it does not assert on the new params, no change is required — the generic round-trip covers them.

---

## Self-Review notes (from writing-plans)

- **Spec coverage:** (1) media-length stretch → Task 4; (2) caption prompt → Tasks 4+5; (3) auto-wrap → reused existing `frameWidth` (no task needed, verified present); auto-resize/shrink → Tasks 1+2; built-in demonstration → Task 6; native emoji → covered implicitly (canvas `measureText`), asserted via the emoji-caption e2e check and the `👋` caption test in Task 4.
- **Type consistency:** `fitFontSize` param object identical between Task 1 (definition) and Task 2 (call). `autoResize` param keys identical across primitives (`autoResize` object), measure-element (`autoResize.enabled/maxHeight/minFontSize` param keys), registry, panel, builtin, and tests.
- **Commit hygiene:** WIP-overlapping files (`text/primitives.ts`, `text/measure-element.ts`, `properties/registry.tsx`) are flagged in Tasks 2 and 3 with explicit-path staging and a user confirmation prompt; all other commits touch only new or non-WIP files.
- **Open verification item:** the ES-module import cycle between `auto-resize.ts` and `primitives.ts` (Task 2, Step 3b/5) — safe by construction, but Step 5 explicitly checks for a runtime cycle error and gives a fallback (move shared helpers to `layout.ts`).
