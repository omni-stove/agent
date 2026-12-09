import { ChatHistoryError } from "../chat-history/types";
import { ChatSearchError } from "../chat-search/types";
import { DocumentWriteError } from "../documents/types";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { QuestionError } from "../questions/errors";
import { ReferenceReadError } from "../references/types";
import { conversationWords } from "./conversation-messages";

/**
 * A tool call that was refused for a reason the user can act on. Thrown from a tool's `run`; its message is a
 * sentence in the thread's language that is returned to the model as is, for it to relay to the thread.
 */
export class ToolError extends Error {
	override readonly name = "ToolError";
}

/**
 * Returns what the model is told about a tool's thrown error: the user-facing reason of a {@link ToolError},
 * {@link QuestionError}, {@link ReferenceReadError}, {@link DocumentWriteError}, {@link ChatSearchError}, {@link ChatHistoryError} or {@link GitHubError}, otherwise
 * `conversationWords(locale).internalToolError`.
 *
 * @param locale The thread's language, which the internal error is told in; the other errors carry their reason
 *   already written in it.
 * @returns `expected` is `false` for the errors that carry no user-facing reason, which the caller logs.
 */
export function toolErrorMessage(
	error: unknown,
	locale: Locale,
): {
	message: string;
	expected: boolean;
} {
	if (error instanceof GitHubError) {
		return { message: error.reason, expected: true };
	}
	if (
		error instanceof ToolError ||
		error instanceof QuestionError ||
		error instanceof ReferenceReadError ||
		error instanceof DocumentWriteError ||
		error instanceof ChatSearchError ||
		error instanceof ChatHistoryError
	) {
		return { message: error.message, expected: true };
	}
	return {
		message: conversationWords(locale).internalToolError,
		expected: false,
	};
}
