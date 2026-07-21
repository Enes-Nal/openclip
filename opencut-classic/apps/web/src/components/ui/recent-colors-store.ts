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
		if (!isValidColorArray(parsed)) return [];
		// Drop any malformed entries so a tampered/legacy store can't render
		// invalid swatches or produce duplicate React keys.
		return parsed
			.map((color) => normalizeHex(color))
			.filter((color): color is string => color !== null)
			.slice(0, MAX_RECENT_COLORS);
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
	const current = getSnapshot();
	const next = computeNextRecent({ current, hex });
	if (next === current) return;
	writeToStorage({ colors: next });
	notify();
}
