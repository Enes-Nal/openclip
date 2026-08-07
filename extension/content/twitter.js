/**
 * OpenClip for X — x.com content script.
 *
 * Adds a "Clip" button to the action bar of every tweet that contains a video.
 * Clicking it opens an OpenClip-styled popup where you pick a template and
 * review the AI caption; the clip is then rendered + saved in the background by
 * the hidden OpenClip bridge tab.
 */

(() => {
	const BTN_CLASS = "openclip-clip-btn";
	const PRIMARY = "hsl(200, 90%, 52%)";

	// ------------------------------------------------------------------ inject

	const CLIP_ICON = `
		<svg viewBox="0 0 24 24" width="18" height="18" fill="none"
			stroke="currentColor" stroke-width="2" stroke-linecap="round"
			stroke-linejoin="round" aria-hidden="true">
			<circle cx="6" cy="6" r="3"></circle>
			<circle cx="6" cy="18" r="3"></circle>
			<line x1="20" y1="4" x2="8.12" y2="15.88"></line>
			<line x1="14.47" y1="14.48" x2="20" y2="20"></line>
			<line x1="8.12" y1="8.12" x2="12" y2="12"></line>
		</svg>`;

	function tweetHasVideo(article) {
		return !!article.querySelector(
			'[data-testid="videoPlayer"], [data-testid="videoComponent"], video',
		);
	}

	function tweetPermalink(article) {
		// The timestamp link is the tweet's canonical permalink.
		const timeAnchor = article.querySelector('a[href*="/status/"] time');
		const anchor = timeAnchor ? timeAnchor.closest("a") : null;
		if (!anchor) return null;
		const href = anchor.getAttribute("href");
		if (!href) return null;
		return new URL(href, location.origin).toString();
	}

	function actionBarFor(article) {
		// The action bar is the role="group" that holds the reply button.
		const groups = article.querySelectorAll('[role="group"]');
		for (const group of groups) {
			if (group.querySelector('[data-testid="reply"]')) return group;
		}
		return null;
	}

	function makeButton(tweetUrl) {
		const wrap = document.createElement("div");
		wrap.className = BTN_CLASS;
		wrap.setAttribute("role", "button");
		wrap.setAttribute("tabindex", "0");
		wrap.setAttribute("aria-label", "Clip to TikTok with OpenClip");
		wrap.title = "Clip to TikTok";
		wrap.innerHTML = `<div class="${BTN_CLASS}__hit">${CLIP_ICON}</div>`;

		const open = (event) => {
			event.preventDefault();
			event.stopPropagation();
			openPopup(tweetUrl);
		};
		wrap.addEventListener("click", open);
		wrap.addEventListener("keydown", (event) => {
			if (event.key === "Enter" || event.key === " ") open(event);
		});
		return wrap;
	}

	function scan() {
		const articles = document.querySelectorAll('article[data-testid="tweet"]');
		for (const article of articles) {
			if (!tweetHasVideo(article)) continue;
			const bar = actionBarFor(article);
			if (!bar || bar.querySelector(`.${BTN_CLASS}`)) continue;
			const url = tweetPermalink(article);
			if (!url) continue;
			bar.appendChild(makeButton(url));
		}
	}

	let scanQueued = false;
	function queueScan() {
		if (scanQueued) return;
		scanQueued = true;
		requestAnimationFrame(() => {
			scanQueued = false;
			scan();
		});
	}

	const observer = new MutationObserver(queueScan);
	observer.observe(document.body, { childList: true, subtree: true });
	queueScan();

	// ------------------------------------------------------------------- popup

	let current = null; // { host, port } of the open popup, if any

	function closePopup() {
		if (!current) return;
		try {
			current.cleanup?.();
		} catch {
			/* ignore */
		}
		try {
			current.port.disconnect();
		} catch {
			/* ignore */
		}
		current.host.remove();
		current = null;
	}

	function uid() {
		return (
			(crypto.randomUUID && crypto.randomUUID()) ||
			Math.random().toString(36).slice(2)
		);
	}

	function openPopup(tweetUrl) {
		closePopup();

		const host = document.createElement("div");
		host.style.position = "fixed";
		host.style.inset = "0";
		host.style.zIndex = "2147483647";
		document.documentElement.appendChild(host);
		const root = host.attachShadow({ mode: "open" });
		root.innerHTML = template();

		const $ = (sel) => root.querySelector(sel);
		const els = {
			overlay: $(".ovl"),
			card: $(".card"),
			close: $(".close"),
			status: $(".status"),
			bar: $(".bar"),
			barFill: $(".bar-fill"),
			grid: $(".grid"),
			capWrap: $(".cap-wrap"),
			capLabel: $(".cap-label"),
			caption: $(".caption"),
			cancel: $(".cancel"),
			export: $(".export"),
			error: $(".error"),
		};

		const port = chrome.runtime.connect({ name: "openclip-popup" });
		current = { host, port };

		const state = {
			listId: uid(),
			prepId: uid(),
			commitId: null,
			templates: null,
			selectedTemplateId: null,
			jobKey: null,
			prepared: false,
			done: false,
		};

		const refreshExportEnabled = () => {
			els.export.disabled =
				!state.prepared || !state.selectedTemplateId || state.done;
		};

		const setStatus = (text, tone) => {
			els.status.textContent = text;
			els.status.style.color =
				tone === "error"
					? "hsl(0, 83%, 62%)"
					: tone === "ok"
						? PRIMARY
						: "hsl(0 0% 55%)";
		};

		const setBar = (percent) => {
			els.bar.style.display = percent == null ? "none" : "block";
			if (percent != null) {
				els.barFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
			}
		};

		const showError = (message) => {
			els.error.textContent = message;
			els.error.style.display = "block";
			setBar(null);
		};

		const renderGrid = (templates) => {
			els.grid.innerHTML = "";
			if (!templates.length) {
				els.grid.innerHTML =
					'<div class="empty">No templates yet. Create one in OpenClip first.</div>';
				return;
			}
			for (const tpl of templates) {
				const cell = document.createElement("button");
				cell.type = "button";
				cell.className = "cell";
				cell.dataset.id = tpl.id;
				const thumb = tpl.thumbnail
					? `<img src="${tpl.thumbnail}" alt="" />`
					: `<div class="ph">${escapeHtml(tpl.name.slice(0, 1).toUpperCase())}</div>`;
				cell.innerHTML = `<div class="thumb">${thumb}</div><span class="name">${escapeHtml(
					tpl.name,
				)}</span>`;
				cell.addEventListener("click", () => {
					state.selectedTemplateId = tpl.id;
					for (const c of els.grid.querySelectorAll(".cell")) {
						c.classList.toggle("sel", c.dataset.id === tpl.id);
					}
					refreshExportEnabled();
				});
				els.grid.appendChild(cell);
			}
		};

		port.onMessage.addListener((msg) => {
			if (!msg || typeof msg.type !== "string") return;
			switch (msg.type) {
				case "TEMPLATES":
					if (msg.reqId !== state.listId) return;
					state.templates = msg.templates || [];
					renderGrid(state.templates);
					break;

				case "PREPARE_PROGRESS":
					if (msg.reqId !== state.prepId) return;
					if (msg.stage === "download") {
						setStatus(
							msg.title
								? `Downloading “${truncate(msg.title, 40)}”…`
								: "Downloading video…",
						);
						setBar(msg.percent ?? 0);
					} else if (msg.stage === "rewrite") {
						setStatus("Writing your caption…");
						setBar(null);
					}
					break;

				case "PREPARE_DONE":
					if (msg.reqId !== state.prepId) return;
					state.jobKey = msg.jobKey;
					state.prepared = true;
					els.caption.value = msg.caption || "";
					els.caption.disabled = false;
					els.capLabel.textContent = msg.fellBack
						? "Caption"
						: "Caption (AI rewritten — edit as needed)";
					els.capWrap.style.opacity = "1";
					setStatus("Ready — pick a template.", "ok");
					setBar(null);
					refreshExportEnabled();
					break;

				case "PREPARE_ERROR":
					if (msg.reqId !== state.prepId) return;
					setStatus("Couldn’t prepare this clip.", "error");
					showError(msg.message || "Download failed");
					break;

				case "COMMIT_PROGRESS":
					if (msg.reqId !== state.commitId) return;
					setStatus("Exporting…");
					setBar(msg.percent ?? 0);
					break;

				case "COMMIT_DONE":
					if (msg.reqId !== state.commitId) return;
					state.done = true;
					setStatus(`Saved ✓  ${msg.name || ""}`.trim(), "ok");
					setBar(100);
					els.export.textContent = "Saved ✓";
					els.export.disabled = true;
					setTimeout(closePopup, 1600);
					break;

				case "COMMIT_ERROR":
				case "ERROR":
					if (state.commitId && msg.reqId !== state.commitId) return;
					setStatus("Export failed.", "error");
					showError(msg.message || "Something went wrong");
					els.export.disabled = false;
					els.export.textContent = "Export";
					break;
			}
		});

		port.onDisconnect.addListener(() => {
			if (!state.done) {
				// Worker/bridge went away mid-flight.
				showError("Lost contact with OpenClip. Is it still running?");
			}
		});

		// Kick off template list + download/rewrite in parallel.
		port.postMessage({ type: "LIST_TEMPLATES", reqId: state.listId });
		port.postMessage({
			type: "PREPARE",
			reqId: state.prepId,
			tweetUrl,
		});
		setStatus("Starting…");
		setBar(0);

		// Interactions. Use one delegated, capture-phase listener on the shadow
		// root (matched via composedPath so clicks on inner text/icons count) and
		// stop propagation so x.com's own document-level handlers can't swallow or
		// hijack the click. This is more robust than per-button listeners.
		const hasClass = (event, cls) =>
			event.composedPath().some((el) => el.classList?.contains(cls));

		root.addEventListener(
			"click",
			(event) => {
				if (hasClass(event, "close") || hasClass(event, "cancel")) {
					event.preventDefault();
					event.stopPropagation();
					closePopup();
				} else if (event.target === els.overlay) {
					closePopup();
				}
			},
			true,
		);

		document.addEventListener("keydown", onEsc, true);
		function onEsc(event) {
			if (event.key === "Escape") {
				closePopup();
			}
		}
		// Let closePopup() tear down the document-level Esc listener too.
		current.cleanup = () =>
			document.removeEventListener("keydown", onEsc, true);

		els.export.addEventListener("click", () => {
			if (els.export.disabled) return;
			state.commitId = uid();
			els.error.style.display = "none";
			els.export.disabled = true;
			els.export.textContent = "Exporting…";
			setStatus("Exporting…");
			setBar(0);
			port.postMessage({
				type: "COMMIT",
				reqId: state.commitId,
				jobKey: state.jobKey,
				templateId: state.selectedTemplateId,
				caption: els.caption.value,
			});
		});
	}

	// -------------------------------------------------------------- popup HTML

	function template() {
		return `
		<style>${popupStyles()}</style>
		<div class="ovl">
			<div class="card" role="dialog" aria-label="Clip to TikTok">
				<div class="head">
					<div class="title">
						<span class="dot"></span> Clip to TikTok
					</div>
					<button type="button" class="close" aria-label="Close">✕</button>
				</div>

				<div class="status">Starting…</div>
				<div class="bar"><div class="bar-fill"></div></div>

				<div class="section-label">Choose a template</div>
				<div class="grid">
					<div class="cell skel"></div>
					<div class="cell skel"></div>
					<div class="cell skel"></div>
				</div>

				<div class="cap-wrap">
					<div class="cap-label">Caption</div>
					<textarea class="caption" rows="2" disabled
						placeholder="Your caption will appear here…"></textarea>
				</div>

				<div class="error"></div>

				<div class="foot">
					<button type="button" class="cancel">Cancel</button>
					<button type="button" class="export" disabled>Export</button>
				</div>
			</div>
		</div>`;
	}

	function popupStyles() {
		return `
		:host { all: initial; }
		* { box-sizing: border-box; }
		.ovl {
			position: fixed; inset: 0; display: flex;
			align-items: center; justify-content: center;
			background: rgba(0,0,0,.55); backdrop-filter: blur(2px);
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
		}
		.card {
			width: 390px; max-width: calc(100vw - 32px);
			max-height: calc(100vh - 40px); overflow-y: auto;
			background: hsl(0 0% 7%); color: hsl(0 0% 88%);
			border: 1px solid hsl(0 0% 16%); border-radius: 14px;
			box-shadow: 0 24px 70px rgba(0,0,0,.55);
			padding: 16px 16px 14px;
		}
		.head { display: flex; align-items: center; justify-content: space-between; }
		.title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 15px; }
		.dot { width: 9px; height: 9px; border-radius: 50%; background: ${PRIMARY};
			box-shadow: 0 0 10px ${PRIMARY}; }
		.close { background: none; border: none; color: hsl(0 0% 55%); font-size: 15px;
			cursor: pointer; padding: 4px 6px; border-radius: 6px; line-height: 1; }
		.close:hover { color: hsl(0 0% 90%); background: hsl(0 0% 14%); }
		.status { font-size: 12px; color: hsl(0 0% 55%); margin-top: 10px; min-height: 16px; }
		.bar { height: 4px; background: hsl(0 0% 16%); border-radius: 999px; overflow: hidden;
			margin-top: 8px; display: none; }
		.bar-fill { height: 100%; width: 0%; background: ${PRIMARY}; border-radius: 999px;
			transition: width .25s ease; }
		.section-label, .cap-label {
			font-size: 11px; font-weight: 600; letter-spacing: .02em;
			color: hsl(0 0% 50%); margin: 14px 0 8px;
		}
		.grid {
			display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
		}
		.cell {
			display: flex; flex-direction: column; gap: 6px; padding: 0;
			background: none; border: 1px solid transparent; border-radius: 10px;
			cursor: pointer; text-align: left; color: inherit;
		}
		.cell .thumb {
			aspect-ratio: 9 / 16; border-radius: 9px; overflow: hidden;
			background: hsl(0 0% 12%); border: 1px solid hsl(0 0% 16%);
			display: flex; align-items: center; justify-content: center;
		}
		.cell img { width: 100%; height: 100%; object-fit: cover; }
		.cell .ph { font-size: 22px; font-weight: 700; color: hsl(0 0% 40%); }
		.cell .name {
			font-size: 11px; color: hsl(0 0% 70%); padding: 0 2px;
			overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
		}
		.cell:hover .thumb { border-color: hsl(0 0% 30%); }
		.cell.sel .thumb { border-color: ${PRIMARY}; box-shadow: 0 0 0 1px ${PRIMARY}; }
		.cell.sel .name { color: hsl(0 0% 95%); }
		.cell.skel .thumb { animation: pulse 1.2s ease-in-out infinite; }
		.cell.skel { pointer-events: none; }
		.empty { grid-column: 1 / -1; font-size: 12px; color: hsl(0 0% 50%);
			padding: 18px 0; text-align: center; }
		@keyframes pulse { 0%,100% { opacity: .5 } 50% { opacity: .9 } }
		.cap-wrap { margin-top: 4px; opacity: .5; transition: opacity .2s; }
		.caption {
			width: 100%; resize: none; background: hsl(0 0% 10%);
			border: 1px solid hsl(0 0% 18%); border-radius: 9px;
			color: hsl(0 0% 90%); font-size: 12px; padding: 8px 10px;
			font-family: inherit; line-height: 1.4;
		}
		.caption:focus { outline: none; border-color: ${PRIMARY}; }
		.caption:disabled { color: hsl(0 0% 45%); }
		.error { display: none; color: hsl(0 83% 65%); font-size: 12px; margin-top: 10px;
			white-space: pre-wrap; word-break: break-word; }
		.foot { display: flex; gap: 8px; margin-top: 16px; }
		.cancel, .export {
			flex: 1; height: 34px; border-radius: 9px; font-size: 13px; font-weight: 600;
			cursor: pointer; border: 1px solid hsl(0 0% 18%);
		}
		.cancel { background: hsl(0 0% 12%); color: hsl(0 0% 80%); }
		.cancel:hover { background: hsl(0 0% 16%); }
		.export { background: ${PRIMARY}; color: #fff; border-color: ${PRIMARY}; }
		.export:hover:not(:disabled) { filter: brightness(1.08); }
		.export:disabled { opacity: .45; cursor: not-allowed; }
		`;
	}

	// ----------------------------------------------------------------- helpers

	function escapeHtml(str) {
		return String(str).replace(
			/[&<>"']/g,
			(c) =>
				({
					"&": "&amp;",
					"<": "&lt;",
					">": "&gt;",
					'"': "&quot;",
					"'": "&#39;",
				})[c],
		);
	}

	function truncate(str, n) {
		return str.length > n ? `${str.slice(0, n - 1)}…` : str;
	}
})();
