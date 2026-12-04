import { mention } from "../../questions/card";
import type { ConversationTool, UserRegistry } from "../../types";
import { registerUser } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { userWords } from "../../users/messages";
import { mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

/** The input of `register_user`, as the model sends it. */
export interface RegisterUserInput {
	user_id?: string;
	github_login: string;
}

/** What `register_user` returns to the model. */
export interface RegisterUserOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
	github_login: string;
	/** The login the user had before, or `null` if they were not registered. */
	previous_login: string | null;
}

/**
 * Builds the conversation tool `register_user`, with which an admin (`checkAdmin`) registers another user of the
 * same platform with their GitHub login, or corrects the login of one already registered. Without `user_id` it
 * registers the caller, which is how an unregistered user registers themselves.
 *
 * Whether the caller may register someone else is checked here (see `registerUser`).
 */
export function registerUserTool(deps: {
	users: UserRegistry;
	admins: AdminCheck;
}): ConversationTool<RegisterUserInput, RegisterUserOutput> {
	return {
		name: "register_user",
		description: [
			"Register a chat user with their GitHub login, or correct the GitHub login of a registered user.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				user_id: {
					type: "string",
					description:
						"The chat user ID of the person to register or correct. Leave it out for the user who wrote the posts.",
				},
				github_login: {
					type: "string",
					description: "Their GitHub login, without a leading @.",
				},
			},
			required: ["github_login"],
			additionalProperties: false,
		},
		async run(input, context) {
			const outcome = await registerUser(
				deps,
				{
					actor: context.user,
					user: {
						platform: context.user.platform,
						userId:
							input.user_id === undefined
								? context.user.userId
								: mentionedUserId(context.user.platform, input.user_id),
					},
					githubLogin:
						typeof input.github_login === "string" ? input.github_login : "",
				},
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			const words = userWords(context.locale);
			const who = mention(outcome.user);
			return {
				reply:
					outcome.previousLogin === null
						? words.registered(who, outcome.user.githubLogin)
						: words.loginChanged(
								who,
								outcome.previousLogin,
								outcome.user.githubLogin,
							),
				user_id: outcome.user.userId,
				github_login: outcome.user.githubLogin,
				previous_login: outcome.previousLogin,
			};
		},
	};
}
