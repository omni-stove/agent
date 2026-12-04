import { mention } from "../../questions/card";
import type { ChatUser, ConversationTool, UserRegistry } from "../../types";
import { grantAdmin, revokeAdmin } from "../../users/access";
import type { AdminCheck, AdminRoster } from "../../users/admins";
import { userWords } from "../../users/messages";
import { mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

/** The input of `grant_admin` and `revoke_admin`, as the model sends it. */
export interface AdminChangeInput {
	user_id: string;
}

/** What `grant_admin` and `revoke_admin` return to the model. */
export interface AdminChangeOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
}

/** What `grant_admin` and `revoke_admin` reach: `root` tells the root admins and `roster` keeps the appointed ones. */
export interface AdminChangeDeps {
	users: UserRegistry;
	root: AdminCheck;
	roster: AdminRoster;
}

/**
 * Builds the conversation tool `grant_admin`, with which a root admin (a platform's own admin) appoints another
 * user of the same platform an admin of the agent (see `grantAdmin`). A refused call fails with a reason to post
 * to the thread.
 */
export function grantAdminTool(
	deps: AdminChangeDeps,
): ConversationTool<AdminChangeInput, AdminChangeOutput> {
	return {
		name: "grant_admin",
		description:
			"Appoint a chat user an admin of the agent, who may then bind channels and register or unregister others.",
		inputSchema: schema("The chat user ID of the person to appoint."),
		async run(input, context) {
			const user = target(context.user, input);
			const outcome = await grantAdmin(
				deps,
				{ actor: context.user, user },
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				reply: userWords(context.locale).adminGranted(mention(user)),
				user_id: user.userId,
			};
		},
	};
}

/**
 * Builds the conversation tool `revoke_admin`, with which a root admin dismisses an admin appointed with
 * `grant_admin` (see `revokeAdmin`). A refused call fails with a reason to post to the thread.
 */
export function revokeAdminTool(
	deps: AdminChangeDeps,
): ConversationTool<AdminChangeInput, AdminChangeOutput> {
	return {
		name: "revoke_admin",
		description: "Dismiss an admin of the agent appointed with grant_admin.",
		inputSchema: schema("The chat user ID of the person to dismiss."),
		async run(input, context) {
			const user = target(context.user, input);
			const outcome = await revokeAdmin(
				deps,
				{ actor: context.user, user },
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				reply: userWords(context.locale).adminRevoked(mention(user)),
				user_id: user.userId,
			};
		},
	};
}

function schema(
	description: string,
): ConversationTool<AdminChangeInput, AdminChangeOutput>["inputSchema"] {
	return {
		type: "object",
		properties: { user_id: { type: "string", description } },
		required: ["user_id"],
		additionalProperties: false,
	};
}

function target(actor: ChatUser, input: AdminChangeInput): ChatUser {
	return {
		platform: actor.platform,
		userId: mentionedUserId(actor.platform, input.user_id),
	};
}
