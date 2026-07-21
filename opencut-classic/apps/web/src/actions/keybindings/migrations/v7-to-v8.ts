import { getPersistedKeybindingsState } from "../persisted-state";

/**
 * Adds the default "Show keyboard shortcuts" binding (shift+?) for existing
 * users. Only inserted when the key is still free, so a user who already
 * rebound shift+? to something else keeps their customization.
 */
export function v7ToV8({ state }: { state: unknown }): unknown {
	const v7 = getPersistedKeybindingsState({ state });
	if (!v7) return state;
	const keybindings = { ...v7.keybindings };

	if (!("shift+?" in keybindings)) {
		keybindings["shift+?"] = "show-shortcuts";
	}

	return { ...v7, keybindings };
}
