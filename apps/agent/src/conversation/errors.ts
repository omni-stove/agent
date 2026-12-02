import { ChatSearchError } from "../chat-search/types";
import { DocumentWriteError } from "../documents/types";
import { GitHubError } from "../github/errors";
import { QuestionError } from "../questions/errors";
import { ReferenceReadError } from "../references/types";

/**
 * A tool call that was refused for a reason the user can act on. Thrown from a tool's `run`; its message is a
 * Japanese sentence that is returned to the model as is, for it to relay to the thread.
 */
export class ToolError extends Error {
	override readonly name = "ToolError";
}

/** The message the model gets for a tool that failed for a reason not meant for users (a bug, D1 down). */
export const INTERNAL_TOOL_ERROR =
	"agent の内部でエラーが起きたため、この操作はできませんでした。しばらくしてからやり直してください";

/**
 * Returns what the model is told about a tool's thrown error: the user-facing reason of a {@link ToolError},
 * {@link QuestionError}, {@link ReferenceReadError}, {@link DocumentWriteError}, {@link ChatSearchError} or {@link GitHubError}, otherwise
 * {@link INTERNAL_TOOL_ERROR}.
 *
 * @returns `expected` is `false` for the errors that carry no user-facing reason, which the caller logs.
 */
export function toolErrorMessage(error: unknown): {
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
		error instanceof ChatSearchError
	) {
		return { message: error.message, expected: true };
	}
	return { message: INTERNAL_TOOL_ERROR, expected: false };
}
