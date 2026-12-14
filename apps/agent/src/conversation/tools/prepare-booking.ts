import type {
	BookingDetails,
	ErrandService,
	PrepareBookingResult,
} from "@agent/errand-contract";
import type { BookingPost } from "../../bookings/card";
import type { BookingScreenshots } from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import type { BookingStore } from "../../bookings/store";
import type { Locale } from "../../i18n/locale";
import type { ChatUser, ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	requirePartySize,
	requireStoreUrl,
	requireText,
} from "./booking-input";

/** The input of `prepare_booking`, as the model sends it. */
export interface PrepareBookingInput {
	venue: string;
	store_url: string;
	/** ISO 8601 with the venue's offset, e.g. `2026-12-24T19:30:00+09:00`. */
	starts_at: string;
	party_size: number;
	name: string;
	phone: string;
	/** Omitted to use the address of the Google account the requester linked. */
	email?: string;
	requests?: string | null;
}

/**
 * What `prepare_booking` returns to the model.
 *
 * - `awaiting_approval`: errand filled in the booking page and stopped before its final button. `posts` carries
 *   the approval card, which the conversation posts after the model's text and keeps from the model; nothing is
 *   booked until the requester presses 「予約する」 on it.
 * - `slot_changed`: the slot was not free; nothing was kept. `alternatives` are the slots free on the same day.
 * - `handed_off`: errand cannot fill in the page (also for a site it has no adapter for); the booking is recorded
 *   as handed off and its card, with why and the booking page's link, is in `posts`. `reply` is to be posted as
 *   is.
 */
export type PrepareBookingOutput =
	| {
			status: "awaiting_approval";
			booking_id: string;
			/** What the model is to tell the thread about the card. */
			reply: string;
			posts: BookingPost[];
	  }
	| {
			status: "slot_changed";
			change: string;
			alternatives: { starts_at: string; seat_type: string | null }[];
	  }
	| {
			status: "handed_off";
			reply: string;
			url: string;
			posts: BookingPost[];
	  };

/** The Google accounts users linked, as `D1GoogleCredentials` (src/google/credentials.ts) finds them. */
export interface LinkedGoogleAccounts {
	/** Returns `user`'s linked account, or `null` if they have not linked one. */
	find(user: ChatUser): Promise<{ googleEmail: string } | null>;
}

const STARTS_AT =
	/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9()\- ]+$/;

/**
 * Builds the conversation tool `prepare_booking`, with which a user has errand fill in a venue's
 * booking page with `BookingDetails` and stop before the site's final button. The booking is recorded in the
 * thread awaiting approval, and its card is returned in `posts`; it is booked only when the requester presses
 * 「予約する」 on that card (`BookingDesk.press`), never by this tool nor by the model.
 *
 * The email defaults to the address of the Google account the requester linked. A slot that was not free is
 * dropped from errand and returned with the free alternatives, for the model to ask the requester again.
 *
 * @param deps `errand` is the errand Worker's Service Binding; `store` the thread's bookings; `screenshots` keeps
 *   the booking page's screenshot for the card; `googleAccounts` the users' Google links; `now` (Unix epoch
 *   milliseconds) defaults to `Date.now`; `newId` names a handoff errand kept no booking for, defaulting to
 *   `crypto.randomUUID`.
 */
