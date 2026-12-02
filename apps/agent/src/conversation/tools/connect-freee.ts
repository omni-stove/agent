import { freeeConnectUrl } from "../../freee/link";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";

/** What `connect_freee` returns. */
export interface ConnectFreeeOutput {
	/**
	 * The sentence with the link, to show to the caller alone: whoever opens the link links their own freee
	 * account to the caller, so it must not reach the thread, nor the model that writes to it.
	 */
	ephemeral: string;
	/** The line to post to the thread. */
	reply: string;
}

/**
 * Builds the conversation tool `connect_freee`, with which a user asks to link their freee account
 * (「freee と連携して」) so that expense applications are filed as them, to the company they choose. It needs no
 * GitHub registration: only a user whose membership was checked reaches the conversation.
 *
 * @param deps `origin` is the Worker's public origin, where the OAuth routes (`freeeOAuth`) are mounted.
 */
export function connectFreeeTool(deps: {
	origin: string;
}): ConversationTool<Record<string, never>, ConnectFreeeOutput> {
	return {
		name: "connect_freee",
		description: [
			"Send the user who wrote the last post a link, shown only to them, to link their own freee account and",
			"choose the company (事業所) their expense applications are filed to. Call it when they ask to link freee,",
			"or to link again after being told the link was lost.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const url = await freeeConnectUrl(context.env, deps.origin, context.user);
			if (url === null) {
				throw new ToolError(
					"freee との連携はまだ設定されていません。管理者に freee アプリの設定を頼んでください",
				);
			}
			return {
				ephemeral: `freee と連携するには、10分以内に次のリンクを開き、経費を申請する事業所を選んで許可してください（あなた専用のリンクです。ほかの人に渡さないでください）\n${url}`,
				reply: "リンクをあなたにだけ送りました",
			};
		},
	};
}
