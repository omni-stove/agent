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
 * Reads the user ID a model passed to a tool: a bare ID, `@ID`, or a Slack mention (`<@ID>` / `<@ID|name>`).
 *
 * @returns The ID, or `""` if `value` is not a string; the caller validates it.
 */
export function mentionedUserId(value: unknown): string {
	const raw = typeof value === "string" ? value.trim() : "";
	return MENTION.exec(raw)?.[1] ?? raw.replace(/^@/, "");
}

/**
 * Builds the conversation tool `register_user`, with which a registered user registers another user of the
 * same platform with their GitHub login, or corrects the login of one already registered (themselves included,
 * by mentioning themselves).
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
			"Register a chat user so that they can make requests and answer questions, linking them to their GitHub",
			"login, or correct the GitHub login of a user already registered (the caller may mention themselves). Call",
			"it only when the posts ask to register someone or to fix someone's GitHub login, and give both the person",
			"(a mention) and the GitHub login; if either is missing, ask for it instead. After it succeeds, say in one",
			"line who is now linked to which GitHub login, and the previous login if previous_login is not null.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				user_id: {
					type: "string",
					description:
						"The chat user ID of the person to register or correct, from their mention (Slack: U012AB3CD).",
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
			const outcome = await registerUser(deps.users, {
				actor: context.user,
				user: {
					platform: context.user.platform,
					userId: mentionedUserId(input.user_id),
				},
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
