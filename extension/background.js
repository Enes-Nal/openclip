/**
 * OpenClip for X — background service worker.
 *
 * Bridges the x.com "Clip" popup with the OpenClip web app. The heavy lifting
 * (download, caption rewrite, template render/export, save) all happens in a
 * hidden OpenClip tab at `/x-bridge`; this worker just keeps that tab alive and
 * routes messages between it and each popup.
 *
 *   popup port  <──►  background  <──►  bridge port (relay content script)
 *
 * Every request carries a `reqId`; replies are routed back to the popup that
 * issued that reqId.
 */

const BRIDGE_URL = "http://localhost:3000/x-bridge";
const BRIDGE_READY_TIMEOUT_MS = 20000;

/** Reply types that end a request/response exchange (route can be dropped). */
const TERMINAL_TYPES = new Set([
	"TEMPLATES",
	"PREPARE_DONE",
	"PREPARE_ERROR",
	"COMMIT_DONE",
	"COMMIT_ERROR",
	"ERROR",
]);

let bridgeTabId = null;
let bridgePort = null;
let bridgeReady = false;
/** Resolvers waiting for the bridge to become ready. */
let readyWaiters = [];
/** reqId -> popup port, so pushes from the bridge reach the right popup. */
const routes = new Map();

// ---------------------------------------------------------------------------
// Bridge tab lifecycle
// ---------------------------------------------------------------------------

function resetBridge() {
	bridgeTabId = null;
	bridgePort = null;
	bridgeReady = false;
}

async function findExistingBridgeTab() {
	const tabs = await chrome.tabs.query({
		url: ["http://localhost:3000/x-bridge*", "http://127.0.0.1:3000/x-bridge*"],
	});
	return tabs[0] ?? null;
}

/**
 * Resolve once the bridge tab exists and its page has reported READY. Creates
 * the tab if needed. Rejects if OpenClip can't be reached within the timeout.
 */
function ensureBridgeReady() {
	if (bridgeReady && bridgePort) return Promise.resolve();

	return new Promise((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			readyWaiters = readyWaiters.filter((w) => w.resolve !== resolve);
			reject(
				new Error(
					"OpenClip didn't respond. Make sure the OpenClip app (or `bun run dev`) is running at localhost:3000.",
				),
			);
		}, BRIDGE_READY_TIMEOUT_MS);

		readyWaiters.push({
			resolve: () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve();
			},
		});

		void openBridgeTab();
	});
}

async function openBridgeTab() {
	if (bridgeReady && bridgePort) {
		flushReadyWaiters();
		return;
	}
	// Reuse an already-open bridge tab if the user (or a prior run) left one.
	if (bridgeTabId === null) {
		try {
			const existing = await findExistingBridgeTab();
			if (existing) {
				bridgeTabId = existing.id;
				// It may already be loaded but we lost the port on worker restart;
				// reload to force the relay to reconnect and re-announce READY.
				await chrome.tabs.reload(existing.id);
				return;
			}
		} catch {
			// fall through to create
		}
		try {
			const tab = await chrome.tabs.create({
				url: BRIDGE_URL,
				active: false,
				pinned: true,
			});
			bridgeTabId = tab.id;
		} catch (error) {
			failReadyWaiters(error);
		}
	}
}

function flushReadyWaiters() {
	const waiters = readyWaiters;
	readyWaiters = [];
	for (const waiter of waiters) waiter.resolve();
}

function failReadyWaiters(error) {
	// Let the ready-timeout surface a clean, user-facing message; just log here.
	console.warn("[openclip] bridge tab error:", error);
}

// Clean up if the bridge tab is closed.
chrome.tabs.onRemoved.addListener((tabId) => {
	if (tabId === bridgeTabId) resetBridge();
});

// ---------------------------------------------------------------------------
// Port routing
// ---------------------------------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
	if (port.name === "openclip-bridge") {
		onBridgeConnect(port);
	} else if (port.name === "openclip-popup") {
		onPopupConnect(port);
	}
});

