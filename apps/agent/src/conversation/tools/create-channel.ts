import type {
	ChannelCreation,
	ChannelCreator,
	ChannelLink,
	InviteOutcome,
} from "../../channels/create";
import type { Locale } from "../../i18n/locale";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { createChannelWords } from "./create-channel-messages";

/** The input of `create_channel`, as the model sends it. */
export interface CreateChannelInput {
	name: string;
}

/** What `create_channel` returns to the model when a channel was made or found. */
export interface CreateChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	channel: ChannelLink;
	/** `false` when a public channel of the name was there already and none was made. */
	created: boolean;
	/**
	 * Whether the one asking was added to the channel the call made: `null` when it was not tried (a channel found,
	 * or Discord, whose public channels every member sees) or the platform did not answer.
	 */
	invited: boolean | null;
}

/**
 * Builds the conversation tool `create_channel`, which creates a public channel named `name` on the platform of the
 * one asking (Slack or Discord) and invites them to it on Slack. It is called only when someone clearly asks for a
 * channel to be made, and shows no confirmation card.
 *
 * - The name is used as written, after a `#` in front of it and the spaces around it are dropped; one that breaks
 *   the platform's rules is refused with how to fix it, and no other name is chosen in its place.
 * - When a public channel of the name exists, none is made and its link is given, telling when it is archived.
 *   When the name is used by a channel the one asking may not see, it asks for another name without telling that
 *   the channel exists.
 * - When the platform does not answer whether the channel was made, it is not tried again, and the one asking is
 *   told to check. When only the invitation fails, it tells both that the channel was made and that they were not
 *   invited.
 * - Teams channels cannot be made.
 *
 * Every refusal fails with a reason to post to the thread as is, so that the model does not pick another name by
 * itself.
 *
 * @feature create_channel
 */
export function createChannelTool(deps: {
	create: ChannelCreator;
}): ConversationTool<CreateChannelInput, CreateChannelOutput> {
	return {
		name: "create_channel",
		description: [
			"Create a public channel with the given name on this chat platform (Slack or Discord) and invite the user to it.",
			"Call it only when the user clearly asks for a channel to be created, never on your own or as a step of something else: no confirmation is shown before it is created.",
			"If a public channel of the name exists, none is created and its link is returned.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				name: {
					type: "string",
					description:
						"The channel name exactly as the user gave it. Do not translate, shorten or otherwise change it; a name the platform does not accept is refused with how to fix it.",
				},
			},
			required: ["name"],
			additionalProperties: false,
		},
		async run(input, context) {
			const name = channelName(input.name);
			const creation = await deps.create({ name, requester: context.user });
			return outputOf(creation, name, context.locale);
		},
	};
}

/** Returns the name as the model sent it, without the `#` people write a channel with and the spaces around it. */
function channelName(value: unknown): string {
	return typeof value === "string" ? value.trim().replace(/^#/, "") : "";
}

function outputOf(
	creation: ChannelCreation,
	name: string,
	locale: Locale,
): CreateChannelOutput {
	const words = createChannelWords(locale);
	switch (creation.status) {
		case "created":
			return {
				reply: createdLine(creation.channel, creation.invite, locale),
				channel: creation.channel,
				created: true,
				invited: invitedFlag(creation.invite),
			};
		case "exists":
			return {
				reply: creation.archived
					? words.archived(creation.channel)
					: words.exists(creation.channel),
				channel: creation.channel,
				created: false,
				invited: null,
			};
		case "taken":
			throw refused(words.taken(name));
		case "invalid_name":
			throw refused(
				words.invalidName({
					name,
					problem: creation.problem,
					max: creation.max,
				}),
			);
		case "unsupported":
			throw refused(words.unsupported);
		case "missing_scope":
			throw refused(words.missingScope(creation.scope));
		case "missing_permission":
			throw refused(words.missingPermission);
		case "restricted":
			throw refused(words.restricted);
		case "failed":
			throw refused(words.failed);
		case "unknown":
			throw refused(words.unknown(name));
	}
}

function createdLine(
	channel: ChannelLink,
	invite: InviteOutcome,
	locale: Locale,
): string {
	const words = createChannelWords(locale);
	switch (invite.status) {
		case "invited":
			return words.created(channel);
		case "not_needed":
			return words.createdForEveryone(channel);
		case "missing_scope":
			return words.inviteMissingScope({ ...channel, scope: invite.scope });
		case "failed":
			return words.inviteFailed(channel);
		case "unknown":
			return words.inviteUnknown(channel);
	}
}

function invitedFlag(invite: InviteOutcome): boolean | null {
	switch (invite.status) {
		case "invited":
			return true;
		case "missing_scope":
		case "failed":
			return false;
		case "not_needed":
		case "unknown":
			return null;
	}
}

// Final, so that the model posts the reason rather than calling again with a name it picked or retrying a creation
// that may have gone through.
function refused(reason: string): ToolError {
	return new ToolError(reason, { final: true });
}
