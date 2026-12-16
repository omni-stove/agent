import type { ErrandSite } from "@agent/errand-contract";
import { formatStartsAt } from "../../bookings/card";
import { isRequester } from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import type {
	BookingRecord,
	BookingStatus,
	BookingStore,
} from "../../bookings/store";
import type { Locale } from "../../i18n/locale";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";

const SITES: readonly { host: RegExp; site: ErrandSite }[] = [
	{ host: /(^|\.)tablecheck\.com$/, site: "tablecheck" },
];

/** The part of the turn's `ToolContext` the `booking` tool's operations read. */
export type BookingContext = Pick<ToolContext, "user" | "locale">;

/**
 * What the `booking` tool's `submit_code` (`awaiting_code`) and `cancel` (`cancellable`) look for among the
 * requester's bookings when the model named none (`pickBooking`).
 */
export type BookingPickTarget = "awaiting_code" | "cancellable";

/**
 * Returns `value` trimmed.
 *
 * @param label What `value` is, in `locale` (one of `bookingWords(locale).labels`), for the refusal.
 * @throws {ToolError} Naming `label` when `value` is not a string or is blank.
 */
export function requireText(
	value: unknown,
	label: string,
	locale: Locale,
): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		throw new ToolError(bookingWords(locale).empty(label));
	}
	return text;
}

/**
 * Returns the party size the model sent.
 *
 * @throws {ToolError} In `locale`, when it is not an integer of 1 or more.
 */
export function requirePartySize(value: unknown, locale: Locale): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new ToolError(bookingWords(locale).partySizeInvalid);
	}
	return value;
}

/**
 * Returns the venue's page on a booking site the model sent, as an `http(s)` URL.
 *
 * @throws {ToolError} In `locale`, when it is not one.
 */
export function requireStoreUrl(value: unknown, locale: Locale): URL {
	const words = bookingWords(locale);
	const text = requireText(value, words.labels.storeUrl, locale);
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		throw new ToolError(words.notAStoreUrl(text));
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new ToolError(words.notAStoreUrl(text));
	}
	return url;
}

/**
 * Returns the booking site errand can operate at `url`, or `null` when it has no site adapter for it. TableCheck is the
 * only one so far.
 *
 * @feature booking
 */
export function bookingSite(url: URL): ErrandSite | null {
	const host = url.hostname.toLowerCase();
	return SITES.find((entry) => entry.host.test(host))?.site ?? null;
}

/**
 * Describes a booking in one line for the model and the thread, in `locale`: e.g. 「bk-1: 鮨 さとう
 * 2026-12-24（木）19:30 2名」 or "bk-1: 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people".
 */
export function describeBooking(
	booking: BookingRecord,
	locale: Locale,
): string {
	const words = bookingWords(locale);
	return words.describeBooking(
		booking.bookingId,
		booking.venue,
		formatStartsAt(booking.details.startsAt, locale),
		words.partySize(booking.details.partySize),
	);
}

/**
 * Picks the booking an operation of the `booking` tool acts on: `bookingId` when the model named one, otherwise
 * `user`'s only booking in
 * one of `statuses`.
 *
 * @param what What the bookings in `statuses` are, for the refusal.
 * @param locale The thread's language, which the refusals are in.
 * @returns The booking; a named booking is returned whatever its status and requester, for the caller to judge.
 * @throws {ToolError} When the named booking is not in the thread or `user` has no such booking (`final`, posted
 *   as is), or `user` has more than one, which the error lists for the model to ask which.
 */
export function pickBooking(
	store: Pick<BookingStore, "find" | "inStatus">,
	user: ChatUser,
	bookingId: unknown,
	statuses: readonly BookingStatus[],
	what: BookingPickTarget,
	locale: Locale,
): BookingRecord {
	const words = bookingWords(locale);
	if (typeof bookingId === "string" && bookingId.trim() !== "") {
		const named = store.find(bookingId.trim());
		if (named === null) {
			throw new ToolError(words.namedNotInThread(bookingId.trim()), {
				final: true,
			});
		}
		return named;
	}
	const mine = store
		.inStatus(statuses)
		.filter((booking) => isRequester(booking, user));
	const [only] = mine;
	if (only === undefined) {
		throw new ToolError(words.noneOfMine(words.pickTargets[what]), {
			final: true,
		});
	}
	if (mine.length > 1) {
		throw new ToolError(
			words.manyOfMine(
				words.pickTargets[what],
				mine.length,
				mine.map((booking) => describeBooking(booking, locale)).join("\n"),
			),
		);
	}
	return only;
}
