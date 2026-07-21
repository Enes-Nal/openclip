import type { TProjectSettings } from "@/project/types";
import type { SerializedScene } from "@/services/storage/types";

export const SLOT_MEDIA_PREFIX = "slot:";
export const MAIN_SLOT_ID = "main";
export const TEMPLATE_VERSION = 1;

/** `mediaId` value that marks an element as belonging to a template slot. */
export function slotMediaId({ slotId }: { slotId: string }): string {
	return `${SLOT_MEDIA_PREFIX}${slotId}`;
}

export function isSlotMediaId({ mediaId }: { mediaId: string }): boolean {
	return mediaId.startsWith(SLOT_MEDIA_PREFIX);
}

export interface TemplateSlot {
	id: string;
	kind: "video";
	/** Natural dimensions and duration (seconds) of the media the template was saved from. */
	sourceWidth: number;
	sourceHeight: number;
	sourceDuration: number;
}

export interface TTemplate {
	id: string;
	name: string;
	thumbnail?: string;
	settings: TProjectSettings;
	scenes: SerializedScene[];
	slots: TemplateSlot[];
	version: number;
	builtin?: boolean;
	createdAt: string;
}
