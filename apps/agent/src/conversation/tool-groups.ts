import type { ConversationToolName } from "./conversation";

/**
 * The groups of conversation tools the admins can turn off with `set_disabled_tools`, for the deployment or a
 * channel (`SettingsStore`), and the tools in each.
 * Only the integrations are listed: the request, registration and help tools are what the agent is for, so pausing
 * the agent's own reminders about a request (`request`'s `pause_reminders`) stays while `reminders` is off.
 *
 * Turning `reminders` off also keeps the prompts set in the channel's threads from being run
 * (`ThreadSession.runUnattended`), and takes `channel_post` away, which had been part of `reminder` when the group
 * was made, so that a channel that turned it off does not start posting to other channels.
 *
 * Turning `notes` off also keeps the channel's notes from being shown to the model, so a channel that stops them
 * is answered as if it had none. Turning `web` off takes the search of posts on X, the background research and the
 * reading of web pages (`web_search`'s `read`) away with `web_search`.
 *
 * @feature set_disabled_tools
 */
export const TOOL_GROUPS = {
	documents: ["notion_page", "google_file"],
	expenses: ["freee"],
	bookings: ["booking"],
	hotels: ["search_hotels"],
	restaurants: ["search_restaurants"],
	web: ["web_search"],
	chat_search: ["search_messages"],
	catch_up: ["channel_history"],
	images: ["generate_image", "image_template"],
	meetings: ["calendar"],
	reminders: ["reminder", "channel_post"],
	// Turning it off in a channel also keeps the sweep from reminding of the questions asked or posted there
	// (`sweepSurveys`), and the confirmation cards of questions posted there from sending them.
	surveys: ["survey"],
	// Turning it off in a channel also keeps joins and schedules from starting the checklists announced there or started
	// by joining it, and the sweep from reminding of the steps of those announced there (`checklistsTurnedOff`).
	checklists: ["checklist"],
	// The folders are searched only for the approvals' materials, which are posted to the channel asked in. Turning it
	// off in a channel also keeps the confirmation cards there from sending, and the sweep from gathering or reminding of
	// the approvals asked there (`approvalsTurnedOff`).
	approvals: ["approval", "document_folder"],
	tasks: ["task"],
	// Turning it off in a channel also stops the watches that post there (`patrolMailWatches`) and their digests.
	mail: ["mail", "mail_watch"],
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
 * @returns Every tool of those groups, for the conversation to leave out of the request and the help.
 */
export function toolsOf(
	groups: ReadonlySet<ToolGroup>,
): Set<ConversationToolName> {
	return new Set([...groups].flatMap((group) => TOOL_GROUPS[group]));
}
