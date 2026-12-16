import { googleConnectUrl } from "../../google/link";
import { googleWords } from "../../google/messages";
import type { ConversationTool } from "../../types";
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
 * Builds the conversation tool `connect_google`, with which a user asks to link their Google account
 * (「Google と連携して」) so that Google Drive materials are read with their permissions. It needs no GitHub
 * registration: only a user whose membership was checked reaches the conversation.
 *
 * @param deps `origin` is the Worker's public origin, where the OAuth routes (`googleOAuth`) are mounted.
 * @feature connect_google
 */
export function connectGoogleTool(deps: {
	origin: string;
}): ConversationTool<Record<string, never>, ConnectGoogleOutput> {
	return {
		name: "connect_google",
		description: ["Link the user's own Google account."].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const url = await googleConnectUrl(
				context.env,
				deps.origin,
				{ ...context.user, name: context.userName },
				context.locale,
			);
			const words = googleWords(context.locale);
			if (url === null) {
				throw new ToolError(words.connectNotConfigured, { final: true });
			}
			return { ephemeral: words.connectLink(url), reply: words.linkSent };
		},
	};
}
