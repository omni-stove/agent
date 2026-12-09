import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import type { CalendarLinks } from "./calendar";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";

/** Gmail's `users.messages` collection of the linked account; `list` is this URL, `get` is `/{id}` under it. */
export const GMAIL_MESSAGES_URL =
	"https://gmail.googleapis.com/gmail/v1/users/me/messages";

/** The narrowest OAuth scope that lets `users.messages.list` search with `q` and `users.messages.get` read a message. */
export const GMAIL_READONLY_SCOPE =
	"https://www.googleapis.com/auth/gmail.readonly";

// gmail.metadata is left out: Google refuses `q` with it, so it cannot search.
const SEARCH_SCOPES = new Set([
	GMAIL_READONLY_SCOPE,
	"https://www.googleapis.com/auth/gmail.modify",
	"https://mail.google.com/",
]);

/** A booking confirmation found in the user's mailbox. */
export interface BookingConfirmation {
	/** Gmail's message id. */
	messageId: string;
	/** The `Subject` header, `""` when the message has none. */
	subject: string;
	/** Gmail's plain-text excerpt of the body (`snippet`), with its HTML entities decoded. */
	excerpt: string;
	/** When Gmail received the message (`internalDate`), in Unix epoch milliseconds. */
	receivedAt: number;
}

/** What to search the mailbox for. */
export interface BookingConfirmationQuery {
	/** The sender: an address (`noreply@example.com`) or a domain (`example.com`). */
	from: string;
	/** Only messages received at or after this time, in Unix epoch milliseconds. */
	after: number;
	/** Words that must all appear in the message, such as the booking number and the venue's name. */
	keywords: string[];
}

/** Raised when the mailbox could not be searched for a reason other than a missing link or scope. */
export class GoogleGmailError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleGmailError";
	}
}

/** `users.messages.list`'s answer, as far as it is read here. */
interface MessageListResponse {
	messages?: { id?: string }[];
}

/** `users.messages.get` with `format=metadata`, as far as it is read here. */
interface MessageResponse {
	id?: string;
	snippet?: string;
	internalDate?: string;
	payload?: { headers?: { name?: string; value?: string }[] };
}

/**
 * Searches the mailbox of the Google account a user linked for the mail that confirms a booking, with Gmail's
 * `users.messages.list` and `users.messages.get` (`format=metadata`, so the full body is never fetched).
 *
 * Needs {@link GMAIL_READONLY_SCOPE} (or a broader Gmail scope that allows search) on the link and the Gmail API
 * enabled on the Google Cloud project.
 */
export class GoogleGmail {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Gmail API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the newest message from `query.from`, received at or after `query.after`, that contains every one
	 * of `query.keywords` (see {@link bookingSearchQuery}).
	 *
	 * @returns `null` when no message matches, when `user` has not linked a Google account, or the link lacks a
	 *   scope that searches mail (also when Google says so though the stored scopes include one).
	 * @throws {GoogleGmailError} When the link or its access token cannot be read, the Gmail API cannot be
	 *   reached, refuses for another reason, or answers something that cannot be read; the original error, if
	 *   any, is its `cause`.
	 * @throws {RangeError} When `query` cannot be searched for (see {@link bookingSearchQuery}).
	 */
	async findBookingConfirmation(
		user: ChatUser,
		query: BookingConfirmationQuery,
	): Promise<BookingConfirmation | null> {
		const q = bookingSearchQuery(query);
		let token: string | null;
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsMailSearch(link.scopes)) {
				return null;
			}
			token = await this.#links.accessToken(user);
		} catch (error) {
			throw new GoogleGmailError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
		// The user unlinked between reading the link and refreshing its token.
		if (token === null) {
			return null;
		}

		const listUrl = new URL(GMAIL_MESSAGES_URL);
		listUrl.searchParams.set("q", q);
		listUrl.searchParams.set("maxResults", "1");
		const list = await this.#get<MessageListResponse>(
			listUrl,
			token,
			"messages.list",
		);
		if (list === null) {
			return null;
		}
		const id = list.messages?.[0]?.id;
		if (id === undefined) {
			return null;
		}

		const getUrl = new URL(`${GMAIL_MESSAGES_URL}/${encodeURIComponent(id)}`);
		getUrl.searchParams.set("format", "metadata");
		getUrl.searchParams.set("metadataHeaders", "Subject");
		const message = await this.#get<MessageResponse>(
			getUrl,
			token,
			"messages.get",
		);
		if (message === null) {
			return null;
		}
		const receivedAt = Number(message.internalDate);
		if (message.internalDate === undefined || !Number.isFinite(receivedAt)) {
			throw new GoogleGmailError(
				`Gmail API messages.get answered an unreadable internalDate: ${message.internalDate}`,
			);
		}
		const subject =
			message.payload?.headers?.find(
				(header) => header.name?.toLowerCase() === "subject",
			)?.value ?? "";
		return {
			messageId: id,
			subject,
			excerpt: decodeEntities(message.snippet ?? ""),
			receivedAt,
		};
	}

	/** GETs `url` and returns its JSON, or `null` when Google says the token lacks the scope. */
	async #get<T>(url: URL, token: string, method: string): Promise<T | null> {
		let response: Response;
		try {
			response = await this.#fetch(url.toString(), {
				method: "GET",
				headers: { Authorization: `Bearer ${token}` },
			});
		} catch (error) {
			throw new GoogleGmailError("Gmail API could not be called", {
				cause: error,
			});
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			const failure = classifyGoogleFailure(response.status, reason);
			if (failure === "insufficientScope") {
				return null;
			}
			throw new GoogleGmailError(
				`Gmail API ${method} failed: ${response.status} ${reason ?? failure}`,
			);
		}
		try {
			const body = (await response.json()) as T | null;
			if (body === null || typeof body !== "object") {
				throw new TypeError(`not an object: ${JSON.stringify(body)}`);
			}
			return body;
		} catch (error) {
			throw new GoogleGmailError(
				`Gmail API ${method} answered without a JSON object`,
				{ cause: error },
			);
		}
	}
}

