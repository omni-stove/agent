import { mention } from "../../questions/card";
import { changeAccess } from "../../settings/change";
import { settingsWords } from "../../settings/messages";
import type { SettingsStore } from "../../settings/store";
import type {
	ChatUser,
	ConversationTool,
	ToolContext,
	UserRegistry,
} from "../../types";
import {
	grantAdmin,
	registerUser,
	revokeAdmin,
	unregisterUser,
} from "../../users/access";
import type { AdminCheck, AdminRoster } from "../../users/admins";
import { userWords } from "../../users/messages";
import { mentionedUserId } from "../../users/registry";
import { refusalError, ToolError } from "../errors";
import type { SettingsOutput } from "./settings";

/** What `access` does; see {@link accessTool}. */
export type AccessOperation =
	| "register"
	| "unregister"
	| "appoint"
	| "dismiss"
	| "set_rules";

const OPERATIONS: readonly AccessOperation[] = [
	"register",
	"unregister",
	"appoint",
	"dismiss",
	"set_rules",
];

/**
 * The input of `access`, as the model sends it. `register` reads `user_id` and `github_login`; `unregister`,
 * `appoint` and `dismiss` read `user_id`; `set_rules` reads `allow_guests`, `allowed_roles` and `admin_roles`.
 */
export interface AccessInput {
	operation: AccessOperation;
	user_id?: string;
	github_login?: string;
	allow_guests?: boolean;
	allowed_roles?: string[];
	admin_roles?: string[];
}

/** What `access` returns to the model for `register`. */
export interface RegisterUserOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
	github_login: string;
	/** The login the user had before, or `null` if they were not registered. */
	previous_login: string | null;
}

/** What `access` returns to the model for `unregister`. */
export interface UnregisterUserOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
	/** The GitHub login the user was registered with. */
	github_login: string;
}

/** What `access` returns to the model for `appoint` and `dismiss`. */
export interface AdminChangeOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
}

/** What `access` returns to the model. */
export type AccessOutput =
	| RegisterUserOutput
	| UnregisterUserOutput
	| AdminChangeOutput
	| SettingsOutput;

/**
 * What {@link accessTool} reaches: `users` holds the registrations, `admins` tells the admins, `root` the root admins
 * (a platform's own admins), `roster` keeps the appointed admins and `settings` the platform-wide access rules;
 * `registered`, when given, is told of each user whose GitHub login `register` stored, and must return at once.
 */
export interface AccessDeps {
	users: UserRegistry;
	admins: AdminCheck;
	root: AdminCheck;
	roster: AdminRoster;
	settings: SettingsStore;
	registered?: (user: ChatUser) => void;
}

/**
 * Builds the conversation tool `access`, which changes who may use the agent and who is its admin, one person at a
 * time or by the platform-wide rules, taking what to do as `operation`:
 *
 * - `register` registers a chat user of the caller's platform with their GitHub login, or corrects the login of one
 *   already registered (`registerUser`). Without `user_id` it registers the caller, which anyone may do, and is how an
 *   unregistered user registers themselves; registering someone else takes a registered admin.
 * - `unregister` removes another user's registration (`unregisterUser`); only a registered admin may, and not their
 *   own.
 * - `appoint` makes a user of the caller's platform an admin of the agent (`grantAdmin`), and `dismiss` removes an
 *   appointed one (`revokeAdmin`); only a registered root admin may do either, and a root admin stays one as long as
 *   the platform says so.
 * - `set_rules` changes the platform's access rules (`changeAccess`): whether Slack guests may use the agent, and
 *   which Discord roles may use it or are its root admins. Only a registered root admin may, and Teams has none.
 *
 * A refused call fails with a reason to post to the thread. Offer it to unregistered users too, so that they can
 * register themselves; the other operations refuse them as not registered.
 *
 * @throws {ToolError} From `run`, for an unknown operation, or with the reason of a refused operation.
 * @feature access
 */
export function accessTool(
	deps: AccessDeps,
): ConversationTool<AccessInput, AccessOutput> {
	const roles = (description: string) => ({
		type: "array",
		items: { type: "string" },
		description: `For set_rules, Discord only: ${description} Role IDs or role mentions; the list replaces the current one, and an empty list clears it.`,
	});
	return {
		name: "access",
		description: [
			"Change who may use the agent and who is its admin: one chat user at a time, by registering them with their GitHub login",
			"or correcting it (register), removing another user's registration (unregister), or appointing (appoint) or dismissing",
			"(dismiss) an admin; or by the platform-wide rules (set_rules) of whether Slack guests may use the agent and which",
			"Discord roles may use it or are its root admins.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: { type: "string", enum: [...OPERATIONS] },
				user_id: {
					type: "string",
					description:
						"For register: the chat user ID of the person, left out for the user who wrote the posts. For unregister, appoint and dismiss: the chat user ID of the person, required.",
				},
				github_login: {
					type: "string",
					description: "For register: their GitHub login, without a leading @.",
				},
				allow_guests: {
					type: "boolean",
					description:
						"For set_rules, Slack only: whether the workspace's guests may use the agent. Give only the rules to change.",
				},
				allowed_roles: roles(
					"the roles whose members may use the agent; empty lets every member of the server.",
				),
				admin_roles: roles(
					"the roles whose members are root admins, besides those who can manage the server.",
				),
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "register":
					return register(deps, input, context);
				case "unregister":
					return unregister(deps, input, context);
				case "appoint":
				case "dismiss":
					return changeAdmin(deps, input.operation, input, context);
				case "set_rules":
					return setRules(deps, input, context);
				default:
					throw new ToolError(
						userWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

function mentioned(context: ToolContext, userId: string | undefined): ChatUser {
	return {
		platform: context.user.platform,
		userId: mentionedUserId(context.user.platform, userId ?? ""),
	};
}

async function register(
	deps: AccessDeps,
	input: AccessInput,
	context: ToolContext,
): Promise<RegisterUserOutput> {
	const outcome = await registerUser(
		deps,
		{
			actor: context.user,
			user:
				input.user_id === undefined
					? { platform: context.user.platform, userId: context.user.userId }
					: mentioned(context, input.user_id),
			githubLogin:
				typeof input.github_login === "string" ? input.github_login : "",
		},
		context.locale,
	);
	if (!outcome.ok) {
		throw refusalError(outcome);
	}
	deps.registered?.({
		platform: outcome.user.platform,
		userId: outcome.user.userId,
	});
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
	deps: AccessDeps,
	input: AccessInput,
	context: ToolContext,
): Promise<UnregisterUserOutput> {
	const outcome = await unregisterUser(
		deps,
		{ actor: context.user, user: mentioned(context, input.user_id) },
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

async function changeAdmin(
	deps: AccessDeps,
	operation: "appoint" | "dismiss",
	input: AccessInput,
	context: ToolContext,
): Promise<AdminChangeOutput> {
	const user = mentioned(context, input.user_id);
	const change = operation === "appoint" ? grantAdmin : revokeAdmin;
	const outcome = await change(
		deps,
		{ actor: context.user, user },
		context.locale,
	);
	if (!outcome.ok) {
		throw refusalError(outcome);
	}
	const words = userWords(context.locale);
	return {
		reply:
			operation === "appoint"
				? words.adminGranted(mention(user))
				: words.adminRevoked(mention(user)),
		user_id: user.userId,
	};
}

async function setRules(
	deps: AccessDeps,
	input: AccessInput,
	context: ToolContext,
): Promise<SettingsOutput> {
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
}
