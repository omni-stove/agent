import type { Locale } from "../../i18n/locale";
import { ToolError, toolErrorMessage } from "../errors";
import { requestWords } from "./request-messages";

/**
 * Runs the writes of a tool one after another and remembers which finished, so that a failure part-way can tell
 * the user how far it got.
 *
 * Create one per tool call, run each write through {@link run}, and turn a thrown error into the reply with
 * {@link failed}.
 */
export class Steps {
	readonly #done: string[] = [];
	readonly #locale: Locale;

	/** @param locale The thread's language, which the steps and the failure are written in. */
	constructor(locale: Locale) {
		this.#locale = locale;
	}

	/**
	 * Runs `action` and, once it succeeds, records `done` (what it did, in the thread's language: 「親 Issue に
	 * コメントした」). A thrown error is passed on as is.
	 */
	async run<T>(done: string, action: () => Promise<T>): Promise<T> {
		const result = await action();
		this.#done.push(done);
		return result;
	}

	/**
	 * Builds the `final` {@link ToolError} for `error`, thrown by a step: `heading`, what finished (or that nothing
	 * did), why the step failed, and `next` (where the request is left and what to do).
	 *
	 * An error without a user-facing reason (a bug, D1 failing) is logged with `heading` and reported as an
	 * internal error.
	 */
	failed(error: unknown, heading: string, next: string): ToolError {
		const { message, expected } = toolErrorMessage(error, this.#locale);
		if (!expected) {
			console.error(heading, error);
		}
		const words = requestWords(this.#locale);
		const done =
			this.#done.length === 0 ? words.nothingDone : words.done(this.#done);
		return new ToolError(words.stepsFailed(heading, done, message, next), {
			final: true,
		});
	}
}
