import { ChatHistoryError } from "../chat-history/types";
import { ChatSearchError } from "../chat-search/types";
import { DocumentWriteError } from "../documents/types";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { QuestionError } from "../questions/errors";
import { ReferenceReadError } from "../references/types";
import type { Refusal } from "../users/access";
import { conversationWords } from "./conversation-messages";

/**
 * A tool call that was refused for a reason the user can act on. Thrown from a tool's `run`; its message is a
 * sentence in the thread's language.
 *
 * Pass `{ final: true }` when calling the tool again with another input cannot change the outcome (no permission,
 * no registration or link, the target is not found, an outside service refused, a limit is reached): the
 * conversation then posts the message to the thread as is instead of handing it to the model to relay. Leave it
 * out when the model can fix the call itself (a wrong number, a missing field), so that it calls again or asks.
 */
export class ToolError extends Error {
	override readonly name = "ToolError";
	readonly final: boolean;

	constructor(message: string, options?: ErrorOptions & { final?: boolean }) {
		super(message, options);
		this.final = options?.final === true;
	}
}

/**
 * Builds the {@link ToolError} a tool throws for an operation's {@link Refusal}: `final` unless the refusal is of
 * how the input is written, which the model can fix by calling again.
 *
 * @example
 *   if (!outcome.ok) throw refusalError(outcome);
 */
export function refusalError(refusal: Refusal): ToolError {
	return new ToolError(refusal.reason, { final: refusal.input !== true });
}

/**
 * Returns what a tool's thrown error tells: the user-facing reason of a {@link ToolError},
 * {@link QuestionError}, {@link ReferenceReadError}, {@link DocumentWriteError}, {@link ChatSearchError},
 * {@link ChatHistoryError} or {@link GitHubError}, otherwise `conversationWords(locale).internalToolError`.
 *
 * @param locale The thread's language, which the internal error is told in; the other errors carry their reason
 *   already written in it.
 * @returns `expected` is `false` for the errors that carry no user-facing reason, which the caller logs. `final`
 *   is `true` when calling again with another input would fail the same way, so the reason is to be posted to the
 *   thread as is: a {@link ToolError} made with `final`, and every other error but a {@link QuestionError}, whose
 *   reason (an option ID that does not exist, a question already answered) the model can fix by itself.
 */
export function toolErrorMessage(
	error: unknown,
	locale: Locale,
): {
	message: string;
	expected: boolean;
	final: boolean;
} {
	if (error instanceof GitHubError) {
		return { message: error.reason, expected: true, final: true };
	}
	if (error instanceof ToolError) {
		return { message: error.message, expected: true, final: error.final };
	}
	if (error instanceof QuestionError) {
		return { message: error.message, expected: true, final: false };
	}
	if (
		error instanceof ReferenceReadError ||
		error instanceof DocumentWriteError ||
		error instanceof ChatSearchError ||
		error instanceof ChatHistoryError
	) {
		return { message: error.message, expected: true, final: true };
	}
	return {
		message: conversationWords(locale).internalToolError,
		expected: false,
		final: true,
	};
}
