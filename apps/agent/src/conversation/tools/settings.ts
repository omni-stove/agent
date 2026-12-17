import type { ChatChannel } from "../../channels/resolver";
import { changeToolSettings } from "../../settings/change";
import { settingsWords, type ToolSettingScope } from "../../settings/messages";
import type { SettingsStore } from "../../settings/store";
import type { ConversationTool, UserRegistry } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { refusalError } from "../errors";
import { TOOL_GROUPS } from "../tool-groups";

/** What the settings tools (`set_disabled_tools`, `access`'s `set_rules`) return to the model. */
export interface SettingsOutput {
	/** The lines to post to the thread. */
	reply: string;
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
