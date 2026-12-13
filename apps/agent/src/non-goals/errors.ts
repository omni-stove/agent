/**
 * A non-goal that cannot be added to a repo's `docs/design-decisions.md` as given (a heading or line not in the
 * expected form, or an issue number that is not one), with a message in the thread's language that can be
 * returned to the conversation model as is. Nothing has been written to GitHub when it is thrown.
 */
export class NonGoalError extends Error {
	override readonly name = "NonGoalError";
}
