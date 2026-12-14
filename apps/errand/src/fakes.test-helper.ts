import type { BookingDetails, Slot, SlotQuery } from "@agent/errand-contract";
import { vi } from "vitest";
import type { BookingRecord, BookingStore } from "./booking-flow";
import type { BrowserLauncher, BrowserSession } from "./browser";
import type {
	SiteAdapter,
	SiteCancelResult,
	SiteFillResult,
	SitePage,
	SiteSearchResult,
	SiteSubmitResult,
} from "./sites/types";

/** The PNG every fake page and fake step returns. */
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

/** A store kept in memory. Loads hand out copies, as the Durable Object's storage does. */
export class FakeStore implements BookingStore {
	record: BookingRecord | null = null;
	alarmAt: number | null = null;

	async load() {
		return this.record === null ? null : structuredClone(this.record);
	}
	async save(record: BookingRecord) {
		this.record = structuredClone(record);
	}
	async setAlarm(at: number) {
		this.alarmAt = at;
	}
	async deleteAlarm() {
		this.alarmAt = null;
	}
	async clear() {
		this.record = null;
		this.alarmAt = null;
	}
}

/** The fake tab: knows which session it belongs to, and takes {@link PNG} as its screenshot. */
export interface FakePage {
	sessionId: string;
	screenshot(): Promise<Uint8Array>;
}

/** Browser Run in memory: sessions are opened, closed and reattached by ID. */
export class FakeBrowsers implements BrowserLauncher {
	launches: { keepAliveMs?: number }[] = [];
	sessions = new Map<string, { closed: boolean }>();
	failLaunch = false;

	async launch(options: { keepAliveMs?: number } = {}) {
		if (this.failLaunch) {
			throw new Error("concurrency limit reached");
		}
		this.launches.push(options);
		const id = `session-${this.sessions.size + 1}`;
		this.sessions.set(id, { closed: false });
		return this.#session(id);
	}

	async connect(id: string) {
		const state = this.sessions.get(id);
		if (state === undefined || state.closed) {
			throw new Error(`session ${id} is gone`);
		}
		return this.#session(id);
	}

	/** The IDs of the sessions still running. */
	open(): string[] {
		return [...this.sessions]
			.filter(([, state]) => !state.closed)
			.map(([id]) => id);
	}

	#session(id: string): BrowserSession {
		const page: FakePage = { sessionId: id, screenshot: async () => PNG };
		return {
			id,
			page: page as unknown as SitePage,
			close: async () => {
				const state = this.sessions.get(id);
				if (state !== undefined) {
					state.closed = true;
				}
			},
			detach: async () => {},
		};
	}
}

/** The store page the fake adapter matches. */
export const STORE_URL = "https://shop.example/stores/sushi";

/** The booking's page the fake adapter reports once it books. */
export const RESERVATION_URL = `${STORE_URL}/reservations/R-1`;

/** The details of a booking for 19:30 at {@link STORE_URL}. */
export const DETAILS: BookingDetails = {
	storeUrl: STORE_URL,
	startsAt: "2026-12-24T19:30:00+09:00",
	partySize: 2,
	name: "山田 太郎",
	phone: "090-0000-0000",
	email: "taro@example.com",
	requests: null,
};

/** An open slot at `time` on 2026-12-24 at {@link STORE_URL}. */
export function slotAt(
	time: string,
	seatType: string | null = "カウンター",
): Slot {
	return {
		startsAt: `2026-12-24T${time}:00+09:00`,
		seatType,
		bookingUrl: `${STORE_URL}/book?time=${time}`,
	};
}

/**
 * An adapter for {@link STORE_URL} whose open slots are `open`, and whose steps are `vi.fn`s that succeed unless a
 * test replaces them: `submit` books as `R-1` at {@link RESERVATION_URL}, and `enterCode` books for `1234` and asks again for any other code.
 */
export function fakeAdapter(open: Slot[] = [slotAt("19:30")]) {
	const adapter = {
		open,
		site: "tablecheck" as const,
		matches: (url: URL) => url.hostname === "shop.example",
		searchSlots: vi.fn(
			async (_page: SitePage, query: SlotQuery): Promise<SiteSearchResult> => {
				const { from, to } = query.timeRange;
				const slots = adapter.open.filter((slot) => {
					const time = slot.startsAt.slice(11, 16);
					return time >= from && time <= to;
				});
				return { kind: "slots", slots };
			},
		),
		fill: vi.fn(
			async (): Promise<SiteFillResult> => ({
				kind: "filled",
				screenshot: PNG,
			}),
		),
		submit: vi.fn(
			async (): Promise<SiteSubmitResult> => ({
				kind: "booked",
				confirmationNumber: "R-1",
				reservationUrl: RESERVATION_URL,
				screenshot: PNG,
			}),
		),
		enterCode: vi.fn(
			async (_page: SitePage, code: string): Promise<SiteSubmitResult> =>
				code === "1234"
					? {
							kind: "booked",
							confirmationNumber: "R-1",
							reservationUrl: RESERVATION_URL,
							screenshot: PNG,
						}
					: {
							kind: "needs_code",
							channel: "sms",
							destination: "090-****-0000",
							screenshot: PNG,
						},
		),
		cancel: vi.fn(
			async (): Promise<SiteCancelResult> => ({
				kind: "cancelled",
				screenshot: PNG,
			}),
		),
		bookingPageUrl: (details: BookingDetails) => {
			const at = encodeURIComponent(details.startsAt);
			return `${details.storeUrl}/book?at=${at}&people=${details.partySize}`;
		},
	} satisfies SiteAdapter & { open: Slot[] };
	return adapter;
}

/** A promise with its `resolve` exposed, to hold a step mid-way. */
export function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
