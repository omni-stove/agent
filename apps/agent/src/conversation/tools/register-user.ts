import type { ConversationTool, UserRegistry } from "../../types";
import { registerUser } from "../../users/access";
import { ToolError } from "../errors";

/** The input of `register_user`, as the model sends it. */
export interface RegisterUserInput {
	user_id: string;
	github_login: string;
}

/** What `register_user` returns to the model. */
export interface RegisterUserOutput {
	user_id: string;
	github_login: string;
	/** The login the user had before, or `null` if they were not registered. */
	previous_login: string | null;
}

// Slack sends a mention as <@U012AB3CD> or <@U012AB3CD|name>; the model may pass it on as is.
const MENTION = /^<@([^|>]+)(?:\|[^>]*)?>$/;

/**
 * Builds the conversation tool `register_user`, with which a registered user registers another user of the
 * same platform with their GitHub login (or changes the login of one already registered).
 *
 * Whether the caller may register is checked again here (see `registerUser`), so an unregistered caller is
 * refused even if the tool is offered.
 */
export function registerUserTool(deps: {
	users: UserRegistry;
}): ConversationTool<RegisterUserInput, RegisterUserOutput> {
	return {
		name: "register_user",
		description: [
			"Register another chat user so that they can make requests and answer questions, linking them to their",
			"GitHub login. Call it only when the posts ask to register someone and give both the person (a mention)",
			"and their GitHub login; if either is missing, ask for it instead. Registering someone already registered",
			"changes their login. After it succeeds, say in one line who was registered with which GitHub login.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				user_id: {
					type: "string",
					description:
						"The chat user ID of the person to register, from their mention (Slack: U012AB3CD).",
				},
				github_login: {
					type: "string",
					description: "Their GitHub login, without a leading @.",
				},
			},
			required: ["user_id", "github_login"],
			additionalProperties: false,
		},
		async run(input, context) {
			const raw = typeof input.user_id === "string" ? input.user_id.trim() : "";
			const userId = MENTION.exec(raw)?.[1] ?? raw.replace(/^@/, "");
			const outcome = await registerUser(deps.users, {
				actor: context.user,
				user: { platform: context.user.platform, userId },
				githubLogin:
					typeof input.github_login === "string" ? input.github_login : "",
			});
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				user_id: outcome.user.userId,
				github_login: outcome.user.githubLogin,
				previous_login: outcome.previousLogin,
			};
		},
	};
}
