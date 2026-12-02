import { parsePlatform } from "../chat/platforms";
import type { Platform } from "../types";
import type { ConversationToolName } from "./conversation";

/**
 * The groups of conversation tools a deployment can turn off with `DISABLED_TOOLS`, on every platform or on one,
 * and the tools in each.
 * Only the integrations are listed: the request, registration and help tools are what the agent is for.
 */
export const TOOL_GROUPS = {
	documents: [
		"create_notion_page",
		"create_google_doc",
		"create_google_sheet",
		"create_google_slides",
	],
	expenses: ["create_freee_expense", "connect_freee"],
	bookings: [
		"search_booking_slots",
		"prepare_booking",
		"submit_booking_code",
		"cancel_booking",
	],
	hotels: ["search_hotels"],
	restaurants: ["search_restaurants"],
	web: ["web_search", "read_web_page"],
	chat_search: ["search_messages"],
	images: ["generate_image"],
} as const satisfies Record<string, readonly ConversationToolName[]>;

/** The name of a group in {@link TOOL_GROUPS}. */
export type ToolGroup = keyof typeof TOOL_GROUPS;

/** What {@link parseDisabledTools} read from `DISABLED_TOOLS`. */
export interface DisabledTools {
	/** The groups turned off on the platform asked about. */
	groups: ReadonlySet<ToolGroup>;
	/**
	 * The entries that name no group or no platform the agent talks on, in the order written, for the caller to
	 * warn about.
	 */
	unknown: string[];
}

/**
 * Reads the `DISABLED_TOOLS` env var for the conversations on one platform. Entries are separated by commas,
 * with spaces around them and empty entries ignored: a group name of {@link TOOL_GROUPS} turns the group off on
 * every platform, and `<platform>:<group>` (e.g. `discord:bookings`) turns it off on that platform alone. An entry
 * whose platform is not one the agent talks on but whose group is known turns the group off on every platform and
 * is also reported as unknown; an entry whose group is not known is ignored and reported. Unset or empty turns
 * nothing off.
 *
 * @param value The env var's value.
 * @param platform The platform of the conversation, or `null` if it is not known, in which case only the
 *   entries without a platform or with an unknown platform apply.
 * @returns The groups turned off on `platform`, and the entries that name no group or no known platform.
 */
export function parseDisabledTools(
	value: string | undefined,
	platform: Platform | null,
): DisabledTools {
	const groups = new Set<ToolGroup>();
	const unknown: string[] = [];
	for (const entry of (value ?? "").split(",")) {
		const trimmed = entry.trim();
		if (trimmed === "") {
			continue;
		}
		const separator = trimmed.indexOf(":");
		const scope =
			separator === -1
				? null
				: parsePlatform(trimmed.slice(0, separator).trim());
		const name =
			separator === -1 ? trimmed : trimmed.slice(separator + 1).trim();
		if (!Object.hasOwn(TOOL_GROUPS, name)) {
			unknown.push(trimmed);
			continue;
		}
		if (separator !== -1 && scope === null) {
			// A misspelt platform turns the group off everywhere rather than nowhere, so that a tool meant to be
			// off is not left on.
			unknown.push(trimmed);
		}
		if (scope === null || scope === platform) {
			groups.add(name as ToolGroup);
		}
	}
	return { groups, unknown };
}

/**
 * Returns the tools of the given groups.
 *
 * @param groups The groups turned off, as {@link parseDisabledTools} returns them.
 * @returns Every tool of those groups, for the conversation to leave out of the request and the help.
 */
export function toolsOf(
	groups: ReadonlySet<ToolGroup>,
): Set<ConversationToolName> {
	return new Set([...groups].flatMap((group) => TOOL_GROUPS[group]));
}
