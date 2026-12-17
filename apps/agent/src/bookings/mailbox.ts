import {
	type BookingConfirmation,
	type BookingConfirmationQuery,
	bookingSearchQuery,
	type GoogleGmail,
	grantsMailSearch,
} from "../google/gmail";
import { MailboxError } from "../mail-replies/errors";
import {
	availableMailboxes,
	grantsOutlookRead,
	type MailboxLinks,
} from "../mail-replies/mailboxes";
import type {
	Mailboxes,
	MailProvider,
	MailSearchResult,
} from "../mail-replies/types";
import type { ChatUser } from "../types";
import type { BookingMailbox } from "./desk";

/** A booking confirmation found in one of the user's mailboxes, with the mailbox it was found in. */
export type BookingMailConfirmation = BookingConfirmation & {
	provider: MailProvider;
};

/**
 * The requester's mailboxes, as the booking desk searches them for a booking's confirmation mail, and as the desk's
 * grants tell whether there is any to search.
 */
export interface BookingMailboxes extends BookingMailbox {
	/**
	 * Returns the newest mail from `query.from`, received at or after `query.after`, that contains all of
	 * `query.keywords`, of all of `user`'s mailboxes that can be searched ({@link searchableBookingMailboxes}); `null`
	 * when none has one, or `user` has no such mailbox.
	 *
	 * @throws {RangeError} When `query` cannot be searched for (see `bookingSearchQuery`).
	 * @throws When no mailbox had one and a mailbox could not be searched; the errors are logged.
	 */
	findBookingConfirmation(
		user: ChatUser,
		query: BookingConfirmationQuery,
	): Promise<BookingMailConfirmation | null>;
	/**
	 * Whether `user` has a mailbox that can be searched for the confirmation mail.
	 *
	 * @throws When the links of their Outlook or IMAP mailbox cannot be read.
	 */
	canSearch(user: ChatUser): Promise<boolean>;
}

/** What {@link bookingMailboxesOver} searches with. */
export interface BookingMailboxesDeps {
	/** The people's mailbox links, which tell what mailboxes a person has. */
	links: MailboxLinks;
	/** The Outlook and IMAP mailboxes, searched with `Mailbox.find`. */
	mailboxes: Mailboxes;
	/** Gmail, searched with `bookingSearchQuery` as before the other mailboxes could be linked. */
	gmail: Pick<GoogleGmail, "findBookingConfirmation">;
	/** Unix epoch milliseconds, from which `Mailbox.find`'s days are counted back; defaults to `Date.now`. */
	now?: () => number;
}

const DAY_MS = 86_400_000;

// Gmail's `snippet` is about this long; Outlook and IMAP give the whole body, which the excerpt is cut to match.
const EXCERPT_LENGTH = 200;

/**
 * Returns the mailboxes of `user` that can be searched for a booking's confirmation mail, in the order of
 * `MAIL_PROVIDERS`: those of `availableMailboxes`, but Gmail only with a scope that lets it search (`gmail.metadata`
 * cannot) and Outlook only with a scope that reads mail.
 *
 * @throws When the links of their Outlook or IMAP mailbox cannot be read.
 */
export async function searchableBookingMailboxes(
	links: MailboxLinks,
	user: ChatUser,
): Promise<MailProvider[]> {
	// Remembered so that the scopes are read once, both to list the mailboxes and to check them here.
	let google:
		| Promise<{ googleEmail: string; scopes: string } | null>
		| undefined;
	let microsoft: Promise<string | null> | undefined;
	const accounts = links.accounts;
	const remembering: MailboxLinks = {
		google: { find: (asked) => (google ??= links.google.find(asked)) },
		...(accounts === undefined
			? {}
			: {
					accounts: {
						microsoftScopes: (asked) =>
							(microsoft ??= accounts.microsoftScopes(asked)),
						hasImapAccount: (asked) => accounts.hasImapAccount(asked),
					},
				}),
	};
	const available = await availableMailboxes(remembering, user);
	const searchable: MailProvider[] = [];
	for (const provider of available) {
		if (provider === "gmail") {
			const link = (await google) ?? null;
			if (link === null || !grantsMailSearch(link.scopes)) {
				continue;
			}
		}
		if (provider === "outlook") {
			const scopes = (await microsoft) ?? null;
			if (scopes === null || !grantsOutlookRead(scopes)) {
				continue;
			}
		}
		searchable.push(provider);
	}
	return searchable;
}

/**
 * Returns the {@link BookingMailboxes} over `deps`: Gmail is searched as `GoogleGmail` does, Outlook and IMAP with
 * `Mailbox.find` by the sender, the keywords (in the subject or the body) and the days since `query.after`, of which
 * only the mail received at or after `query.after` is taken. When several mailboxes have one, the newest is returned.
 */
export function bookingMailboxesOver(
	deps: BookingMailboxesDeps,
): BookingMailboxes {
	const now = deps.now ?? Date.now;

	const findIn = async (
		provider: MailProvider,
		user: ChatUser,
		query: BookingConfirmationQuery,
	): Promise<BookingConfirmation | null> => {
		if (provider === "gmail") {
			return deps.gmail.findBookingConfirmation(user, query);
		}
		let found: MailSearchResult[];
		try {
			found = await deps.mailboxes(provider).find(user, {
				criteria: { from: [query.from.replace(/["\s]/g, "")] },
				words: query.keywords.join(" "),
				days: Math.max(1, Math.ceil((now() - query.after) / DAY_MS)),
			});
		} catch (error) {
			// As GoogleGmail does for Gmail: a link gone or narrowed since it was listed finds nothing.
			if (
				error instanceof MailboxError &&
				(error.kind === "notLinked" || error.kind === "readScopeMissing")
			) {
				return null;
			}
			throw error;
		}
		const newest = found
			.filter((message) => message.receivedAt >= query.after)
			.reduce<MailSearchResult | null>(
				(best, message) =>
					best === null || message.receivedAt > best.receivedAt
						? message
						: best,
				null,
			);
		return newest === null
			? null
			: {
					messageId: newest.id,
					subject: newest.subject,
					excerpt: excerptOf(newest.body),
					receivedAt: newest.receivedAt,
				};
	};

	return {
		async findBookingConfirmation(user, query) {
			// Checked before the mailboxes are listed, so that a query is refused alike whichever mailboxes there are.
			bookingSearchQuery(query);
			const providers = await searchableBookingMailboxes(deps.links, user);
			const settled = await Promise.allSettled(
				providers.map((provider) => findIn(provider, user, query)),
			);
			let newest: BookingMailConfirmation | null = null;
			const errors: unknown[] = [];
			for (const [index, result] of settled.entries()) {
				const provider = providers[index];
				if (result.status === "rejected") {
					console.error(
						`searching ${provider} of ${user.platform}:${user.userId} for a booking confirmation failed`,
						result.reason,
					);
					errors.push(result.reason);
					continue;
				}
				const found = result.value;
				if (
					found !== null &&
					(newest === null || found.receivedAt > newest.receivedAt)
				) {
					newest = { ...found, provider };
				}
			}
			if (newest === null && errors.length > 0) {
				throw new AggregateError(
					errors,
					`no mailbox of ${user.platform}:${user.userId} could be searched for a booking confirmation`,
				);
			}
			return newest;
		},
		async canSearch(user) {
			const providers = await searchableBookingMailboxes(deps.links, user);
			return providers.length > 0;
		},
	};
}

function excerptOf(body: string): string {
	const text = body.replace(/\s+/g, " ").trim();
	return text.length <= EXCERPT_LENGTH
		? text
		: `${text.slice(0, EXCERPT_LENGTH)}…`;
}
