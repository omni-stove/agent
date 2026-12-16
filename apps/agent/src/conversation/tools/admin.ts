import { mention } from "../../questions/card";
import type { ConversationTool, UserRegistry } from "../../types";
import { grantAdmin, revokeAdmin } from "../../users/access";
import type { AdminCheck, AdminRoster } from "../../users/admins";
import { userWords } from "../../users/messages";
import { mentionedUserId } from "../../users/registry";
import { refusalError } from "../errors";
import { actionProperty, type SetOrRemove, setOrRemove } from "./set-or-remove";

/** The input of `admin`, as the model sends it. */
export interface AdminChangeInput {
	action: SetOrRemove;
	user_id: string;
}

/** What `admin` returns to the model. */
export interface AdminChangeOutput {
	/** The line to post to the thread. */
	reply: string;
	user_id: string;
}

/** What `admin` reaches: `root` tells the root admins and `roster` keeps the appointed ones. */
export interface AdminChangeDeps {
	users: UserRegistry;
	root: AdminCheck;
	roster: AdminRoster;
}

/**
 * Builds the conversation tool `admin`, with which a root admin (a platform's own admin) changes who of the same
 * platform is an admin of the agent:
 *
 * - `set` appoints `user_id` an admin (see `grantAdmin`).
 * - `remove` dismisses an appointed admin (see `revokeAdmin`); a root admin stays one as long as the platform says so.
 *
 * Only a registered root admin may do either. A refused call fails with a reason to post to the thread.
 *
 * @feature admin
 */
export function adminTool(
	deps: AdminChangeDeps,
): ConversationTool<AdminChangeInput, AdminChangeOutput> {
	return {
		name: "admin",
		description: [
			"Appoint a chat user an admin of the agent, who may then bind channels and register or unregister others (set),",
			"or dismiss an appointed admin (remove).",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				action: actionProperty(
					"set: appoint the user an admin; remove: dismiss them.",
				),
				user_id: {
					type: "string",
					description: "The chat user ID of the person to appoint or dismiss.",
				},
			},
			required: ["action", "user_id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const action = setOrRemove(input.action, context.locale);
			const user = {
				platform: context.user.platform,
				userId: mentionedUserId(context.user.platform, input.user_id),
			};
			const change = action === "set" ? grantAdmin : revokeAdmin;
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
					action === "set"
						? words.adminGranted(mention(user))
						: words.adminRevoked(mention(user)),
				user_id: user.userId,
			};
		},
	};
}
