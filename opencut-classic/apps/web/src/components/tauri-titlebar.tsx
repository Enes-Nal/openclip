"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** Routes the desktop app is allowed to show. Everything else (marketing,
 * legal, blog, etc.) redirects here — the native app is editor-only. */
const DESKTOP_HOME = "/projects";
function isAllowedDesktopRoute(pathname: string): boolean {
  return pathname === "/projects" || pathname.startsWith("/editor");
}

/**
 * Custom window title bar for the native (Tauri) desktop app.
 *
 * The desktop window is frameless (`decorations: false`), so this draws a slim
 * draggable bar that matches the app background and provides the
 * minimize / maximize / close controls. It renders only inside the native app —
 * in a normal browser it returns null, so the web build is unaffected.
 */

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function getWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export function TauriTitlebar() {
  const [show, setShow] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const pathname = usePathname();
  const router = useRouter();

  // Keep the native app editor-only: bounce any marketing/legal route home.
  useEffect(() => {
    if (!isTauri()) return;
    if (!isAllowedDesktopRoute(pathname)) {
      router.replace(DESKTOP_HOME);
    }
  }, [pathname, router]);

  useEffect(() => {
    if (!isTauri()) return;
    setShow(true);
    document.documentElement.classList.add("tauri");

    let unlisten: (() => void) | undefined;
    (async () => {
      const win = await getWindow();
      setMaximized(await win.isMaximized());
      unlisten = await win.onResized(async () => {
        setMaximized(await win.isMaximized());
      });
    })();

    return () => {
      unlisten?.();
      document.documentElement.classList.remove("tauri");
    };
  }, []);

  if (!show) return null;

  const minimize = async () => (await getWindow()).minimize();
  const toggleMaximize = async () => (await getWindow()).toggleMaximize();
  const close = async () => (await getWindow()).close();

  return (
    <div className="tauri-titlebar" data-tauri-drag-region>
      <span className="tauri-titlebar__title" data-tauri-drag-region>
        OpenClip
      </span>
      <div className="tauri-titlebar__controls">
        <button
          type="button"
          className="tauri-titlebar__btn"
          aria-label="Minimize"
          onClick={minimize}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <line x1="0" y1="5" x2="10" y2="5" stroke="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className="tauri-titlebar__btn"
          aria-label={maximized ? "Restore" : "Maximize"}
          onClick={toggleMaximize}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect
                x="0.5"
                y="2.5"
                width="7"
                height="7"
                fill="none"
                stroke="currentColor"
              />
              <path
                d="M2.5 2.5 V0.5 H9.5 V7.5 H7.5"
                fill="none"
                stroke="currentColor"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect
                x="0.5"
                y="0.5"
                width="9"
                height="9"
                fill="none"
                stroke="currentColor"
              />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="tauri-titlebar__btn tauri-titlebar__btn--close"
          aria-label="Close"
          onClick={close}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <line x1="0" y1="0" x2="10" y2="10" stroke="currentColor" />
            <line x1="10" y1="0" x2="0" y2="10" stroke="currentColor" />
          </svg>
        </button>
      </div>
    </div>
  );
}