function onBridgeConnect(port) {
	bridgePort = port;
	bridgeReady = false;

	port.onMessage.addListener((message) => {
		if (!message || typeof message.type !== "string") return;

		if (message.type === "READY") {
			bridgeReady = true;
			flushReadyWaiters();
			return;
		}

		// Route replies back to the popup that made the request.
		const reqId = message.reqId;
		const target = reqId != null ? routes.get(reqId) : null;
		if (target) {
			try {
				target.postMessage(message);
			} catch {
				routes.delete(reqId);
			}
			if (TERMINAL_TYPES.has(message.type)) routes.delete(reqId);
		}
	});

	port.onDisconnect.addListener(() => {
		if (bridgePort === port) {
			bridgePort = null;
			bridgeReady = false;
		}
	});
}

function onPopupConnect(port) {
	port.onMessage.addListener(async (message) => {
		if (!message || typeof message.type !== "string") return;
		const reqId = message.reqId;
		if (reqId != null) routes.set(reqId, port);

		try {
			await ensureBridgeReady();
		} catch (error) {
			port.postMessage({
				type: errorTypeFor(message.type),
				reqId,
				message: error.message,
			});
			if (reqId != null) routes.delete(reqId);
			return;
		}

		try {
			bridgePort.postMessage(message);
		} catch (error) {
			port.postMessage({
				type: errorTypeFor(message.type),
				reqId,
				message: "Lost contact with OpenClip. Try again.",
			});
			if (reqId != null) routes.delete(reqId);
		}
	});

	port.onDisconnect.addListener(() => {
		// Drop any routes still pointing at this popup.
		for (const [reqId, target] of routes) {
			if (target === port) routes.delete(reqId);
		}
	});
}

/** Pick the error reply type that matches the request, so popups can react. */
function errorTypeFor(requestType) {
	if (requestType === "PREPARE") return "PREPARE_ERROR";
	if (requestType === "COMMIT") return "COMMIT_ERROR";
	return "ERROR";
}

// ---------------------------------------------------------------------------
// Upload queue (functionality #2)
//
// The upload panel (content/upload.js) runs on TikTok / YouTube Studio /
// Instagram. It can't fetch the local OpenClip save-server directly — a content
// script's fetch is bound to the page's https origin, so it hits CORS and mixed-
// content walls. This worker can, though: its localhost host_permissions let it
// fetch localhost freely. So the panel asks us for the clip list + bytes over a
// one-shot message, and we proxy the save-server.
// ---------------------------------------------------------------------------

const SAVE_SERVER = "http://localhost:8765";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	if (!message || typeof message.type !== "string") return;

	if (message.type === "LIST_CLIPS") {
		listClips()
			.then(sendResponse)
			.catch((error) => sendResponse({ ok: false, error: describe(error) }));
		return true; // keep the message channel open for the async reply
	}

	if (message.type === "FETCH_CLIP") {
		fetchClip(message.name)
			.then(sendResponse)
			.catch((error) => sendResponse({ ok: false, error: describe(error) }));
		return true;
	}
});

async function listClips() {
	let res;
	try {
		res = await fetch(`${SAVE_SERVER}/clips`);
	} catch {
		return { ok: false, error: UNREACHABLE };
	}
	if (!res.ok) return { ok: false, error: `OpenClip responded ${res.status}.` };
	const data = await res.json();
	return { ok: true, clips: Array.isArray(data.clips) ? data.clips : [] };
}

async function fetchClip(name) {
	if (typeof name !== "string" || !name) {
		return { ok: false, error: "No clip name given." };
	}
	let res;
	try {
		res = await fetch(`${SAVE_SERVER}/clips/${encodeURIComponent(name)}`);
	} catch {
		return { ok: false, error: UNREACHABLE };
	}
	if (!res.ok) return { ok: false, error: `OpenClip responded ${res.status}.` };
	const buffer = await res.arrayBuffer();
	return { ok: true, name, mime: "video/mp4", base64: toBase64(buffer) };
}

const UNREACHABLE =
	"Couldn’t reach OpenClip. Make sure the app (or the download server on localhost:8765) is running.";

function describe(error) {
	return String((error && error.message) || error);
}

/** Base64-encode an ArrayBuffer in chunks (the whole clip rides one message). */
function toBase64(buffer) {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	const CHUNK = 0x8000;
	for (let i = 0; i < bytes.length; i += CHUNK) {
		binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
	}
	return btoa(binary);
}
