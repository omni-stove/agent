import { ToolError, toolErrorMessage } from "../errors";

/**
 * Runs the writes of a tool one after another and remembers which finished, so that a failure part-way can tell
 * the user how far it got.
 *
 * Create one per tool call, run each write through {@link run}, and turn a thrown error into the reply with
 * {@link failed}.
 */
export class Steps {
	readonly #done: string[] = [];

	/**
	 * Runs `action` and, once it succeeds, records `done` (what it did, in Japanese: 「親 Issue にコメントした」).
	 * A thrown error is passed on as is.
	 */
	async run<T>(done: string, action: () => Promise<T>): Promise<T> {
		const result = await action();
		this.#done.push(done);
		return result;
	}

	/**
	 * Builds the {@link ToolError} for `error`, thrown by a step: `heading`, what finished (or that nothing did),
	 * why the step failed, and `next` (where the request is left and what to do).
	 *
	 * An error without a user-facing reason (a bug, D1 failing) is logged with `heading` and reported as an
	 * internal error.
	 */
	failed(error: unknown, heading: string, next: string): ToolError {
		const { message, expected } = toolErrorMessage(error);
		if (!expected) {
			console.error(heading, error);
		}
		const done =
			this.#done.length === 0
				? "済んだ操作はありません"
				: `済んだ操作: ${this.#done.join("、")}`;
		return new ToolError(
			`${heading}。${done}。失敗した理由: ${message}。${next}`,
		);
	}
}
