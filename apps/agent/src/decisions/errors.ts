/**
 * A `needs_decision` ask or an answer to it that cannot be recorded, with a Japanese message that can be shown
 * to the user (or returned to the conversation model) as is.
 */
export class DecisionError extends Error {
	override readonly name = "DecisionError";
}
