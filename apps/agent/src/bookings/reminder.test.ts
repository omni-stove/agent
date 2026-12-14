import type {
	Booking,
	BookingDetails,
	CancelBookingResult,
	CompleteBookingResult,
	PrepareBookingResult,
} from "@agent/errand-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import { alice, threadDatabase } from "../questions/thread.test-helper";
import type { ChatUser } from "../types";
import { BookingDesk, type BookingErrand } from "./desk";
import {
	BOOKING_REMINDER_KIND,
	type BookingNoticeScheduler,
	bookingReminderAt,
	handleBookingReminder,
} from "./reminder";
import { BookingStore } from "./store";

afterEach(() => {
	vi.restoreAllMocks();
});

const details: BookingDetails = {
	storeUrl: "https://www.tablecheck.com/ja/shops/sushi-sato/reserve",
	startsAt: "2026-12-24T19:30:00+09:00",
	partySize: 2,
	name: "山田 花子",
	phone: "090-1234-5678",
	email: "hanako@example.com",
	requests: null,
};

function errandBooking(id: string, status: Booking["status"]): Booking {
	return { id, status, details, confirmationNumber: null, reason: null };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const booked = async (id: string): Promise<CompleteBookingResult> => ({
	kind: "ok",
	booking: { ...errandBooking(id, "booked"), confirmationNumber: "R-123456" },
	screenshot: PNG,
});

function fakeErrand(
	confirm: (id: string) => Promise<CompleteBookingResult> = booked,
) {
	return {
		confirmBooking: vi.fn(confirm),
		submitCode: vi.fn(
			async (id: string, _code: string): Promise<CompleteBookingResult> =>
				booked(id),
		),
		cancelBooking: vi.fn(
			async (id: string): Promise<CancelBookingResult> => ({
				kind: "ok",
				booking: errandBooking(id, "cancelled"),
				screenshot: null,
			}),
		),
		prepareBooking: vi.fn(
			async (input: BookingDetails): Promise<PrepareBookingResult> => ({
				kind: "ok",
				booking: { ...errandBooking("bk-2", "prepared"), details: input },
				screenshot: PNG,
			}),
		),
		getBooking: vi.fn(async (_id: string): Promise<Booking | null> => null),
	} satisfies BookingErrand;
}

function setup(
	options: {
		errand?: ReturnType<typeof fakeErrand>;
		now?: string;
		startsAt?: string;
		locale?: Locale;
		scheduleNotice?: BookingNoticeScheduler;
	} = {},
) {
	const run = threadDatabase();
	const now = Date.parse(options.now ?? "2026-12-01T10:00:00+09:00");
	const store = new BookingStore(run, () => now);
	const scheduleNotice = vi.fn<BookingNoticeScheduler>(
		options.scheduleNotice ?? (async () => "notice"),
	);
	const errand = options.errand ?? fakeErrand();
	const locale = options.locale ?? "ja";
	const desk = new BookingDesk({
		store,
		errand,
		screenshots: { put: async (id) => `https://snapshots.example.com/${id}` },
		mailbox: { findBookingConfirmation: async () => null },
		calendar: {
			addEvent: async (_user: ChatUser) => null,
			deleteEvent: async (_user: ChatUser) => null,
		},
		locale: () => locale,
		scheduleNotice,
		now: () => now,
	});
	store.create({
		bookingId: "bk-1",
		requestedBy: alice,
		venue: "鮨 さとう",
		details: { ...details, startsAt: options.startsAt ?? details.startsAt },
		screenshotUrl: null,
	});
	const posted: string[] = [];
	const post = {
		thread: vi.fn(async (markdown: string) => {
			posted.push(markdown);
		}),
	};
	return { store, desk, errand, scheduleNotice, post, posted, locale };
}

/** The reminders among what `scheduleNotice` was called with, leaving out the checks a press schedules. */
function reminders(scheduleNotice: {
	mock: { calls: Parameters<BookingNoticeScheduler>[] };
}): Parameters<BookingNoticeScheduler>[] {
	return scheduleNotice.mock.calls.filter(
		([, payload]) => payload.kind === BOOKING_REMINDER_KIND,
	);
}

describe("bookingReminderAt", () => {
	it.each([
		["2026-12-24T19:30:00+09:00", "2026-12-23T12:00:00+09:00"],
		["2026-12-24T00:30:00+09:00", "2026-12-23T12:00:00+09:00"],
		["2026-12-24T01:00:00Z", "2026-12-23T12:00:00+09:00"],
		["2026-12-23T16:00:00Z", "2026-12-23T12:00:00+09:00"],
		["2027-01-01T19:00:00+09:00", "2026-12-31T12:00:00+09:00"],
		["2027-03-01T18:00:00+09:00", "2027-02-28T12:00:00+09:00"],
	])("来店 %s は前日 12:00 JST（%s）に知らせる", (startsAt, expected) => {
		expect(bookingReminderAt(startsAt)).toBe(Date.parse(expected));
	});

	it("日時が読めなければ null", () => {
		expect(bookingReminderAt("2026-12-24 夜")).toBeNull();
	});
});

describe("BookingDesk の前日の知らせの予約", () => {
	it("「予約する」で確定すると、前日 12:00 JST に予約番号つきで予約する", async () => {
		const { desk, scheduleNotice } = setup();

		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ booking: { status: "booked" } });

		expect(reminders(scheduleNotice)).toEqual([
			[
				new Date("2026-12-23T12:00:00+09:00"),
				{ kind: BOOKING_REMINDER_KIND, bookingId: "bk-1" },
			],
		]);
	});

	it("確認コードで確定したときも予約する", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "needs_code",
			booking: errandBooking(id, "awaiting_code"),
			channel: "sms",
			destination: "090-****-5678",
			screenshot: PNG,
		}));
		const { desk, scheduleNotice } = setup({ errand });

		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		expect(reminders(scheduleNotice)).toEqual([]);

		await expect(
			desk.submitCode("bk-1", "123456", alice),
		).resolves.toMatchObject({ booking: { status: "booked" } });
		expect(errand.submitCode).toHaveBeenCalledOnce();
		expect(reminders(scheduleNotice)).toEqual([
			[
				new Date("2026-12-23T12:00:00+09:00"),
				{ kind: BOOKING_REMINDER_KIND, bookingId: "bk-1" },
			],
		]);
	});

	it.each([
		["来店の当日", "2026-12-24T09:00:00+09:00"],
		["前日の 12:00 ちょうど", "2026-12-23T12:00:00+09:00"],
		["前日の午後", "2026-12-23T15:00:00+09:00"],
	])("%s に確定したら予約しない", async (_, now) => {
		const { desk, scheduleNotice } = setup({ now });

		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ booking: { status: "booked" } });

		expect(reminders(scheduleNotice)).toEqual([]);
	});

	it("確定しなかったら予約しない", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "failed",
			booking: errandBooking(id, "failed"),
			reason: "満席です",
			screenshot: null,
		}));
		const { desk, scheduleNotice } = setup({ errand });

		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);

		expect(reminders(scheduleNotice)).toEqual([]);
	});

	it("予約に失敗しても確定のままにし、ログに残す", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const { desk } = setup({
			scheduleNotice: async () => {
				throw new Error("alarm storage is down");
			},
		});

		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: { status: "booked", confirmationNumber: "R-123456" },
		});
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("reminder of booking bk-1"),
			expect.any(Error),
		);
	});

	it("scheduleNotice が無ければ予約せずに確定する", async () => {
		const store = new BookingStore(threadDatabase());
		const desk = new BookingDesk({
			store,
			errand: fakeErrand(),
			screenshots: { put: async (id) => id },
			mailbox: { findBookingConfirmation: async () => null },
			calendar: { addEvent: async () => null, deleteEvent: async () => null },
			locale: () => "ja",
		});
		store.create({
			bookingId: "bk-1",
			requestedBy: alice,
			venue: "鮨 さとう",
			details,
			screenshotUrl: null,
		});

		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ booking: { status: "booked" } });
	});
});