export function prepareBookingTool(deps: {
	errand: Pick<ErrandService, "prepareBooking" | "cancelBooking">;
	store: Pick<BookingStore, "create" | "recordHandoff">;
	screenshots: BookingScreenshots;
	googleAccounts: LinkedGoogleAccounts;
	now?: () => number;
	newId?: () => string;
}): ConversationTool<PrepareBookingInput, PrepareBookingOutput> {
	const now = deps.now ?? Date.now;
	const newId = deps.newId ?? (() => crypto.randomUUID());
	return {
		name: "prepare_booking",
		description: [
			"Prepare a restaurant booking and post a card for the user who asked to approve it. Only pressing 「予約する」",
			"on the card books; when the user approves in words, tell them to press it.",
			"Prefer a slot from search_booking_slots. When `status` is `slot_changed`, offer `alternatives` and call",
			"again with the one chosen.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				venue: {
					type: "string",
				},
				store_url: {
					type: "string",
					description: "The venue's page on the booking site.",
				},
				starts_at: {
					type: "string",
					description:
						"When the visit starts, ISO 8601 with the venue's UTC offset.",
				},
				party_size: {
					type: "integer",
					minimum: 1,
				},
				name: {
					type: "string",
					description:
						"Family name and given name, separated by a space (山田 太郎).",
				},
				phone: {
					type: "string",
				},
				email: {
					type: "string",
					description:
						"The email address to book with. Omit when the user gives none.",
				},
				requests: {
					type: ["string", "null"],
					description: "The user's requests to the venue; null when none.",
				},
			},
			required: [
				"venue",
				"store_url",
				"starts_at",
				"party_size",
				"name",
				"phone",
			],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const words = bookingWords(locale);
			const venue = requireText(input.venue, words.labels.venue, locale);
			const storeUrl = requireStoreUrl(input.store_url, locale).toString();
			const startsAt = requireStartsAt(input.starts_at, now(), locale);
			const partySize = requirePartySize(input.party_size, locale);
			const name = requireSplitName(input.name, locale);
			const phone = requirePhone(input.phone, locale);
			const requests =
				typeof input.requests === "string" && input.requests.trim() !== ""
					? input.requests.trim()
					: null;
			const email = await bookingEmail(
				deps.googleAccounts,
				context.user,
				input.email,
				locale,
			);
			const details: BookingDetails = {
				storeUrl,
				startsAt,
				partySize,
				name,
				phone,
				email,
				requests,
			};
			let result: PrepareBookingResult;
			try {
				result = await deps.errand.prepareBooking(details, locale);
			} catch (error) {
				console.error(`preparing a booking at ${storeUrl} failed`, error);
				throw new ToolError(words.prepareUnreachable, { final: true });
			}
			switch (result.kind) {
				case "ok": {
					const id = result.booking.id;
					const booking = deps.store.create({
						bookingId: id,
						requestedBy: context.user,
						venue,
						details: result.booking.details,
						screenshotUrl: await keepScreenshot(
							deps.screenshots,
							id,
							result.screenshot,
						),
					});
					return {
						status: "awaiting_approval",
						booking_id: id,
						reply: words.prepared,
						posts: [{ kind: "booking", booking }],
					};
				}
				case "slot_changed":
					await dropQuietly(deps.errand, result.booking.id, locale);
					return {
						status: "slot_changed",
						change: result.change,
						alternatives: result.alternatives.map((slot) => ({
							starts_at: slot.startsAt,
							seat_type: slot.seatType,
						})),
					};
				case "handoff": {
					// errand hands an unsupported site over before it opens a page, so there may be no booking
					// of its own to record the card under.
					const id = result.booking?.id ?? `handoff-${newId()}`;
					const booking = deps.store.recordHandoff({
						bookingId: id,
						requestedBy: context.user,
						venue,
						details: result.booking?.details ?? details,
						screenshotUrl:
							result.screenshot === null
								? null
								: await keepScreenshot(deps.screenshots, id, result.screenshot),
						handoffReason: result.reason,
						url: result.url,
						reason: result.booking?.reason ?? null,
					});
					return {
						status: "handed_off",
						reply: words.preparedHandedOff(
							words.handoffReason[result.reason],
							result.url,
						),
						url: result.url,
						posts: [{ kind: "booking", booking }],
					};
				}
				case "failed":
					throw new ToolError(words.prepareFailed(result.reason), {
						final: true,
					});
			}
		},
	};
}

async function bookingEmail(
	accounts: LinkedGoogleAccounts,
	user: ChatUser,
	given: unknown,
	locale: Locale,
): Promise<string> {
	const words = bookingWords(locale);
	if (typeof given === "string" && given.trim() !== "") {
		const email = given.trim();
		if (!EMAIL.test(email)) {
			throw new ToolError(words.emailInvalid(email));
		}
		return email;
	}
	let linked: { googleEmail: string } | null = null;
	try {
		linked = await accounts.find(user);
	} catch (error) {
		console.error("reading the requester's Google link failed", error);
	}
	if (linked === null || !EMAIL.test(linked.googleEmail)) {
		throw new ToolError(words.emailUnknown);
	}
	return linked.googleEmail;
}

function requireStartsAt(value: unknown, now: number, locale: Locale): string {
	const words = bookingWords(locale);
	const text = typeof value === "string" ? value.trim() : "";
	const at = Date.parse(text);
	if (!STARTS_AT.test(text) || !Number.isFinite(at)) {
		throw new ToolError(words.startsAtInvalid(JSON.stringify(value)));
	}
	if (at <= now) {
		throw new ToolError(words.startsAtPast(text));
	}
	return text;
}

// errand's site adapters split the name at its first space into the family and given name, and a site such as
// TableCheck requires both, so a name with no space would fail on the site's validation after the page was filled.
function requireSplitName(value: unknown, locale: Locale): string {
	const words = bookingWords(locale);
	const name = requireText(value, words.labels.bookerName, locale);
	if (!/\s/.test(name)) {
		throw new ToolError(words.nameNotSplit(name));
	}
	return name;
}

function requirePhone(value: unknown, locale: Locale): string {
	const words = bookingWords(locale);
	const phone = requireText(value, words.labels.phone, locale);
	if (!PHONE.test(phone) || phone.replace(/\D/g, "").length < 6) {
		throw new ToolError(words.phoneInvalid(phone));
	}
	return phone;
}

// A screenshot only illustrates the card; failing to keep one must not lose the prepared booking.
async function keepScreenshot(
	screenshots: BookingScreenshots,
	bookingId: string,
	png: Uint8Array,
): Promise<string | null> {
	try {
		return await screenshots.put(bookingId, png);
	} catch (error) {
		console.error(`keeping the screenshot of ${bookingId} failed`, error);
		return null;
	}
}

// errand keeps a booking stopped on `slot_changed` as `prepared`, and it must not be confirmed; it is dropped
// so that it does not hold the site's page open.
async function dropQuietly(
	errand: Pick<ErrandService, "cancelBooking">,
	bookingId: string,
	locale: Locale,
): Promise<void> {
	try {
		const result = await errand.cancelBooking(bookingId, locale);
		if (result.kind !== "ok") {
			console.warn(
				`errand did not cancel booking ${bookingId}: ${result.kind}`,
			);
		}
	} catch (error) {
		console.error(`cancelling booking ${bookingId} failed`, error);
	}
}
