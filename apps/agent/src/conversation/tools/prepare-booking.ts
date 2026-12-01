import type {
	BookingDetails,
	ErrandService,
	PrepareBookingResult,
} from "@agent/errand-contract";
import { type BookingPost, HANDOFF_REASON_TEXT } from "../../bookings/card";
import type { BookingScreenshots } from "../../bookings/desk";
import type { BookingStore } from "../../bookings/store";
import type { ChatUser, ConversationTool, UserRegistry } from "../../types";
import { ToolError } from "../errors";
import {
	requirePartySize,
	requireRegistered,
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
 * Builds the conversation tool `prepare_booking`, with which a registered user has errand fill in a venue's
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
	users: UserRegistry;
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
			"Fill in a restaurant's booking page with the details the user gave and stop before the site's final",
			"button, then post a card that shows the page for the user to approve. It does NOT book: the booking is",
			"made only when the user who asked presses 「予約する」 on the card. Never say it is booked, and never take",
			"a written yes as approval; tell them to press the button. Call it once the venue's page, the date and",
			"time, the party size, the name and the phone number are known (ask for what is missing, and prefer a",
			"slot from search_booking_slots). Omit `email` to use the address of the Google account the user linked.",
			"After it succeeds, post `reply` as it is. If `status` is `slot_changed`, offer `alternatives` and call",
			"it again with the one chosen. If `status` is `handed_off`, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				venue: {
					type: "string",
					description: "The venue's name as the user calls it.",
				},
				store_url: {
					type: "string",
					description:
						"The venue's page on the booking site, exactly as it appears in the posts.",
				},
				starts_at: {
					type: "string",
					description:
						"When the visit starts, ISO 8601 with the venue's UTC offset, e.g. 2026-12-24T19:30:00+09:00. Use a slot's `starts_at` from search_booking_slots when there is one.",
				},
				party_size: {
					type: "integer",
					minimum: 1,
					description: "How many people.",
				},
				name: {
					type: "string",
					description: "The name to book under, as the user gave it.",
				},
				phone: {
					type: "string",
					description: "The phone number to book with, as the user gave it.",
				},
				email: {
					type: "string",
					description:
						"The email address to book with. Omit to use the user's linked Google account's address.",
				},
				requests: {
					type: ["string", "null"],
					description:
						"Requests to the venue (allergies, an anniversary, seating), only as the user wrote them; null when none.",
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
			const venue = requireText(input.venue, "店の名前");
			const storeUrl = requireStoreUrl(input.store_url).toString();
			const startsAt = requireStartsAt(input.starts_at, now());
			const partySize = requirePartySize(input.party_size);
			const name = requireText(input.name, "予約者の名前");
			const phone = requirePhone(input.phone);
			const requests =
				typeof input.requests === "string" && input.requests.trim() !== ""
					? input.requests.trim()
					: null;
			await requireRegistered(deps.users, context.user);
			const email = await bookingEmail(
				deps.googleAccounts,
				context.user,
				input.email,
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
				result = await deps.errand.prepareBooking(details);
			} catch (error) {
				console.error(`preparing a booking at ${storeUrl} failed`, error);
				throw new ToolError(
					"予約サイトを操作する仕組みにつながらず、予約の準備ができませんでした。しばらくしてからやり直してください",
				);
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
						reply:
							"予約ページに入力し、送信の手前で止めました。カードの内容でよければ「予約する」を押してください（押せるのは依頼した人だけです）。まだ予約は確定していません",
						posts: [{ kind: "booking", booking }],
					};
				}
				case "slot_changed":
					await dropQuietly(deps.errand, result.booking.id);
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
						reply: `${HANDOFF_REASON_TEXT[result.reason]}。カードのリンクから予約ページで続きを操作してください: ${result.url}`,
						url: result.url,
						posts: [{ kind: "booking", booking }],
					};
				}
				case "failed":
					throw new ToolError(`予約の準備ができませんでした: ${result.reason}`);
			}
		},
	};
}

async function bookingEmail(
	accounts: LinkedGoogleAccounts,
	user: ChatUser,
	given: unknown,
): Promise<string> {
	if (typeof given === "string" && given.trim() !== "") {
		const email = given.trim();
		if (!EMAIL.test(email)) {
			throw new ToolError(`メールアドレスとして読めません: ${email}`);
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
		throw new ToolError(
			"予約に使うメールアドレスが分かりません。メールアドレスを聞くか、「Google と連携して」と頼んでもらってください",
		);
	}
	return linked.googleEmail;
}

function requireStartsAt(value: unknown, now: number): string {
	const text = typeof value === "string" ? value.trim() : "";
	const at = Date.parse(text);
	if (!STARTS_AT.test(text) || !Number.isFinite(at)) {
		throw new ToolError(
			`来店日時は 2026-12-24T19:30:00+09:00 のように、時差つきで指定してください: ${JSON.stringify(value)}`,
		);
	}
	if (at <= now) {
		throw new ToolError(`来店日時 ${text} は過ぎています`);
	}
	return text;
}

function requirePhone(value: unknown): string {
	const phone = requireText(value, "電話番号");
	if (!PHONE.test(phone) || phone.replace(/\D/g, "").length < 6) {
		throw new ToolError(`電話番号として読めません: ${phone}`);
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
): Promise<void> {
	try {
		const result = await errand.cancelBooking(bookingId);
		if (result.kind !== "ok") {
			console.warn(
				`errand did not cancel booking ${bookingId}: ${result.kind}`,
			);
		}
	} catch (error) {
		console.error(`cancelling booking ${bookingId} failed`, error);
	}
}
