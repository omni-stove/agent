import type {
	BookingDetails,
	HandoffReason,
	SearchSlotsResult,
	Slot,
	SlotQuery,
} from "@agent/errand-contract";
import type { BrowserLauncher, BrowserSession } from "./browser";
import { captureQuietly, closeQuietly, describeError } from "./capture";
import { adapterFor } from "./sites/index";
import type { SiteAdapter, SiteHandoff, SitePage } from "./sites/types";

/** The `reason` a `handed_off` booking carries, for each {@link HandoffReason}. */
export const HANDOFF_REASON_TEXT: Record<HandoffReason, string> = {
	captcha: "CAPTCHA を解く必要がある",
	payment: "カード情報の入力か事前決済が要る",
	login: "サイトへのログインが要る",
	phone_only: "電話でしか予約を受け付けていない",
	unsupported_site: "未対応のサイト",
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})T(([01]\d|2[0-3]):[0-5]\d)(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Splits a `LocalDateTime` into the store's local date and `HH:MM`, without converting it to UTC.
 *
 * @returns The parts, or `null` when `startsAt` is not an ISO 8601 date-time with an offset.
 */
export function localParts(
	startsAt: string,
): { date: string; time: string } | null {
	const match = DATE_TIME.exec(startsAt);
	if (match === null || !Number.isFinite(Date.parse(startsAt))) {
		return null;
	}
	return { date: match[1], time: match[2] };
}

/**
 * Checks `details` before any site is opened.
 *
 * @returns Why `details` cannot be booked, for a `failed` result, or `null` when it can.
 */
export function invalidDetails(details: BookingDetails): string | null {
	if (localParts(details.startsAt) === null) {
		return `来店日時 ${details.startsAt} がオフセット付きの ISO 8601 になっていない`;
	}
	if (!Number.isInteger(details.partySize) || details.partySize < 1) {
		return `人数 ${details.partySize} が 1 以上の整数になっていない`;
	}
	for (const [field, label] of [
		["name", "氏名"],
		["phone", "電話番号"],
		["email", "メールアドレス"],
	] as const) {
		if (details[field].trim() === "") {
			return `予約者の${label}が空になっている`;
		}
	}
	return null;
}

/**
 * Checks `query` before any site is opened.
 *
 * @returns Why `query` cannot be searched, for a `failed` result, or `null` when it can.
 */
export function invalidQuery(query: SlotQuery): string | null {
	if (!DATE.test(query.date) || Number.isNaN(Date.parse(query.date))) {
		return `日付 ${query.date} が YYYY-MM-DD になっていない`;
	}
	const { from, to } = query.timeRange;
	if (!TIME.test(from) || !TIME.test(to)) {
		return `時間帯 ${from}〜${to} が HH:MM になっていない`;
	}
	if (from > to) {
		return `時間帯の始まり ${from} が終わり ${to} より後になっている`;
	}
	if (!Number.isInteger(query.partySize) || query.partySize < 1) {
		return `人数 ${query.partySize} が 1 以上の整数になっていない`;
	}
	return null;
}

/**
 * Keeps the slots of `slots` that start on `query.date` within `query.timeRange` (both ends included), ordered
 * by start. An adapter is expected to return only those already; this holds the contract if one strays.
 */
export function slotsWithin(slots: Slot[], query: SlotQuery): Slot[] {
	return slots
		.filter((slot) => {
			const parts = localParts(slot.startsAt);
			return (
				parts !== null &&
				parts.date === query.date &&
				parts.time >= query.timeRange.from &&
				parts.time <= query.timeRange.to
			);
		})
		.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

/** The slot a booking was prepared for, kept to tell at confirmation whether it has changed. */
export interface SlotSnapshot {
	startsAt: string;
	seatType: string | null;
}

/** What {@link checkSlot} found. */
export type SlotCheck =
	| { kind: "available"; slot: Slot }
	| { kind: "changed"; change: string; alternatives: Slot[] }
	| SiteHandoff;

/**
 * Looks up on the site whether the slot `details` asks for is still open, and still the one in `expected`.
 *
 * When it is not, it looks up the day's other open slots for the same party size as `alternatives`. A slot
 * counts as the same when it starts at the same instant and, if `expected` is given, has the same seat type.
 *
 * @param expected The slot seen when the booking was prepared; `null` when preparing it.
 * @throws What the adapter throws.
 */
export async function checkSlot(
	adapter: SiteAdapter,
	page: SitePage,
	details: BookingDetails,
	expected: SlotSnapshot | null,
): Promise<SlotCheck> {
	const parts = localParts(details.startsAt);
	if (parts === null) {
		throw new Error(`来店日時 ${details.startsAt} を読めない`);
	}
	const query: SlotQuery = {
		site: adapter.site,
		storeUrl: details.storeUrl,
		date: parts.date,
		timeRange: { from: parts.time, to: parts.time },
		partySize: details.partySize,
	};
	const found = await adapter.searchSlots(page, query);
	if (found.kind === "handoff") {
		return found;
	}
	const wanted = Date.parse(details.startsAt);
	const sameTime = slotsWithin(found.slots, query).filter(
		(candidate) => Date.parse(candidate.startsAt) === wanted,
	);
	const exact = sameTime.find(
		(candidate) =>
			expected === null || candidate.seatType === expected.seatType,
	);
	if (exact !== undefined) {
		return { kind: "available", slot: exact };
	}
	const slot = sameTime[0];

	const dayQuery: SlotQuery = {
		...query,
		timeRange: { from: "00:00", to: "23:59" },
	};
	const day = await adapter.searchSlots(page, dayQuery);
	const alternatives =
		day.kind === "slots" ? slotsWithin(day.slots, dayQuery) : [];
	const times = alternatives.map((other) => localParts(other.startsAt)?.time);
	const others =
		times.length === 0
			? "同じ日に空いている枠は無い"
			: `空いている枠: ${times.join("、")}`;
	const { date, time } = parts;
	const was = expected?.seatType ?? "指定なし";
	const now = slot?.seatType ?? "指定なし";
	const change =
		slot === undefined
			? `${date} ${time} の ${details.partySize} 名の枠が空いていない（${others}）`
			: `${time} の枠の席が「${was}」から「${now}」に変わった（${others}）`;
	return { kind: "changed", change, alternatives };
}

/** What {@link searchSlots} needs. */
export interface SearchDeps {
	browsers: BrowserLauncher;
	adapters: readonly SiteAdapter[];
}

/**
 * Serves `ErrandService.searchSlots`: opens a browser, looks up the open slots for `query` on the store's site and
 * closes the browser. Nothing is stored.
 *
 * @returns The open slots by start; `handoff` (`unsupported_site`) when no adapter matches `query.storeUrl`;
 *   `failed` when `query` is malformed, no browser starts or the site does not behave as the adapter expects.
 */
export async function searchSlots(
	query: SlotQuery,
	deps: SearchDeps,
): Promise<SearchSlotsResult> {
	const invalid = invalidQuery(query);
	if (invalid !== null) {
		return {
			kind: "failed",
			reason: invalid,
			booking: null,
			screenshot: null,
		};
	}
	const adapter = adapterFor(query.storeUrl, deps.adapters);
	if (adapter === null) {
		return {
			kind: "handoff",
			reason: "unsupported_site",
			url: query.storeUrl,
			booking: null,
			screenshot: null,
		};
	}

	let session: BrowserSession;
	try {
		session = await deps.browsers.launch();
	} catch (error) {
		console.error("errand: no browser to search slots", error);
		return {
			kind: "failed",
			reason: `ブラウザを起動できなかった: ${describeError(error)}`,
			booking: null,
			screenshot: null,
		};
	}
	try {
		const siteQuery = { ...query, site: adapter.site };
		const found = await adapter.searchSlots(session.page, siteQuery);
		if (found.kind === "handoff") {
			return {
				kind: "handoff",
				reason: found.reason,
				url: query.storeUrl,
				booking: null,
				screenshot: found.screenshot,
			};
		}
		return { kind: "ok", slots: slotsWithin(found.slots, siteQuery) };
	} catch (error) {
		console.error(`errand: searching ${query.storeUrl} failed`, error);
		return {
			kind: "failed",
			reason: `空きを調べられなかった: ${describeError(error)}`,
			booking: null,
			screenshot: await captureQuietly(session.page),
		};
	} finally {
		await closeQuietly(session);
	}
}
