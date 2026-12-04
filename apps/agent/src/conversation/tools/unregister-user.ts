import { mention } from "../../questions/card";
import type { ConversationTool, UserRegistry } from "../../types";
import { unregisterUser } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { userWords } from "../../users/messages";
import { mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

/** The input of `unregister_user`, as the model sends it. */
export interface UnregisterUserInput {
	user_id: string;
}

/** What `unregister_user` returns to the model. */
export interface UnregisterUserOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
	/** The GitHub login the user was registered with. */
	github_login: string;
}

/**
 * Builds the conversation tool `unregister_user`, with which an admin (`checkAdmin`) removes the registration of
 * another user of the same platform (see `unregisterUser`). The caller's own registration and the last
 * registered user cannot be removed; such a call fails with a reason to post to the thread.
 */
export function unregisterUserTool(deps: {
	users: UserRegistry;
	admins: AdminCheck;
}): ConversationTool<UnregisterUserInput, UnregisterUserOutput> {
	return {
		name: "unregister_user",
		description: ["Remove another chat user's registration."].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				user_id: {
					type: "string",
					description: "The chat user ID of the person to unregister.",
				},
			},
			required: ["user_id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const outcome = await unregisterUser(
				deps,
				{
					actor: context.user,
					user: {
						platform: context.user.platform,
						userId: mentionedUserId(context.user.platform, input.user_id),
					},
				},
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				reply: userWords(context.locale).unregistered(
					mention(outcome.user),
					outcome.user.githubLogin,
				),
				user_id: outcome.user.userId,
				github_login: outcome.user.githubLogin,
			};
		},
	};
}