/**
 * Builds the Gmail search (`q`) for {@link GoogleGmail.findBookingConfirmation}:
 * `from:<from> after:<epoch seconds> "<keyword>" …`. Each keyword is a quoted phrase, so all must appear. Double
 * quotes are dropped from the keywords and `from`, since Gmail's search has no escape for them, and whitespace
 * from `from`, which is an address or a domain.
 *
 * @throws {RangeError} When `from` is empty, `after` is not a finite time, or no keyword is left to search for.
 */
export function bookingSearchQuery(query: BookingConfirmationQuery): string {
	const from = query.from.replace(/["\s]/g, "");
	if (from === "") {
		throw new RangeError("the sender to search mail from is empty");
	}
	if (!Number.isFinite(query.after)) {
		throw new RangeError(`not a time: ${query.after}`);
	}
	const terms = [
		`from:${from}`,
		// Gmail reads a bare number after `after:` as epoch seconds, which avoids its date's time zone.
		`after:${Math.floor(query.after / 1000)}`,
	];
	let keywords = 0;
	for (const keyword of query.keywords) {
		const phrase = keyword.replaceAll('"', "").replace(/\s+/g, " ").trim();
		if (phrase !== "") {
			terms.push(`"${phrase}"`);
			keywords += 1;
		}
	}
	if (keywords === 0) {
		throw new RangeError("no keyword to search the mail for");
	}
	return terms.join(" ");
}

/**
 * Returns the {@link GoogleGmail} over the users' links in D1 (`D1GoogleCredentials`), built on the first read.
 * While the Worker's Google secrets are not all set no one can have linked, so every search is `null`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Gmail API.
 */
export function googleGmailFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleGmail {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	// Built lazily so that a malformed GOOGLE_TOKEN_KEY fails only the search, as a GoogleGmailError.
	const built = () => {
		credentials ??= googleCredentialsFor(env, deps);
		return credentials;
	};
	return new GoogleGmail({
		links: {
			async find(user) {
				const links = await built();
				return links === null ? null : links.find(user);
			},
			async accessToken(user) {
				const links = await built();
				return links === null ? null : links.accessToken(user);
			},
		},
		fetch: deps.fetch,
	});
}

/** Whether the space-separated `scopes` of a Google link include one that searches mail. */
export function grantsMailSearch(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => SEARCH_SCOPES.has(scope));
}

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

/**
 * Returns `text` with its HTML character references (`&#39;`, `&#x3042;`, `&amp;`…) decoded, for Gmail's snippet,
 * which is HTML-escaped even for plain-text mail, and for the text of an HTML body. Unknown named references are
 * left as they are.
 */
export function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,
		(entity, name: string) => {
			if (name.startsWith("#")) {
				const code =
					name[1] === "x" || name[1] === "X"
						? Number.parseInt(name.slice(2), 16)
						: Number.parseInt(name.slice(1), 10);
				return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
			}
			return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
		},
	);
}
