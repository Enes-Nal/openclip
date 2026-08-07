/**
 * OpenClip for X — upload-queue content script (functionality #2).
 *
 * Runs on TikTok Studio / YouTube Studio / Instagram. Adds a floating OpenClip
 * launcher; clicking it opens a panel listing every clip you've auto-exported
 * (from ~/.opencut/clips). Pick clips and hit "Send to uploader" — the file is
 * injected straight into the page's file picker (no OS dialog). If the page's
 * uploader can't be found, it falls back to downloading the clip so you can drag
 * it in. Used clips get a "✓ Uploaded" badge (kept, not deleted; reversible).
 *
 * The panel can't read localhost itself (a content script's fetch is bound to
 * the page's https origin -> CORS/mixed-content). So it asks the background
 * worker, whose host_permissions let it fetch the local OpenClip save-server.
 */

(() => {
	if (window.__openclipUploadQueueLoaded) return;
	window.__openclipUploadQueueLoaded = true;

	const PRIMARY = "hsl(200, 90%, 52%)";
	const STORE_KEY = "uploadedClips"; // chrome.storage.local: { [name]: uploadedAtMs }

	const state = {
		clips: [],
		uploaded: {},
		selected: new Set(),
		loading: false,
		busy: false,
		error: null,
	};

	let els = null; // cached panel element refs
	let host = null; // shadow host
	let root = null; // shadow root

	// ---------------------------------------------------------------- messaging

	function send(message) {
		return new Promise((resolve) => {
			try {
				chrome.runtime.sendMessage(message, (res) => {
					if (chrome.runtime.lastError) {
						resolve({ ok: false, error: chrome.runtime.lastError.message });
						return;
					}
					resolve(res || { ok: false, error: "No response from OpenClip." });
				});
			} catch (error) {
				resolve({ ok: false, error: String((error && error.message) || error) });
			}
		});
	}

	function getUploaded() {
		return new Promise((resolve) => {
			try {
				chrome.storage.local.get(STORE_KEY, (obj) => resolve(obj[STORE_KEY] || {}));
			} catch {
				resolve({});
			}
		});
	}

	function saveUploaded(map) {
		return new Promise((resolve) => {
			try {
				chrome.storage.local.set({ [STORE_KEY]: map }, () => resolve());
			} catch {
				resolve();
			}
		});
	}

	// --------------------------------------------------------------- launcher

	function mount() {
		host = document.createElement("div");
		host.id = "openclip-upload-host";
		host.style.position = "fixed";
		host.style.inset = "0";
		host.style.zIndex = "2147483647";
		host.style.pointerEvents = "none";
		document.documentElement.appendChild(host);

		root = host.attachShadow({ mode: "open" });
		root.innerHTML = `<style>${styles()}</style>
			<button class="launcher" title="OpenClip — upload your clips" aria-label="Open OpenClip upload queue">
				${SCISSORS}
				<span class="launcher-label">Clips</span>
				<span class="launcher-count" hidden>0</span>
			</button>
			<div class="overlay" hidden>
				<div class="panel" role="dialog" aria-label="OpenClip upload queue">
					<div class="head">
						<div class="title"><span class="dot"></span> Upload queue</div>
						<button class="close" aria-label="Close">✕</button>
					</div>
					<div class="sub">Your auto-exported clips. Pick some, then send them straight into this page's uploader.</div>

					<div class="toolbar">
						<label class="selall"><input type="checkbox" class="selall-box" /> Select all</label>
						<button class="refresh" title="Refresh">Refresh</button>
					</div>

					<div class="status"></div>
					<div class="grid"></div>

					<div class="foot">
						<button class="download" disabled>Download</button>
						<button class="sendbtn" disabled>Send to uploader</button>
					</div>
				</div>
			</div>`;

		els = {
			launcher: root.querySelector(".launcher"),
			launcherCount: root.querySelector(".launcher-count"),
			overlay: root.querySelector(".overlay"),
			panel: root.querySelector(".panel"),
			close: root.querySelector(".close"),
			selAll: root.querySelector(".selall-box"),
			refresh: root.querySelector(".refresh"),
			status: root.querySelector(".status"),
			grid: root.querySelector(".grid"),
			download: root.querySelector(".download"),
			send: root.querySelector(".sendbtn"),
		};

		els.launcher.addEventListener("click", openPanel);
		els.close.addEventListener("click", closePanel);
		els.overlay.addEventListener("click", (event) => {
			if (event.target === els.overlay) closePanel();
		});
		els.refresh.addEventListener("click", () => void loadClips());
		els.selAll.addEventListener("change", () => {
			if (els.selAll.checked) {
				for (const clip of state.clips) state.selected.add(clip.name);
			} else {
				state.selected.clear();
			}
			renderGrid();
			refreshFooter();
		});
		els.send.addEventListener("click", () => void sendSelected("auto"));
		els.download.addEventListener("click", () => void sendSelected("download"));

		// Prime the launcher count in the background (best-effort).
		void loadClips({ silent: true });
	}

	function openPanel() {
		els.overlay.hidden = false;
		void loadClips();
		document.addEventListener("keydown", onEsc, true);
	}

	function closePanel() {
		els.overlay.hidden = true;
		document.removeEventListener("keydown", onEsc, true);
	}

	function onEsc(event) {
		if (event.key === "Escape") closePanel();
	}

	// ------------------------------------------------------------------ data

	async function loadClips(opts = {}) {
		state.loading = true;
		state.error = null;
		if (!opts.silent) {
			setStatus("Loading your clips…");
			renderGrid();
		}
		const [list, uploaded] = await Promise.all([send({ type: "LIST_CLIPS" }), getUploaded()]);
		state.loading = false;
		state.uploaded = uploaded || {};
		if (!list.ok) {
			state.clips = [];
			state.error = list.error || "Couldn't load clips.";
		} else {
			state.clips = list.clips || [];
			// Drop selections for clips that vanished.
			for (const name of [...state.selected]) {
				if (!state.clips.some((clip) => clip.name === name)) state.selected.delete(name);
			}
		}
		updateLauncherCount();
		if (!opts.silent) {
			renderStatus();
			renderGrid();
			refreshFooter();
		}
	}

	function updateLauncherCount() {
		const n = state.clips.length;
		els.launcherCount.textContent = String(n);
		els.launcherCount.hidden = n === 0;
	}

	// ---------------------------------------------------------------- send

	async function sendSelected(mode) {
		if (state.busy) return;
		const names = [...state.selected];
		if (!names.length) return;

		state.busy = true;
		refreshFooter();
		setStatus(`Preparing ${names.length} clip${plural(names.length)}…`);

		const files = [];
		for (const name of names) {
			const res = await send({ type: "FETCH_CLIP", name });
			if (!res.ok || !res.base64) {
				state.busy = false;
				refreshFooter();
				setStatus(res.error || `Couldn't read "${name}".`, "error");
				return;
			}
			files.push(base64ToFile(res.base64, name, res.mime));
		}

		let injected = false;
		if (mode === "auto") {
			const input = findUploadInput();
			if (input) injected = injectFiles(input, files);
		}
		if (!injected) {
			for (const file of files) downloadFile(file);
		}

		await markUploaded(names);
		state.busy = false;

		if (injected) {
			setStatus(`Sent ${files.length} clip${plural(files.length)} to the uploader ✓`, "ok");
		} else if (mode === "auto") {
			setStatus(
				`No uploader field found on this page — downloaded ${files.length} instead. ` +
					`Drag ${files.length > 1 ? "them" : "it"} in, or open the upload dialog and hit Send again.`,
				"warn",
			);
		} else {
			setStatus(`Downloaded ${files.length} clip${plural(files.length)} ✓`, "ok");
		}

		renderGrid();
		refreshFooter();
	}

	async function markUploaded(names) {
		const now = Date.now();
		for (const name of names) state.uploaded[name] = now;
		await saveUploaded(state.uploaded);
	}

	async function toggleUploaded(name) {
		if (state.uploaded[name]) delete state.uploaded[name];
		else state.uploaded[name] = Date.now();
		await saveUploaded(state.uploaded);
		renderGrid();
	}

	// ------------------------------------------------------- page integration

	/** Find the best <input type=file> to hand the clip to (prefers video). */
	function findUploadInput() {
		const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
		if (!inputs.length) return null;
		const scored = inputs.map((el) => {
			const accept = (el.getAttribute("accept") || "").toLowerCase();
			let score = 0;
			if (/video|mp4|mov|quicktime/.test(accept)) score += 3;
			if (accept === "" || accept.includes("*")) score += 1;
			if (el.multiple) score += 1;
			return { el, score };
		});
		scored.sort((a, b) => b.score - a.score);
		return scored[0].el;
	}

	/** Set files on an input via DataTransfer and fire the events frameworks watch. */
	function injectFiles(input, files) {
		try {
			const dt = new DataTransfer();
			for (const file of files) dt.items.add(file);
			input.files = dt.files;
			input.dispatchEvent(new Event("input", { bubbles: true }));
			input.dispatchEvent(new Event("change", { bubbles: true }));
			return input.files.length > 0;
		} catch {
			return false;
		}
	}

	function downloadFile(file) {
		const url = URL.createObjectURL(file);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = file.name;
		anchor.style.display = "none";
		document.body.appendChild(anchor);
		anchor.click();
		anchor.remove();
		setTimeout(() => URL.revokeObjectURL(url), 15000);
	}

	function base64ToFile(base64, name, mime) {
		const binary = atob(base64);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return new File([bytes], name, { type: mime || "video/mp4" });
	}

	// ---------------------------------------------------------------- render

	function setStatus(text, tone) {
		if (!els) return;
		els.status.textContent = text || "";
		els.status.dataset.tone = tone || "";
		els.status.style.display = text ? "block" : "none";
	}

	function renderStatus() {
		// The grid owns the empty/error/loading messaging (with a Retry button);
		// the status line is reserved for send progress + results, so clear it on
		// every (re)load.
		setStatus("", "");
	}

	function renderGrid() {
		if (!els) return;
		const grid = els.grid;
		grid.innerHTML = "";

		if (state.loading) {
			grid.innerHTML =
				'<div class="cell skel"></div><div class="cell skel"></div><div class="cell skel"></div>';
			return;
		}
		if (state.error) {
			const box = document.createElement("div");
			box.className = "empty";
			box.innerHTML = `<div>${escapeHtml(state.error)}</div>`;
			const retry = document.createElement("button");
			retry.className = "retry";
			retry.textContent = "Retry";
			retry.addEventListener("click", () => void loadClips());
			box.appendChild(retry);
			grid.appendChild(box);
			return;
		}
		if (!state.clips.length) {
			grid.innerHTML =
				'<div class="empty">No clips yet. Clip a tweet on x.com first — finished clips show up here.</div>';
			return;
		}

		for (const clip of state.clips) {
			const isSel = state.selected.has(clip.name);
			const isUp = !!state.uploaded[clip.name];

			const cell = document.createElement("button");
			cell.className = `cell${isSel ? " sel" : ""}${isUp ? " uploaded" : ""}`;
			cell.type = "button";

			cell.innerHTML = `
				<div class="thumb">
					${FILM}
					<span class="check">${CHECK}</span>
					<span class="badge" role="button" tabindex="0" title="Toggle uploaded">✓ Uploaded</span>
				</div>
				<span class="name" title="${escapeHtml(clip.name)}">${escapeHtml(clip.name)}</span>
				<span class="meta">${formatBytes(clip.bytes)} · ${formatWhen(clip.modifiedMs)}</span>`;

			cell.addEventListener("click", () => {
				if (isSel) state.selected.delete(clip.name);
				else state.selected.add(clip.name);
				renderGrid();
				refreshFooter();
			});

			const badge = cell.querySelector(".badge");
			const onBadge = (event) => {
				event.preventDefault();
				event.stopPropagation();
				void toggleUploaded(clip.name);
			};
			badge.addEventListener("click", onBadge);
			badge.addEventListener("keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") onBadge(event);
			});

			grid.appendChild(cell);
		}
	}

	function refreshFooter() {
		if (!els) return;
		const n = state.selected.size;
		const label = n ? ` (${n})` : "";
		els.send.textContent = `${state.busy ? "Working…" : "Send to uploader"}${state.busy ? "" : label}`;
		els.download.textContent = `Download${state.busy ? "" : label}`;
		els.send.disabled = state.busy || n === 0;
		els.download.disabled = state.busy || n === 0;
		els.selAll.checked = state.clips.length > 0 && n === state.clips.length;
		els.selAll.indeterminate = n > 0 && n < state.clips.length;
	}

	// --------------------------------------------------------------- helpers

	function plural(n) {
		return n === 1 ? "" : "s";
	}

	function formatBytes(bytes) {
		if (!bytes && bytes !== 0) return "";
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	function formatWhen(ms) {
		if (!ms) return "";
		const diff = Date.now() - ms;
		const min = Math.round(diff / 60000);
		if (min < 1) return "just now";
		if (min < 60) return `${min}m ago`;
		const hr = Math.round(min / 60);
		if (hr < 24) return `${hr}h ago`;
		const day = Math.round(hr / 24);
		if (day < 7) return `${day}d ago`;
		return new Date(ms).toLocaleDateString();
	}

	function escapeHtml(str) {
		return String(str).replace(
			/[&<>"']/g,
			(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
		);
	}

	// ------------------------------------------------------------------ icons

	const SCISSORS = `
		<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
			stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle>
			<line x1="20" y1="4" x2="8.12" y2="15.88"></line>
			<line x1="14.47" y1="14.48" x2="20" y2="20"></line>
			<line x1="8.12" y1="8.12" x2="12" y2="12"></line>
		</svg>`;

	const FILM = `
		<svg class="film" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor"
			stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<polygon points="10 8 16 12 10 16 10 8"></polygon>
		</svg>`;

	const CHECK = `
		<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
			stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
			<polyline points="20 6 9 17 4 12"></polyline>
		</svg>`;

	// ----------------------------------------------------------------- styles

	function styles() {
		return `
		:host { all: initial; }
		* { box-sizing: border-box; }
		.launcher, .overlay { pointer-events: auto; }
		.launcher {
			position: fixed; right: 20px; bottom: 20px;
			display: inline-flex; align-items: center; gap: 8px;
			height: 40px; padding: 0 14px 0 12px;
			background: hsl(0 0% 8%); color: hsl(0 0% 92%);
			border: 1px solid hsl(0 0% 18%); border-radius: 999px;
			box-shadow: 0 8px 26px rgba(0,0,0,.45);
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
			font-size: 13px; font-weight: 600; cursor: pointer;
			transition: transform .12s ease, border-color .12s ease;
		}
		.launcher:hover { transform: translateY(-1px); border-color: hsl(0 0% 30%); }
		.launcher svg { color: ${PRIMARY}; }
		.launcher-count {
			min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px;
			background: ${PRIMARY}; color: #fff; font-size: 11px; font-weight: 700;
			display: inline-flex; align-items: center; justify-content: center;
		}
		.overlay {
			position: fixed; inset: 0; display: flex;
			align-items: center; justify-content: center;
			background: rgba(0,0,0,.55); backdrop-filter: blur(2px);
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
		}
		.panel {
			width: 400px; max-width: calc(100vw - 32px);
			max-height: calc(100vh - 48px); overflow-y: auto;
			background: hsl(0 0% 7%); color: hsl(0 0% 88%);
			border: 1px solid hsl(0 0% 16%); border-radius: 14px;
			box-shadow: 0 24px 70px rgba(0,0,0,.55); padding: 16px;
		}
		.head { display: flex; align-items: center; justify-content: space-between; }
		.title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 15px; }
		.dot { width: 9px; height: 9px; border-radius: 50%; background: ${PRIMARY}; box-shadow: 0 0 10px ${PRIMARY}; }
		.close { background: none; border: none; color: hsl(0 0% 55%); font-size: 15px;
			cursor: pointer; padding: 4px 6px; border-radius: 6px; line-height: 1; }
		.close:hover { color: hsl(0 0% 90%); background: hsl(0 0% 14%); }
		.sub { font-size: 12px; color: hsl(0 0% 52%); margin-top: 6px; line-height: 1.4; }
		.toolbar { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; }
		.selall { display: inline-flex; align-items: center; gap: 7px; font-size: 12px;
			color: hsl(0 0% 65%); cursor: pointer; user-select: none; }
		.selall input { accent-color: ${PRIMARY}; width: 14px; height: 14px; cursor: pointer; }
		.refresh { background: hsl(0 0% 12%); color: hsl(0 0% 78%); border: 1px solid hsl(0 0% 18%);
			border-radius: 8px; font-size: 12px; padding: 5px 10px; cursor: pointer; }
		.refresh:hover { background: hsl(0 0% 16%); }
		.status { display: none; font-size: 12px; margin-top: 12px; line-height: 1.45;
			white-space: pre-wrap; word-break: break-word; color: hsl(0 0% 60%); }
		.status[data-tone="ok"] { color: ${PRIMARY}; }
		.status[data-tone="warn"] { color: hsl(38 92% 62%); }
		.status[data-tone="error"] { color: hsl(0 83% 66%); }
		.grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 12px; }
		.cell { display: flex; flex-direction: column; gap: 5px; padding: 0; background: none;
			border: 1px solid transparent; border-radius: 10px; cursor: pointer; text-align: left; color: inherit; }
		.cell .thumb { position: relative; aspect-ratio: 9 / 16; border-radius: 9px; overflow: hidden;
			background: linear-gradient(160deg, hsl(0 0% 14%), hsl(0 0% 9%));
			border: 1px solid hsl(0 0% 16%); display: flex; align-items: center; justify-content: center; }
		.cell .film { color: hsl(0 0% 34%); }
		.cell:hover .thumb { border-color: hsl(0 0% 30%); }
		.cell.sel .thumb { border-color: ${PRIMARY}; box-shadow: 0 0 0 1px ${PRIMARY}; }
		.cell .check { position: absolute; top: 5px; left: 5px; width: 20px; height: 20px;
			border-radius: 50%; background: ${PRIMARY}; color: #fff; display: none;
			align-items: center; justify-content: center; }
		.cell.sel .check { display: flex; }
		.cell .badge { position: absolute; top: 5px; right: 5px; display: none;
			font-size: 9px; font-weight: 700; letter-spacing: .02em; padding: 2px 5px;
			border-radius: 999px; background: hsl(150 60% 22%); color: hsl(150 70% 82%);
			border: 1px solid hsl(150 40% 32%); cursor: pointer; }
		.cell.uploaded .badge { display: inline-block; }
		.cell.uploaded .thumb { opacity: .55; }
		.cell.uploaded.sel .thumb { opacity: .8; }
		.cell .name { font-size: 11px; color: hsl(0 0% 72%); padding: 0 2px;
			overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
		.cell.sel .name { color: hsl(0 0% 95%); }
		.cell .meta { font-size: 10px; color: hsl(0 0% 45%); padding: 0 2px; }
		.cell.skel { pointer-events: none; }
		.cell.skel .thumb { animation: pulse 1.2s ease-in-out infinite; }
		@keyframes pulse { 0%,100% { opacity: .5 } 50% { opacity: .9 } }
		.empty { grid-column: 1 / -1; font-size: 12px; color: hsl(0 0% 55%);
			padding: 22px 8px; text-align: center; line-height: 1.5;
			display: flex; flex-direction: column; align-items: center; gap: 12px; }
		.retry { background: hsl(0 0% 12%); color: hsl(0 0% 82%); border: 1px solid hsl(0 0% 20%);
			border-radius: 8px; font-size: 12px; padding: 6px 14px; cursor: pointer; }
		.retry:hover { background: hsl(0 0% 16%); }
		.foot { display: flex; gap: 8px; margin-top: 16px; }
		.download, .sendbtn { flex: 1; height: 36px; border-radius: 9px; font-size: 13px;
			font-weight: 600; cursor: pointer; border: 1px solid hsl(0 0% 18%); }
		.download { flex: 0 0 auto; padding: 0 14px; background: hsl(0 0% 12%); color: hsl(0 0% 80%); }
		.download:hover:not(:disabled) { background: hsl(0 0% 16%); }
		.sendbtn { background: ${PRIMARY}; color: #fff; border-color: ${PRIMARY}; }
		.sendbtn:hover:not(:disabled) { filter: brightness(1.08); }
		.download:disabled, .sendbtn:disabled { opacity: .45; cursor: not-allowed; }
		`;
	}

	// ------------------------------------------------------------------ init

	if (document.documentElement) {
		mount();
	} else {
		document.addEventListener("DOMContentLoaded", mount, { once: true });
	}
})();
