import { mention } from "../../questions/card";
import type { ConversationTool, ToolContext, UserRegistry } from "../../types";
import { registerUser, unregisterUser } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { userWords } from "../../users/messages";
import { mentionedUserId } from "../../users/registry";
import { refusalError } from "../errors";
import { actionProperty, type SetOrRemove, setOrRemove } from "./set-or-remove";

/** The input of `user_registration`, as the model sends it. `github_login` is read by `set` alone. */
export interface UserRegistrationInput {
	action: SetOrRemove;
	user_id?: string;
	github_login?: string;
}

/** What `user_registration` returns to the model for `set`. */
export interface RegisterUserOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
	github_login: string;
	/** The login the user had before, or `null` if they were not registered. */
	previous_login: string | null;
}

/** What `user_registration` returns to the model for `remove`. */
export interface UnregisterUserOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
	/** The GitHub login the user was registered with. */
	github_login: string;
}

/** What {@link userRegistrationTool} reaches. */
export interface UserRegistrationDeps {
	users: UserRegistry;
	admins: AdminCheck;
}

/**
 * Builds the conversation tool `user_registration`, which registers chat users of the caller's platform with their
 * GitHub login or removes their registration:
 *
 * - `set` registers a user with `github_login`, or corrects the login of one already registered. Without `user_id`
 *   it registers the caller, which anyone may do, and is how an unregistered user registers themselves; registering
 *   someone else takes an admin (`admins`). See `registerUser`.
 * - `remove` removes another user's registration, which only an admin may do. The caller's own registration and the
 *   last registered user cannot be removed. See `unregisterUser`.
 *
 * A refused call fails with a reason to post to the thread. Offer it to unregistered users too, so that they can
 * register themselves.
 *
 * @feature user_registration
 */
export function userRegistrationTool(
	deps: UserRegistrationDeps,
): ConversationTool<
	UserRegistrationInput,
	RegisterUserOutput | UnregisterUserOutput
> {
	return {
		name: "user_registration",
		description: [
			"Register a chat user with their GitHub login or correct a registered user's GitHub login (set),",
			"or remove another chat user's registration (remove).",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				action: actionProperty(
					"set: register or correct a user's GitHub login; remove: remove another user's registration.",
				),
				user_id: {
					type: "string",
					description:
						"The chat user ID of the person. For set, leave it out for the user who wrote the posts; remove needs it.",
				},
				github_login: {
					type: "string",
					description:
						"For set: their GitHub login, without a leading @. Not used by remove.",
				},
			},
			required: ["action"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (setOrRemove(input.action, context.locale)) {
				case "set":
					return register(deps, input, context);
				case "remove":
					return unregister(deps, input, context);
			}
		},
	};
}

async function register(
	deps: UserRegistrationDeps,
	input: UserRegistrationInput,
	context: ToolContext,
): Promise<RegisterUserOutput> {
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
		throw refusalError(outcome);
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
}

async function unregister(
	deps: UserRegistrationDeps,
	input: UserRegistrationInput,
	context: ToolContext,
): Promise<UnregisterUserOutput> {
	const outcome = await unregisterUser(
		deps,
		{
			actor: context.user,
			user: {
				platform: context.user.platform,
				userId: mentionedUserId(context.user.platform, input.user_id ?? ""),
			},
		},
		context.locale,
	);
	if (!outcome.ok) {
		throw refusalError(outcome);
	}
	return {
		reply: userWords(context.locale).unregistered(
			mention(outcome.user),
			outcome.user.githubLogin,
		),
		user_id: outcome.user.userId,
		github_login: outcome.user.githubLogin,
	};
}
