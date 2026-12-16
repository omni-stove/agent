import { freeeConnectUrl } from "../../freee/link";
import { freeeWords } from "../../freee/messages";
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
 * @feature connect_freee
 */
export function connectFreeeTool(deps: {
	origin: string;
}): ConversationTool<Record<string, never>, ConnectFreeeOutput> {
	return {
		name: "connect_freee",
		description: ["Link the user's own freee account."].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const url = await freeeConnectUrl(
				context.env,
				deps.origin,
				{ ...context.user, name: context.userName },
				context.locale,
			);
			const words = freeeWords(context.locale);
			if (url === null) {
				throw new ToolError(words.notConfigured, { final: true });
			}
			return { ephemeral: words.connectLink(url), reply: words.linkSent };
		},
	};
}
