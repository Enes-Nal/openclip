/**
 * One-shot hand-off used to auto-export a project right after it's created from
 * a template. The template dialog navigates (full page load) to the new editor,
 * so the intent is stashed in sessionStorage and consumed once on that page.
 */

const AUTO_EXPORT_KEY = "opencut:autoexport";

export function requestAutoExport({ projectId }: { projectId: string }): void {
	try {
		sessionStorage.setItem(AUTO_EXPORT_KEY, projectId);
	} catch {
		// sessionStorage can be unavailable (private mode, SSR); auto-export is
		// a convenience, so silently skip rather than break project creation.
	}
}

/** Returns true at most once per request, then clears it. */
export function takeAutoExportRequest({
	projectId,
}: {
	projectId: string;
}): boolean {
	try {
		if (sessionStorage.getItem(AUTO_EXPORT_KEY) === projectId) {
			sessionStorage.removeItem(AUTO_EXPORT_KEY);
			return true;
		}
	} catch {
		// ignore
	}
	return false;
}
