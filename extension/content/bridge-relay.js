/**
 * Bridge relay — runs in the isolated content-script world of the OpenClip
 * `/x-bridge` tab. It shuttles messages between the background worker (over a
 * long-lived port) and the page (over window.postMessage):
 *
 *   background ──port──► relay ──postMessage──► /x-bridge page
 *   /x-bridge page ──postMessage──► relay ──port──► background
 */

const EXT_SOURCE = "openclip-x-ext";
const BRIDGE_SOURCE = "openclip-x-bridge";

const port = chrome.runtime.connect({ name: "openclip-bridge" });

// background -> page
port.onMessage.addListener((message) => {
	window.postMessage({ source: EXT_SOURCE, ...message }, window.origin);
});

// page -> background
window.addEventListener("message", (event) => {
	if (event.source !== window) return;
	const data = event.data;
	if (
		typeof data !== "object" ||
		data === null ||
		data.source !== BRIDGE_SOURCE ||
		typeof data.type !== "string"
	) {
		return;
	}
	// Strip the source tag before forwarding.
	const { source, ...rest } = data;
	try {
		port.postMessage(rest);
	} catch {
		// Port closed (worker asleep); it will reconnect on the next request.
	}
});
