import { googleConnectUrl } from "../../google/link";
import { googleWords } from "../../google/messages";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";

/** What `google_account` does: link the caller's Google account, or tell them how to remove the link. */
export type GoogleAccountOperation = "connect" | "disconnect";

/** The input of `google_account`, as the model sends it. */
export interface GoogleAccountInput {
	operation: GoogleAccountOperation;
}

/** What `google_account` `connect` returns. */
export interface GoogleAccountConnectOutput {
	/**
	 * The sentence with the link, to show to the caller alone: whoever opens the link links their own Google
	 * account to the caller, so it must not reach the thread, nor the model that writes to it.
	 */
	ephemeral: string;
	/** The line to post to the thread. */
	reply: string;
}

/** What `google_account` `disconnect` returns. */
export interface GoogleAccountDisconnectOutput {
	/** The line to post to the thread: where to remove the agent's access, and what stops working. */
	reply: string;
	/** Always `manual`: the person removes the access on Google's side. */
	status: "manual";
}

/** What `google_account` returns, by operation. */
export type GoogleAccountOutput =
	| GoogleAccountConnectOutput
	| GoogleAccountDisconnectOutput;

const OPERATIONS_WITHOUT_ORIGIN: readonly GoogleAccountOperation[] = [
	"disconnect",
];

const OPERATIONS: readonly GoogleAccountOperation[] = ["connect", "disconnect"];

/**
 * Builds the conversation tool `google_account`, which takes the operation as `operation`:
 *
 * - `connect`: a user asks to link their Google account (「Google と連携して」「Gmail と連携して」) so that Gmail, the
 *   calendar, Google Drive materials and tasks are used with their permissions. It shows the caller alone the link
 *   to the OAuth routes (`googleOAuth`), with a note to allow Gmail as well, and needs no GitHub registration: only
 *   a user whose membership was checked reaches the conversation.
 * - `disconnect`: a user asks to unlink their Google account (「Google の連携を外して」「Gmail の連携を外して」). It
 *   returns where on Google's side to remove the agent's access, and that every feature that uses Google stops
 *   working. The kept tokens are left as they are: once the access is removed Google refuses them.
 *
 * Neither operation sends the model to another tool.
 *
 * @param deps `origin` is the Worker's public origin, where the OAuth routes are mounted; when it is `null` the
 *   tool has no `connect` operation.
 * @throws {ToolError} From `run`, when the operation is not one it has, or Google is not set up for `connect`
 *   (final).
 * @feature google_account
 */
export function googleAccountTool(deps: {
	origin: string | null;
}): ConversationTool<GoogleAccountInput, GoogleAccountOutput> {
	const origin = deps.origin;
	const operations = origin === null ? OPERATIONS_WITHOUT_ORIGIN : OPERATIONS;
	return {
		name: "google_account",
		description:
			"Link the user's own Google account (Gmail, Google Calendar, Google Drive, Google Sheets, Google Tasks), or tell them how to unlink it.",
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description:
						origin === null
							? "disconnect: tell the user how to unlink their Google account."
							: "connect: send the user a link with which they link their Google account; disconnect: tell the user how to unlink it.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = googleWords(context.locale);
			const operation = operations.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					words.operationInvalid(
						operations,
						String(JSON.stringify(input.operation)),
					),
				);
			}
			if (operation === "disconnect") {
				return { reply: words.disconnect, status: "manual" };
			}
			if (origin === null) {
				throw new Error(
					"google_account connect is not offered without an origin",
				);
			}
			return connect(origin, context);
		},
	};
}

async function connect(
	origin: string,
	context: ToolContext,
): Promise<GoogleAccountConnectOutput> {
	const url = await googleConnectUrl(
		context.env,
		origin,
		{ ...context.user, name: context.userName },
		context.locale,
	);
	const words = googleWords(context.locale);
	if (url === null) {
		throw new ToolError(words.connectNotConfigured, { final: true });
	}
	return { ephemeral: words.connectLink(url), reply: words.linkSent };
}
