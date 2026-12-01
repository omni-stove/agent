import { googleConnectUrl } from "../../google/link";
import type { ConversationTool, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

/** What `connect_google` returns. */
export interface ConnectGoogleOutput {
	/**
	 * The sentence with the link, to show to the caller alone: whoever opens the link links their own Google
	 * account to the caller, so it must not reach the thread, nor the model that writes to it.
	 */
	ephemeral: string;
	/** The line to post to the thread. */
	reply: string;
}

/**
 * Builds the conversation tool `connect_google`, with which a registered user asks to link their Google account
 * (「Google と連携して」) so that Google Drive materials are read with their permissions.
 *
 * @param deps `origin` is the Worker's public origin, where the OAuth routes (`googleOAuth`) are mounted.
 */
export function connectGoogleTool(deps: {
	users: UserRegistry;
	origin: string;
}): ConversationTool<Record<string, never>, ConnectGoogleOutput> {
	return {
		name: "connect_google",
		description: [
			"Send the user who wrote the last post a link, shown only to them, with which they link their own Google",
			"account so that Google Docs, Sheets, Slides and Drive links can be read with their permissions. Call it when they",
			"ask to connect or link Google (「Google と連携して」), or to link again after being told the link was lost.",
			"After it succeeds, post `reply` as it is. Never post the link itself.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const url = await googleConnectUrl(
				context.env,
				deps.origin,
				context.user,
			);
			if (url === null) {
				throw new ToolError(
					"Google との連携はまだ設定されていません。管理者に Google の OAuth クライアントの設定を頼んでください",
				);
			}
			return {
				ephemeral: `Google と連携するには、10分以内に次のリンクを開いて許可してください（あなた専用のリンクです。ほかの人に渡さないでください）\n${url}`,
				reply: "リンクをあなたにだけ送りました",
			};
		},
	};
}
