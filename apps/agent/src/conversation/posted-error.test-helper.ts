import { toolErrorMessage } from "./errors";

/**
 * Tells what the conversation does with an error a tool threw (see `toolErrorMessage`), for the tests of the
 * tools' refusals.
 *
 * @returns The reason as it is posted to the thread as is, or `null` when it is handed back to the model to fix
 *   the input.
 * @throws {Error} When `error` carries no user-facing reason, so that the test fails.
 * @example
 *   expect(postedReason(error)).toBe(words.nothingToCancel);
 */
export function postedReason(error: unknown): string | null {
	const { message, expected, final } = toolErrorMessage(error, "ja");
	if (!expected) {
		throw new Error("the tool threw an error with no reason for the user", {
			cause: error,
		});
	}
	return final ? message : null;
}

/**
 * Awaits a tool's call that is to be refused and returns {@link postedReason} of what it threw.
 *
 * @throws {Error} When the call resolves, so that the test fails.
 * @example
 *   expect(await postedRejection(cancel.run({}, context()))).toBe(words.nothingToCancel);
 */
export async function postedRejection(
	run: Promise<unknown>,
): Promise<string | null> {
	const error = await run.then(
		() => {
			throw new Error("expected the call to be refused");
		},
		(thrown: unknown) => thrown,
	);
	return postedReason(error);
}
