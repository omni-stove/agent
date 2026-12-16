import type { ChatChannel } from "../../channels/resolver";
import { changeAccess, changeToolSettings } from "../../settings/change";
import { settingsWords, type ToolSettingScope } from "../../settings/messages";
import type { SettingsStore } from "../../settings/store";
import type { ConversationTool, UserRegistry } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { refusalError } from "../errors";
import { TOOL_GROUPS } from "../tool-groups";

/** What every settings tool returns to the model. */
export interface SettingsOutput {
	/** The lines to post to the thread. */
	reply: string;
}

/** The input of `set_access`, as the model sends it. */
export interface SetAccessInput {
	allow_guests?: boolean;
	allowed_roles?: string[];
	admin_roles?: string[];
}

/**
 * Builds the conversation tool `set_access`, with which a root admin changes who may use the agent and who is a
 * root admin on their platform (see `changeAccess`). A refused call fails with a reason to post to the thread.
 *
 * @param deps `root` tells the root admins.
 * @feature set_access
 */
export function setAccessTool(deps: {
	users: UserRegistry;
	root: AdminCheck;
	settings: SettingsStore;
}): ConversationTool<SetAccessInput, SettingsOutput> {
	const roles = (description: string) => ({
		type: "array",
		items: { type: "string" },
		description: `${description} Role IDs or role mentions; the list replaces the current one, and an empty list clears it.`,
	});
	return {
		name: "set_access",
		description:
			"Change the platform-wide access rules: whether Slack guests may use the agent, and which Discord roles may use it or are its root admins. Give only the settings to change. Making one person an admin goes to admin, and letting one person use it to user_registration.",
		inputSchema: {
			type: "object",
			properties: {
				allow_guests: {
					type: "boolean",
					description:
						"Slack only: whether the workspace's guests may use the agent.",
				},
				allowed_roles: roles(
					"Discord only: the roles whose members may use the agent; empty lets every member of the server.",
				),
				admin_roles: roles(
					"Discord only: the roles whose members are root admins, besides those who can manage the server.",
				),
			},
			additionalProperties: false,
		},
		async run(input, context) {
			const outcome = await changeAccess(
				deps,
				{
					actor: context.user,
					change: {
						allowGuests: input.allow_guests,
						allowedRoles: input.allowed_roles,
						adminRoles: input.admin_roles,
					},
				},
				context.locale,
			);
			if (!outcome.ok) {
				throw refusalError(outcome);
			}
			return {
				reply: settingsWords(context.locale).accessSet(
					context.user.platform,
					outcome.access,
				),
			};
		},
	};
}

/** The input of `set_disabled_tools`, as the model sends it. */
export interface SetDisabledToolsInput {
	scope: ToolSettingScope;
	turn_off?: string[];
	turn_on?: string[];
	follow_deployment?: boolean;
}

/**
 * Builds the conversation tool `set_disabled_tools`, with which an admin turns tool groups off or on for the
 * deployment, the platform or the turn's channel (see `changeToolSettings`). A refused call fails with a reason
 * to post to the thread.
 *
 * @param deps `channel` is the channel of the thread the turn is in.
 * @feature set_disabled_tools
 */
export function setDisabledToolsTool(deps: {
	users: UserRegistry;
	admins: AdminCheck;
	settings: SettingsStore;
	channel: ChatChannel;
}): ConversationTool<SetDisabledToolsInput, SettingsOutput> {
	const groups = (description: string) => ({
		type: "array",
		items: { type: "string", enum: Object.keys(TOOL_GROUPS) },
		description,
	});
	return {
		name: "set_disabled_tools",
		description: [
			"Turn groups of the agent's tools off or on.",
			"A channel's own settings replace the deployment's there; a channel without them follows the deployment's,",
			"which are the groups off everywhere and those off on the channel's platform.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				scope: {
					type: "string",
					enum: ["channel", "platform", "everywhere"],
					description:
						"channel: this channel alone; platform: every channel of the user's platform; everywhere: every platform.",
				},
				turn_off: groups("The groups to turn off."),
				turn_on: groups("The groups to turn on again."),
				follow_deployment: {
					type: "boolean",
					description:
						"With scope channel and no groups: drop this channel's own settings so that it follows the deployment's again.",
				},
			},
			required: ["scope"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = settingsWords(context.locale);
			const outcome = await changeToolSettings(
				deps,
				{
					actor: context.user,
					channel: deps.channel,
					change: {
						scope: input.scope,
						turnOff: input.turn_off,
						turnOn: input.turn_on,
						followDeployment: input.follow_deployment,
					},
				},
				context.locale,
			);
			if (!outcome.ok) {
				throw refusalError(outcome);
			}
			return {
				reply:
					input.follow_deployment === true
						? words.channelFollowing(outcome.view)
						: words.toolsSet(input.scope, outcome.view),
			};
		},
	};
}
