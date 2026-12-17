import { grantsCalendarEvents } from "../google/calendar-events";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "../google/credentials";
import type { ChatUser, Env } from "../types";
import type { BookingGoogleGrants } from "./desk";
import type { BookingMailboxes } from "./mailbox";

/**
 * The users' linked Google accounts as the `booking` tool and desk read them: the address `booking`'s `prepare`
 * books with, and the scopes that decide whether a booking's event is added.
 */
export interface BookingGoogleLinks {
	/**
	 * Returns `user`'s linked account and its granted scopes (space-separated), or `null` if they have not linked.
	 *
	 * @throws When the link cannot be read.
	 */
	find(user: ChatUser): Promise<{ googleEmail: string; scopes: string } | null>;
}

/**
 * Returns the {@link BookingGoogleLinks} over D1's `google_links` (`D1GoogleCredentials`), built on the first
 * read. While the Worker's Google secrets are not all set no one can have linked, so every user has none.
 *
 * @param deps As for `googleCredentialsFor`.
 */
export function bookingGoogleLinksFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): BookingGoogleLinks {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	return {
		async find(user) {
			credentials ??= googleCredentialsFor(env, deps);
			const links = await credentials;
			return links === null ? null : links.find(user);
		},
	};
}

/**
 * Returns the {@link BookingGoogleGrants} that tell whether a user has a mailbox (Gmail, Outlook or IMAP) to search
 * for the confirmation mail by `mailboxes`, and whether the booking can be added to their calendar by the scopes of
 * their Google link in `links`: a user without a Google link is granted no calendar.
 */
export function bookingGoogleGrants(
	links: BookingGoogleLinks,
	mailboxes: Pick<BookingMailboxes, "canSearch">,
): BookingGoogleGrants {
	return {
		async grants(user) {
			const [link, mail] = await Promise.all([
				links.find(user),
				mailboxes.canSearch(user),
			]);
			return {
				mail,
				calendar: link !== null && grantsCalendarEvents(link.scopes),
			};
		},
	};
}