describe("handleBookingReminder", () => {
	it("確定したままなら、依頼者をメンションして店・日時・人数・予約番号を出す", async () => {
		const { store, desk, post, posted } = setup();
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);

		await handleBookingReminder(
			{ store, locale: () => "ja" },
			{ kind: BOOKING_REMINDER_KIND, bookingId: "bk-1" },
			post,
		);

		expect(post.thread).toHaveBeenCalledOnce();
		expect(posted[0]).toBe(
			[
				`🔔 ${mention(alice)} 明日は 鮨 さとう の予約の日です（2026-12-24（木）19:30 2名）`,
				"予約番号: R-123456",
			].join("\n"),
		);
	});

	it("英語のスレッドでは英語で出す", async () => {
		const { store, desk, post, posted } = setup({ locale: "en" });
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);

		await handleBookingReminder(
			{ store, locale: () => "en" },
			{ kind: BOOKING_REMINDER_KIND, bookingId: "bk-1" },
			post,
		);

		expect(posted[0]).toBe(
			[
				`🔔 ${mention(alice)} Your booking at 鮨 さとう is tomorrow: Thu, Dec 24, 2026 at 19:30, 2 people.`,
				"Booking number: R-123456",
			].join("\n"),
		);
	});

	it("取り消した予約は、届いても送らない", async () => {
		const { store, desk, scheduleNotice, post } = setup();
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		const [reminder] = reminders(scheduleNotice);
		expect(reminder).toBeDefined();
		await expect(desk.cancel("bk-1", alice)).resolves.toMatchObject({
			kind: "cancelled",
			booking: { status: "cancelled" },
		});

		await handleBookingReminder(
			{ store, locale: () => "ja" },
			reminder?.[1],
			post,
		);

		expect(post.thread).not.toHaveBeenCalled();
	});

	it("スレッドに無い予約は送らない", async () => {
		const { store, post } = setup();

		await handleBookingReminder(
			{ store, locale: () => "ja" },
			{ kind: BOOKING_REMINDER_KIND, bookingId: "bk-9" },
			post,
		);

		expect(post.thread).not.toHaveBeenCalled();
	});

	it.each<[string, unknown]>([
		["booking_id の無い payload", { kind: BOOKING_REMINDER_KIND }],
		["別の kind", { kind: "reminder", bookingId: "bk-1" }],
		["オブジェクトでない payload", "bk-1"],
	])("%s は投げずに捨て、ログに残す", async (_, payload) => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { store, desk, post } = setup();
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);

		await expect(
			handleBookingReminder({ store, locale: () => "ja" }, payload, post),
		).resolves.toBe(undefined);

		expect(post.thread).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledOnce();
	});

	it("投稿に失敗したら投げ返し、予約に送り直させる", async () => {
		const { store, desk } = setup();
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);

		await expect(
			handleBookingReminder(
				{ store, locale: () => "ja" },
				{ kind: BOOKING_REMINDER_KIND, bookingId: "bk-1" },
				{
					thread: async () => {
						throw new Error("chat is down");
					},
				},
			),
		).rejects.toThrow("chat is down");
	});
});
