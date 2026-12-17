import type { ConversationToolName } from "./conversation";

/**
 * The groups of conversation tools the admins can turn off with `set_disabled_tools`, for the deployment or a
 * channel (`SettingsStore`), and the tools in each.
 * Only the integrations are listed: the request, registration and help tools are what the agent is for.
 *
 * Turning `reminders` off does not take `reminder` away: the conversation still offers it with only `pause_request`
 * and `resume_request` in its schema (no `send` to another channel either), as stopping the agent's own reminders
 * about a request is part of the requests, not of the integration the group turns off. The prompts set in the
 * channel's threads are not run while it is off (`ThreadSession.runUnattended`).
 *
 * Turning `notes` off also keeps the channel's notes from being shown to the model, so a channel that stops them
 * is answered as if it had none. Turning `web` off takes the search of posts on X and the background research away
 * with `web_search`.
 *
 * @feature set_disabled_tools
 */
export const TOOL_GROUPS = {
	documents: [
		"notion_page",
		"google_doc",
		"create_google_sheet",
		"create_google_slides",
	],
	expenses: ["create_freee_expense", "connect_freee"],
	bookings: ["booking"],
	hotels: ["search_hotels"],
	restaurants: ["search_restaurants"],
	web: ["web_search", "read_web_page"],
	chat_search: ["search_messages"],
	images: ["generate_image", "image_template"],
	meetings: ["calendar"],
	reminders: ["reminder"],
	tasks: ["task"],
	// Turning it off in a channel also stops the watches that post there (`patrolMailWatches`) and their digests.
	mail: ["gmail", "mail_watch"],
	// Turning it off in a channel also stops the weekday-morning proposals for the channel's repo (`dispatchProposers`),
	// which is how a channel opts out of them without a setting of its own.
	proposals: ["proposal"],
	// Turning it off in every channel bound to a repo also keeps the cards of its release demos from being posted.
	release_demos: ["release_demo"],
	notes: ["channel_note"],
	channels: ["create_channel"],
	pages: ["web_page"],
	// Turning it off in a channel also refuses the turns its tokens ask for through `POST /api/turns`.
	api: ["api_token"],
} as const satisfies Record<string, readonly ConversationToolName[]>;

/** The name of a group in {@link TOOL_GROUPS}. */
export type ToolGroup = keyof typeof TOOL_GROUPS;

/** Tells whether `value` names a group of {@link TOOL_GROUPS}. */
export function isToolGroup(value: string): value is ToolGroup {
	return Object.hasOwn(TOOL_GROUPS, value);
}

/**
 * Returns the tools of the given groups.
 *
 * @param groups The groups turned off, as `disabledGroupsFor` returns them.
 * @returns Every tool of those groups, for the conversation to leave out of the request and the help (`reminder`
 *   aside, which it narrows instead; see {@link TOOL_GROUPS}).
 */
export function toolsOf(
	groups: ReadonlySet<ToolGroup>,
): Set<ConversationToolName> {
	return new Set([...groups].flatMap((group) => TOOL_GROUPS[group]));
}
