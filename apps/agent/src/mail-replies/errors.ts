/**
 * Why a mailbox could not be read or a draft saved in it, whichever its provider, as far as what to tell the person
 * depends on it.
 *
 * - `notLinked`: the person has not linked a mailbox of the provider.
 * - `readScopeMissing`: the link cannot read mail, or the provider says so.
 * - `composeScopeMissing`: the link cannot save drafts, or the provider says so.
 * - `messageNotFound`: the message (or thread) asked for is not in the mailbox, or its id is malformed.
 * - `unauthorized`: the provider refused the credentials (an access token, an IMAP password).
 * - `rateLimited`, `apiDisabled`: the provider's rate limit, or its API is not enabled for the app.
 * - `unreachable`: the provider could not be reached.
 * - `failed`: the provider failed or answered something that cannot be read.
 */
export type MailboxFailure =
	| "notLinked"
	| "readScopeMissing"
	| "composeScopeMissing"
	| "messageNotFound"
	| "unauthorized"
	| "rateLimited"
	| "apiDisabled"
	| "unreachable"
	| "failed";

/**
 * Raised by a `Mailbox` (./types.ts) when the mailbox could not be read or a draft saved; `kind` says why, the original
 * error is its `cause`. Its message names no mail, so that it can be logged.
 */
export class MailboxError extends Error {
	readonly kind: MailboxFailure;
	/**
	 * How long the provider asked to wait before it is called again, in milliseconds, when it said so with a
	 * `rateLimited` refusal (`Retry-After`); `null` otherwise.
	 */
	readonly retryAfterMs: number | null;

	constructor(
		kind: MailboxFailure,
		message: string,
		options?: ErrorOptions & { retryAfterMs?: number | null },
	) {
		super(message, options);
		this.name = "MailboxError";
		this.kind = kind;
		this.retryAfterMs = options?.retryAfterMs ?? null;
	}
}

// The person has to link again, or grant more, before their mailbox can be used.
const LINK_FAILURES = new Set<MailboxFailure>([
	"notLinked",
	"readScopeMissing",
	"composeScopeMissing",
	"unauthorized",
]);

/** Whether `error` says the mailbox cannot be used for the person until they fix their link to it. */
export function isMailboxLinkFailure(error: unknown): error is MailboxError {
	return error instanceof MailboxError && LINK_FAILURES.has(error.kind);
}
