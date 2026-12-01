import type { ErrandSite } from "@agent/errand-contract";
import { formatStartsAt } from "../../bookings/card";
import { isRequester } from "../../bookings/desk";
import type {
	BookingRecord,
	BookingStatus,
	BookingStore,
} from "../../bookings/store";
import type { ChatUser, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

// Hosts of the sites errand has a site adapter for, by `ErrandSite`.
const SITES: readonly { host: RegExp; site: ErrandSite }[] = [
	{ host: /(^|\.)tablecheck\.com$/, site: "tablecheck" },
];

/** Refuses with a {@link ToolError} unless `user` is registered. */
export async function requireRegistered(
	users: UserRegistry,
	user: ChatUser,
): Promise<void> {
	const actor = await checkRegistered(users, user);
	if (!actor.ok) {
		throw new ToolError(actor.reason);
	}
}

/**
 * Returns `value` trimmed.
 *
 * @throws {ToolError} Naming `label` when `value` is not a string or is blank.
 */
export function requireText(value: unknown, label: string): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		throw new ToolError(`${label}が空です`);
	}
	return text;
}

/**
 * Returns the party size the model sent.
 *
 * @throws {ToolError} When it is not an integer of 1 or more.
 */
export function requirePartySize(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new ToolError("人数は 1 以上の整数で指定してください");
	}
	return value;
}

/**
 * Returns the venue's page on a booking site the model sent, as an `http(s)` URL.
 *
 * @throws {ToolError} When it is not one.
 */
export function requireStoreUrl(value: unknown): URL {
	const text = requireText(value, "店の予約ページの URL");
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		throw new ToolError(`店の予約ページの URL として読めません: ${text}`);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new ToolError(`店の予約ページの URL として読めません: ${text}`);
	}
	return url;
}

/** Returns the booking site errand can operate at `url`, or `null` when it has no site adapter for it. */
export function bookingSite(url: URL): ErrandSite | null {
	const host = url.hostname.toLowerCase();
	return SITES.find((entry) => entry.host.test(host))?.site ?? null;
}

/** Each booking status in words, for refusals that say where a booking stands. */
export const BOOKING_STATUS_TEXT: Record<BookingStatus, string> = {
	awaiting_approval: "カードの承認を待っています",
	confirming: "予約サイトで確定している最中です",
	cancelling: "取り消している最中です",
	awaiting_code: "確認コードを待っています",
	booked: "予約が確定しています",
	handed_off: "予約ページでの手続きを人に引き継いでいます",
	failed: "予約できずに終わっています",
	cancelled: "取り消し済みです",
	replaced: "条件が変わり、別の予約に置き換わっています",
};

/** Describes a booking in one line for the model and the thread, e.g. 「bk-1: 鮨 さとう 2026-12-24（木）19:30 2名」. */
export function describeBooking(booking: BookingRecord): string {
	return `${booking.bookingId}: ${booking.venue} ${formatStartsAt(booking.details.startsAt)} ${booking.details.partySize}名`;
}

/**
 * Picks the booking a tool acts on: `bookingId` when the model named one, otherwise `user`'s only booking in
 * one of `statuses`.
 *
 * @param what What the bookings in `statuses` are, for the refusal (e.g. 「確認コードを待っている予約」).
 * @returns The booking; a named booking is returned whatever its status and requester, for the caller to judge.
 * @throws {ToolError} When the named booking is not in the thread, `user` has no such booking, or has more than
 *   one, which the error lists for the model to ask which.
 */
export function pickBooking(
	store: Pick<BookingStore, "find" | "inStatus">,
	user: ChatUser,
	bookingId: unknown,
	statuses: readonly BookingStatus[],
	what: string,
): BookingRecord {
	if (typeof bookingId === "string" && bookingId.trim() !== "") {
		const named = store.find(bookingId.trim());
		if (named === null) {
			throw new ToolError(
				`予約 ${bookingId.trim()} はこのスレッドにありません`,
			);
		}
		return named;
	}
	const mine = store
		.inStatus(statuses)
		.filter((booking) => isRequester(booking, user));
	const [only] = mine;
	if (only === undefined) {
		throw new ToolError(`このスレッドにあなたの${what}はありません`);
	}
	if (mine.length > 1) {
		throw new ToolError(
			`あなたの${what}が ${mine.length} 件あります。どれか確かめて booking_id を指定してください:\n${mine.map(describeBooking).join("\n")}`,
		);
	}
	return only;
}
