/**
 * bun:test preload. The real `opencut-wasm` package can't load under bun test
 * (its ESM glue calls `__wbindgen_start` which bun's wasm loader doesn't
 * provide), so pure-logic tests mock the handful of functions the app's
 * `@/wasm` wrapper re-exports. Mirrors rust/crates/time/src/media_time.rs.
 */
import { mock } from "bun:test";

const TICKS = 120_000;

interface FrameRate {
	numerator: number;
	denominator: number;
}

function ticksPerFrame({ rate }: { rate: FrameRate }): number {
	return (TICKS * rate.denominator) / rate.numerator;
}

mock.module("opencut-wasm", () => ({
	TICKS_PER_SECOND: () => TICKS,
	mediaTimeFromSeconds: ({ seconds }: { seconds: number }) =>
		Math.round(seconds * TICKS),
	mediaTimeToSeconds: ({ time }: { time: number }) => time / TICKS,
	roundToFrame: ({ time, rate }: { time: number; rate: FrameRate }) => {
		const frame = ticksPerFrame({ rate });
		return Math.round(Math.round(time / frame) * frame);
	},
	lastFrameTime: ({
		duration,
		rate,
	}: {
		duration: number;
		rate: FrameRate;
	}) => {
		const frame = ticksPerFrame({ rate });
		return Math.max(0, Math.round(Math.floor(duration / frame) * frame - frame));
	},
	snappedSeekTime: ({ time, rate }: { time: number; rate: FrameRate }) => {
		const frame = ticksPerFrame({ rate });
		return Math.round(Math.floor(time / frame) * frame);
	},
	parseTimecode: () => {
		throw new Error("parseTimecode is not mocked in bun tests");
	},
}));
