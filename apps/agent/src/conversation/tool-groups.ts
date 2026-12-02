import type { ConversationToolName } from "./conversation";

/**
 * The groups of conversation tools a deployment can turn off with `DISABLED_TOOLS`, and the tools in each.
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
} as const satisfies Record<string, readonly ConversationToolName[]>;

/** The name of a group in {@link TOOL_GROUPS}. */
export type ToolGroup = keyof typeof TOOL_GROUPS;

/** What {@link parseDisabledTools} read from `DISABLED_TOOLS`. */
export interface DisabledTools {
	/** The groups turned off. */
	groups: ReadonlySet<ToolGroup>;
	/** The names that are not a group, in the order written, for the caller to warn about. */
	unknown: string[];
}

/**
 * Reads the `DISABLED_TOOLS` env var: group names of {@link TOOL_GROUPS} separated by commas, with spaces
 * around them and empty entries ignored. Unset or empty turns nothing off.
 *
 * @param value The env var's value.
 * @returns The groups turned off and the names that are not a group.
 */
export function parseDisabledTools(value: string | undefined): DisabledTools {
	const groups = new Set<ToolGroup>();
	const unknown: string[] = [];
	for (const entry of (value ?? "").split(",")) {
		const name = entry.trim();
		if (name === "") {
			continue;
		}
		if (Object.hasOwn(TOOL_GROUPS, name)) {
			groups.add(name as ToolGroup);
		} else {
			unknown.push(name);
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
