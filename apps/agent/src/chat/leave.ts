// Matched whole rather than left to the model, so that leaving works the same way every time and costs no turn,
// and so that a post merely containing the word in a busy channel does not end the subscription.
const LEAVE_WORDS: ReadonlySet<string> = new Set(["leave", "退出"]);

const TRAILING_PUNCTUATION = /[。．.!！]+$/u;

/**
 * Tells whether a post that mentions the agent is the leave command: after its leading mention is taken off,
 * nothing but `leave` or `退出` (in any case, with trailing `。` `.` `!` allowed).
 *
 * `ChatIngress` uses it to stop following a thread on request, e.g. a Discord voice channel's chat, which the
 * adapter cannot start a thread in and so is followed whole once the agent is mentioned.
 *
 * @param text The post's text with its leading mention already taken off (`stripLeadingMention`).
 * @returns `true` if the post asks the agent to leave.
 */
export function isLeaveCommand(text: string): boolean {
	return LEAVE_WORDS.has(
		text.trim().replace(TRAILING_PUNCTUATION, "").toLowerCase(),
	);
}
