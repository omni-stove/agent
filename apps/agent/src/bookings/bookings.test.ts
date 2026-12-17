import type {
	Booking,
	BookingDetails,
	CancelBookingResult,
	CompleteBookingResult,
	PrepareBookingResult,
	SearchSlotsResult,
} from "@agent/errand-contract";
import type { CardElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SqlRun } from "../agents/thread-schema";
import { bookingTool } from "../conversation/tools/booking";
import type { Locale } from "../i18n/locale";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import type { ChatUser, Env } from "../types";
import {
	type BookingActionEvent,
	handleBookingAction,
	type PressBookingButton,
} from "./actions";
import {
	BOOKING_ACTION_PREFIX,
	bookedReport,
	bookingCard,
	formatStartsAt,
	parseBookingAction,
} from "./card";
import {
	BOOKING_EVENT_DURATION_MS,
	BOOKING_UNSETTLED_MS,
	BookingDesk,
	type BookingDeskDeps,
	type BookingErrand,
	mailSender,
	nearestSlot,
} from "./desk";
import { bookingWords } from "./messages";
import {
	BOOKING_CHECK_KIND,
	BOOKING_REMINDER_KIND,
	handleBookingCheck,
} from "./reminder";
import {
	BOOKING_SCREENSHOT_PATH,
	bookingScreenshotRoutes,
	R2BookingScreenshots,
} from "./screenshots";
import { type BookingRecord, BookingStore, type NewBooking } from "./store";

afterEach(() => {
	vi.restoreAllMocks();
});

interface CardButton {
	id: string;
	label: string;
	value?: string;
}

function walk(node: unknown, visit: (node: Record<string, unknown>) => void) {
	if (typeof node !== "object" || node === null) {
		return;
	}
	const record = node as Record<string, unknown>;
	visit(record);
	if (Array.isArray(record.children)) {
		for (const child of record.children) {
			walk(child, visit);
		}
	}
}

function buttons(card: CardElement): CardButton[] {
	const found: CardButton[] = [];
	walk(card, (node) => {
		if (node.type === "button") {
			found.push(node as unknown as CardButton);
		}
	});
	return found;
}

function cardText(card: CardElement): string {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "text" && typeof node.content === "string") {
			found.push(node.content);
		}
	});
	return found.join("\n");
}

function images(card: CardElement): string[] {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "image" && typeof node.url === "string") {
			found.push(node.url);
		}
	});
	return found;
}

const details: BookingDetails = {
	storeUrl: "https://www.tablecheck.com/ja/shops/sushi-sato/reserve",
	startsAt: "2026-12-24T19:30:00+09:00",
	partySize: 2,
	name: "山田 花子",
	phone: "090-1234-5678",
	email: "hanako@example.com",
	requests: "カウンター希望",
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function booking(overrides: Partial<Booking> = {}): Booking {
	return {
		id: "bk-1",
		status: "prepared",
		details,
		confirmationNumber: null,
		reason: null,
		...overrides,
	};
}

function bookingsDatabase(): SqlRun {
	return threadDatabase();
}

const firstBooking: NewBooking = {
	bookingId: "bk-1",
	requestedBy: alice,
	venue: "鮨 さとう",
	details,
	screenshotUrl: "https://snapshots.example.com/bk-1/prepared.png",
};

/**
 * A fake errand whose `confirmBooking` answers `confirm` (booked with R-123456 by default), with every call
 * recorded. Its other methods answer as a working errand would.
 */
function fakeErrand(
	confirm: (id: string) => Promise<CompleteBookingResult> = async (id) => ({
		kind: "ok",
		booking: booking({
			id,
			status: "booked",
			confirmationNumber: "R-123456",
		}),
		screenshot: PNG,
	}),
) {
	const errand = {
		confirmBooking: vi.fn(confirm),
		submitCode: vi.fn(
			async (id: string, _code: string): Promise<CompleteBookingResult> =>
				confirm(id),
		),
		cancelBooking: vi.fn(
			async (id: string): Promise<CancelBookingResult> => ({
				kind: "ok",
				booking: booking({ id, status: "cancelled" }),
				screenshot: null,
			}),
		),
		prepareBooking: vi.fn(
			async (input: BookingDetails): Promise<PrepareBookingResult> => ({
				kind: "ok",
				booking: booking({ id: "bk-2", details: input }),
				screenshot: PNG,
			}),
		),
		getBooking: vi.fn(async (_id: string): Promise<Booking | null> => null),
	} satisfies BookingErrand;
	return errand;
}

/** The `booking` tool over a desk's `deps`, with no slots to find and no Google link. */
function bookingToolOver(
	deps: Omit<BookingDeskDeps, "locale" | "errand"> & {
		errand: ReturnType<typeof fakeErrand>;
	},
) {
	return bookingTool({
		...deps,
		errand: {
			...deps.errand,
			searchSlots: vi.fn(
				async (): Promise<SearchSlotsResult> => ({ kind: "ok", slots: [] }),
			),
		},
		googleAccounts: { find: async () => null },
		slotCalendar: { busyIntervals: async () => null },
	});
}

function setup(errand = fakeErrand(), locale: Locale = "ja") {
	const run = bookingsDatabase();
	let clock = Date.parse("2026-12-01T10:00:00+09:00");
	const store = new BookingStore(run, () => clock++);
	const mailbox = {
		findBookingConfirmation: vi.fn(
			async (_user: ChatUser, _query: unknown) =>
				({ messageId: "18c0ffee" }) as { messageId: string } | null,
		),
	};
	const calendar = {
		addEvent: vi.fn(
			async (_user: ChatUser, _event: unknown) =>
				({
					id: "evt0123",
					htmlLink: "https://calendar.google.com/event?eid=1",
				}) as { id: string; htmlLink?: string } | null,
		),
		deleteEvent: vi.fn(
			async (_user: ChatUser, _eventId: string) => true as boolean | null,
		),
	};
	let shots = 0;
	const screenshots = {
		put: vi.fn(async (id: string, _png: Uint8Array) => {
			shots += 1;
			return `https://snapshots.example.com/${id}/${shots}.png`;
		}),
	};
	const desk = new BookingDesk({
		store,
		errand,
		screenshots,
		mailbox,
		calendar,
		locale: () => locale,
	});
	store.create(firstBooking);
	desk.rememberCard("bk-1", "1700000000.000100");
	return { run, store, desk, errand, mailbox, calendar, screenshots };
}

function stored(overrides: Partial<BookingRecord> = {}): BookingRecord {
	return {
		bookingId: "bk-1",
		requestedBy: alice,
		cardMessageId: null,
		status: "awaiting_approval",
		venue: "鮨 さとう",
		details,
		screenshotUrl: "https://snapshots.example.com/bk-1/prepared.png",
		notice: null,
		confirmationNumber: null,
		reason: null,
		handoff: null,
		code: null,
		mail: null,
		calendar: null,
		replacedBy: null,
		pressedAt: null,
		createdAt: 0,
		updatedAt: 0,
		...overrides,
	};
}

describe("bookingCard", () => {
	it("承認待ちなら内容とスクリーンショット、「予約する」「やめる」を出す", () => {
		const card = bookingCard(stored(), "ja");
		const text = cardText(card);
		expect(text).toContain("店: 鮨 さとう https://www.tablecheck.com/");
		expect(text).toContain("日時: 2026-12-24（木）19:30");
		expect(text).toContain("人数: 2名");
		expect(text).toContain("氏名: 山田 花子");
		expect(text).toContain("連絡先: 090-1234-5678 / hanako@example.com");
		expect(text).toContain("要望: カウンター希望");
		expect(text).toContain("<@U1> だけ");
		expect(images(card)).toEqual([
			"https://snapshots.example.com/bk-1/prepared.png",
		]);
		const [confirm, abort] = buttons(card);
		expect(confirm.label).toBe("予約する");
		expect(abort.label).toBe("やめる");
		for (const button of [confirm, abort]) {
			expect(button.id.startsWith(BOOKING_ACTION_PREFIX)).toBe(true);
		}
		expect(JSON.parse(confirm.value ?? "")).toEqual({
			kind: "confirm",
			bookingId: "bk-1",
		});
		expect(JSON.parse(abort.value ?? "")).toEqual({
			kind: "abort",
			bookingId: "bk-1",
		});
	});

	it("出し直した承認待ちには、条件が変わったことを出す", () => {
		const text = cardText(
			bookingCard(stored({ notice: "19:30 の枠が埋まりました" }), "ja"),
		);
		expect(text).toContain("19:30 の枠が埋まりました");
	});

	it("確定後は予約番号と、メール・カレンダーの結果を出し、ボタンは無い", () => {
		const card = bookingCard(
			stored({
				status: "booked",
				confirmationNumber: "R-123456",
				mail: "matched",
				calendar: {
					state: "added",
					eventId: "evt0123",
					url: "https://calendar.google.com/event?eid=1",
				},
			}),
			"ja",
		);
		const text = cardText(card);
		expect(text).toContain("予約番号: R-123456");
		expect(text).toContain("確認メール");
		expect(text).toContain("https://calendar.google.com/event?eid=1");
		expect(buttons(card)).toEqual([]);
	});

	it("needs_code ならスレッドにコードを返信するよう案内する", () => {
		const card = bookingCard(
			stored({
				status: "awaiting_code",
				code: { channel: "sms", destination: "090-****-5678" },
			}),
			"ja",
		);
		const text = cardText(card);
		expect(text).toContain("SMS（090-****-5678）");
		expect(text).toContain("スレッドに返信");
		expect(buttons(card)).toEqual([]);
	});

	it("handoff なら理由と予約ページのリンクを出す", () => {
		const text = cardText(
			bookingCard(
				stored({
					status: "handed_off",
					handoff: {
						reason: "captcha",
						url: "https://www.tablecheck.com/ja/shops/sushi-sato/reserve?num_people=2",
					},
				}),
				"ja",
			),
		);
		expect(text).toContain("CAPTCHA");
		expect(text).toContain(
			"https://www.tablecheck.com/ja/shops/sushi-sato/reserve?num_people=2",
		);
	});

	it("確定後に取り消した予約は、やめた予約と分けて予約番号つきで出す", () => {
		const card = bookingCard(
			stored({
				status: "cancelled",
				confirmationNumber: "R-123456",
				mail: "matched",
			}),
			"ja",
		);
		const text = cardText(card);
		expect(text).toContain("予約を取り消しました");
		expect(text).toContain("予約番号: R-123456");
		expect(text).not.toContain("予約はしていません");
		expect(
			cardText(bookingCard(stored({ status: "cancelled" }), "ja")),
		).toContain("予約はしていません");
	});

	it("日時が読めなければそのまま出す", () => {
		expect(formatStartsAt("12月24日", "ja")).toBe("12月24日");
		expect(formatStartsAt("12月24日", "en")).toBe("12月24日");
	});
});

describe("英語のスレッドの予約カードと報告", () => {
	it("承認待ちのカードの見出し・内容・ボタンを英語で出し、ボタンの ID と値は変えない", () => {
		const card = bookingCard(
			stored({ notice: "The 19:30 slot was taken" }),
			"en",
		);
		const text = cardText(card);
		expect(card.title).toBe("Book with these details?");
		expect(text).toContain(
			"⚠️ The 19:30 slot was taken. Please check the new details.",
		);
		expect(text).toContain(
			[
				"Venue: 鮨 さとう https://www.tablecheck.com/ja/shops/sushi-sato/reserve",
				"When: Thu, Dec 24, 2026 at 19:30",
				"Party: 2 people",
				"Name: 山田 花子",
				"Contact: 090-1234-5678 / hanako@example.com",
				"Requests: カウンター希望",
			].join("\n"),
		);
		expect(text).toContain("* Only <@U1>, who asked for it, can press these.");
		const [confirm, abort] = buttons(card);
		expect([confirm.label, abort.label]).toEqual(["Book", "Don't book"]);
		expect(confirm.id).toBe("booking:confirm");
		expect(abort.id).toBe("booking:abort");
		expect(JSON.parse(confirm.value ?? "")).toEqual({
			kind: "confirm",
			bookingId: "bk-1",
		});
	});

	it("1名なら単数で、要望が無ければ none と出す", () => {
		const text = cardText(
			bookingCard(
				stored({ details: { ...details, partySize: 1, requests: null } }),
				"en",
			),
		);
		expect(text).toContain("Party: 1 person");
		expect(text).toContain("Requests: none");
	});

	it("コード待ち・引き継ぎ・取り消しのカードを英語で出す", () => {
		expect(
			cardText(
				bookingCard(
					stored({
						status: "awaiting_code",
						code: { channel: "email", destination: "h***@example.com" },
					}),
					"en",
				),
			),
		).toContain(
			"🔑 <@U1> Please reply in this thread with the confirmation code sent to you by email (h***@example.com). The booking page closes in about 10 minutes.",
		);
		const handedOff = cardText(
			bookingCard(
				stored({
					status: "handed_off",
					handoff: { reason: "payment", url: "https://example.com/r" },
				}),
				"en",
			),
		);
		expect(handedOff).toBe(
			[
				"Venue: 鮨 さとう https://www.tablecheck.com/ja/shops/sushi-sato/reserve",
				"When: Thu, Dec 24, 2026 at 19:30",
				"Party: 2 people",
				"Name: 山田 花子",
				"Contact: 090-1234-5678 / hanako@example.com",
				"Requests: カウンター希望",
				"🙋 The booking needs card details or payment in advance",
				"Please continue on the booking page, with the details filled in: https://example.com/r",
			].join("\n"),
		);
		const cancelled = bookingCard(
			stored({
				status: "cancelled",
				confirmationNumber: "R-1",
				mail: "matched",
			}),
			"en",
		);
		expect(cancelled.title).toBe("Booking cancelled");
		expect(cardText(cancelled)).toContain(
			"The booking was cancelled (<@U1> cancelled it; booking number: R-1).",
		);
		expect(
			cardText(bookingCard(stored({ status: "cancelled" }), "en")),
		).toContain("Nothing was booked (<@U1> dropped it).");
	});

	it("確定の報告を英語で出し、メールボックスの連携も英語で頼む", () => {
		const report = bookedReport(
			stored({
				status: "booked",
				confirmationNumber: "R-123456",
				mail: "unavailable",
				calendar: {
					state: "added",
					eventId: "evt0123",
					url: "https://calendar.google.com/event?eid=1",
				},
			}),
			"en",
		);
		expect(report).toBe(
			[
				"✅ <@U1> Your booking at 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people is confirmed.",
				"Booking number: R-123456",
				"📧 The confirmation mail was not checked, as no mailbox that can be searched is connected.",
				"📅 Added the event to your calendar: https://calendar.google.com/event?eid=1",
				bookingWords("en").linkMail,
			].join("\n"),
		);
	});
});

describe("parseBookingAction", () => {
	it("予約カードのボタンを読む", () => {
		expect(
			parseBookingAction(
				"booking:confirm",
				JSON.stringify({ kind: "confirm", bookingId: "bk-1" }),
			),
		).toEqual({ kind: "confirm", bookingId: "bk-1" });
	});

	it.each<[string, string, string | undefined]>([
		["他のカード", "decision:0", '{"kind":"confirm","bookingId":"bk-1"}'],
		["値が無い", "booking:confirm", undefined],
		["JSON でない", "booking:confirm", "{"],
		["知らない kind", "booking:confirm", '{"kind":"retry","bookingId":"bk-1"}'],
		["空の bookingId", "booking:abort", '{"kind":"abort","bookingId":""}'],
		["数の bookingId", "booking:abort", '{"kind":"abort","bookingId":1}'],
	])("%s は null", (_, actionId, value) => {
		expect(parseBookingAction(actionId, value)).toBeNull();
	});
});

describe("BookingDesk.press", () => {
	it("頼んだ本人以外が押すと断り、errand を呼ばない", async () => {
		const { desk, errand, store } = setup();
		const outcome = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			bob,
		);
		expect(outcome).toMatchObject({ kind: "rejected" });
		expect(outcome.kind === "rejected" && outcome.reason).toContain("<@U1>");
		await desk.press({ kind: "abort", bookingId: "bk-1" }, bob);
		expect(errand.confirmBooking).not.toHaveBeenCalled();
		expect(errand.cancelBooking).not.toHaveBeenCalled();
		expect(store.find("bk-1")?.status).toBe("awaiting_approval");
	});

	it("別の platform の同じ userId も本人ではない", async () => {
		const { desk, errand } = setup();
		const outcome = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			{ platform: "discord" as "slack", userId: alice.userId },
		);
		expect(outcome.kind).toBe("rejected");
		expect(errand.confirmBooking).not.toHaveBeenCalled();
	});

	it("無い予約は断る", async () => {
		const { desk } = setup();
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-9" }, alice),
		).resolves.toMatchObject({ kind: "rejected" });
	});

	it("confirm で確定し、確認メールを照合して予定を入れる", async () => {
		const { desk, errand, mailbox, calendar } = setup();
		const outcome = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			alice,
		);
		expect(errand.confirmBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(outcome).toMatchObject({
			kind: "updated",
			booking: {
				status: "booked",
				confirmationNumber: "R-123456",
				screenshotUrl: "https://snapshots.example.com/bk-1/1.png",
				mail: "matched",
				calendar: {
					state: "added",
					eventId: "evt0123",
					url: "https://calendar.google.com/event?eid=1",
				},
			},
			notice: null,
		});

		expect(mailbox.findBookingConfirmation).toHaveBeenCalledOnce();
		const [mailUser, query] = mailbox.findBookingConfirmation.mock.calls[0];
		expect(mailUser).toEqual(alice);
		expect(query).toMatchObject({
			from: "tablecheck.com",
			keywords: ["R-123456"],
		});

		expect(calendar.addEvent).toHaveBeenCalledOnce();
		const [calendarUser, event] = calendar.addEvent.mock.calls[0];
		expect(calendarUser).toEqual(alice);
		const start = Date.parse("2026-12-24T19:30:00+09:00");
		expect(event).toMatchObject({
			title: "鮨 さとう（2名）",
			start,
			end: start + BOOKING_EVENT_DURATION_MS,
		});
		expect((event as { description: string }).description).toContain(
			"予約番号: R-123456",
		);
	});

	it("同じボタンを2回押しても1回しか確定しない", async () => {
		const { desk, errand, calendar } = setup();
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		const again = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			alice,
		);
		expect(again).toMatchObject({
			kind: "closed",
			booking: { status: "booked" },
		});
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
		expect(calendar.addEvent).toHaveBeenCalledOnce();
	});

	it("同時に2回押されても1回しか確定しない", async () => {
		let finish: (result: CompleteBookingResult) => void = () => {};
		const errand = fakeErrand(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const { desk } = setup(errand);
		const first = desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		const second = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			alice,
		);
		expect(second).toMatchObject({
			kind: "closed",
			booking: { status: "confirming" },
		});
		finish({
			kind: "ok",
			booking: booking({ status: "booked", confirmationNumber: "R-1" }),
			screenshot: PNG,
		});
		await expect(first).resolves.toMatchObject({
			kind: "updated",
			booking: { status: "booked" },
		});
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("確定後に「やめる」を押しても取り消さない", async () => {
		const { desk, errand } = setup();
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		await expect(
			desk.press({ kind: "abort", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ kind: "closed" });
		expect(errand.cancelBooking).not.toHaveBeenCalled();
	});

	it("slot_changed なら送信せず、近い枠で準備し直して同じカードで承認を取り直す", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "slot_changed",
			booking: booking({ id }),
			change: "19:30 の枠が埋まりました",
			alternatives: [
				{
					startsAt: "2026-12-24T17:00:00+09:00",
					seatType: null,
					bookingUrl: "https://www.tablecheck.com/a",
				},
				{
					startsAt: "2026-12-24T20:00:00+09:00",
					seatType: "カウンター",
					bookingUrl: "https://www.tablecheck.com/b",
				},
			],
			screenshot: PNG,
		}));
		const { desk, store, calendar, mailbox } = setup(errand);
		const outcome = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			alice,
		);

		expect(errand.confirmBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(errand.cancelBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(errand.prepareBooking).toHaveBeenCalledExactlyOnceWith(
			{
				...details,
				startsAt: "2026-12-24T20:00:00+09:00",
			},
			"ja",
		);
		expect(calendar.addEvent).not.toHaveBeenCalled();
		expect(mailbox.findBookingConfirmation).not.toHaveBeenCalled();
		expect(outcome).toMatchObject({
			kind: "updated",
			booking: {
				bookingId: "bk-2",
				status: "awaiting_approval",
				cardMessageId: "1700000000.000100",
				requestedBy: alice,
				venue: "鮨 さとう",
				notice: "19:30 の枠が埋まりました（新しい枠の席: カウンター）",
				details: { startsAt: "2026-12-24T20:00:00+09:00" },
			},
		});
		expect(store.find("bk-1")).toMatchObject({
			status: "replaced",
			replacedBy: "bk-2",
		});

		if (outcome.kind !== "updated") {
			throw new Error("not updated");
		}
		const card = bookingCard(outcome.booking, "ja");
		expect(cardText(card)).toContain("19:30 の枠が埋まりました");
		expect(cardText(card)).toContain("20:00");
		expect(JSON.parse(buttons(card)[0].value ?? "")).toEqual({
			kind: "confirm",
			bookingId: "bk-2",
		});
	});

	it("出し直す前のカードのボタンを押すと、新しい予約のカードで描き直すだけにする", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "slot_changed",
			booking: booking({ id }),
			change: "19:30 の枠が埋まりました",
			alternatives: [
				{
					startsAt: "2026-12-24T20:00:00+09:00",
					seatType: null,
					bookingUrl: "https://www.tablecheck.com/b",
				},
			],
			screenshot: PNG,
		}));
		const { desk } = setup(errand);
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "closed",
			booking: { bookingId: "bk-2", status: "awaiting_approval" },
		});
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("slot_changed で空きが無ければ、送信せずに予約できなかったとする", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "slot_changed",
			booking: booking({ id }),
			change: "19:30 の枠が埋まりました",
			alternatives: [],
			screenshot: PNG,
		}));
		const { desk } = setup(errand);
		const outcome = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			alice,
		);
		expect(outcome).toMatchObject({
			kind: "updated",
			booking: { bookingId: "bk-1", status: "failed" },
		});
		expect(errand.cancelBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(errand.prepareBooking).not.toHaveBeenCalled();
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("needs_code ならコードを待つ状態にする", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "needs_code",
			booking: booking({ id, status: "awaiting_code" }),
			channel: "email",
			destination: "h***@example.com",
			screenshot: PNG,
		}));
		const { desk, calendar } = setup(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: {
				status: "awaiting_code",
				code: { channel: "email", destination: "h***@example.com" },
			},
		});
		expect(calendar.addEvent).not.toHaveBeenCalled();
	});

	it("handoff なら理由と予約ページを残す", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "handoff",
			reason: "payment",
			url: "https://www.tablecheck.com/reserve?filled=1",
			booking: booking({ id, status: "handed_off", reason: "事前決済が必要" }),
			screenshot: null,
		}));
		const { desk } = setup(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: {
				status: "handed_off",
				reason: "事前決済が必要",
				handoff: {
					reason: "payment",
					url: "https://www.tablecheck.com/reserve?filled=1",
				},
				screenshotUrl: "https://snapshots.example.com/bk-1/prepared.png",
			},
		});
	});

	it("errand を呼べず、errand 上で手つかずなら取りやめて準備し直し、承認を取り直す", async () => {
		const errand = fakeErrand();
		errand.confirmBooking.mockRejectedValueOnce(new Error("binding down"));
		errand.getBooking.mockResolvedValueOnce(booking());
		const { desk } = setup(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: { bookingId: "bk-2", status: "awaiting_approval" },
		});
		expect(errand.cancelBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(errand.prepareBooking).toHaveBeenCalledExactlyOnceWith(
			details,
			"ja",
		);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "closed",
			booking: { bookingId: "bk-2", status: "awaiting_approval" },
		});
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("errand の応答が失われ、errand 上でコード待ちならコード待ちにする", async () => {
		const errand = fakeErrand();
		errand.confirmBooking.mockRejectedValueOnce(new Error("connection reset"));
		errand.getBooking.mockResolvedValueOnce(
			booking({ status: "awaiting_code" }),
		);
		const { desk } = setup(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: { bookingId: "bk-1", status: "awaiting_code" },
		});
		expect(errand.prepareBooking).not.toHaveBeenCalled();
	});

	it("errand の応答が失われても確定していれば確定として扱う", async () => {
		const errand = fakeErrand();
		errand.confirmBooking.mockRejectedValueOnce(new Error("connection reset"));
		errand.getBooking.mockResolvedValueOnce(
			booking({ status: "booked", confirmationNumber: "R-9" }),
		);
		const { desk, calendar } = setup(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: { status: "booked", confirmationNumber: "R-9" },
		});
		expect(calendar.addEvent).toHaveBeenCalledOnce();
	});

	it("errand の応答が失われ、状態も分からなければ押し直させず確かめるよう伝える", async () => {
		const errand = fakeErrand();
		errand.confirmBooking.mockRejectedValueOnce(new Error("connection reset"));
		errand.getBooking.mockRejectedValue(new Error("binding down"));
		const { desk } = setup(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: { status: "failed" },
		});
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ kind: "closed" });
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("メールやカレンダーで失敗しても予約は確定のまま", async () => {
		const { desk, mailbox, calendar, screenshots } = setup();
		mailbox.findBookingConfirmation.mockRejectedValueOnce(
			new Error("Gmail down"),
		);
		calendar.addEvent.mockRejectedValueOnce(new Error("Calendar down"));
		screenshots.put.mockRejectedValueOnce(new Error("R2 down"));
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: {
				status: "booked",
				confirmationNumber: "R-123456",
				screenshotUrl: "https://snapshots.example.com/bk-1/prepared.png",
				mail: "failed",
				calendar: { state: "failed" },
			},
		});
	});

	it("Google を連携していなければ、メールは見つからず予定も入れない", async () => {
		const { desk, mailbox, calendar } = setup();
		mailbox.findBookingConfirmation.mockResolvedValueOnce(null);
		calendar.addEvent.mockResolvedValueOnce(null);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: { mail: "not_found", calendar: { state: "unavailable" } },
		});
	});

	it("探せるメールボックスが無ければメールを探さず、カレンダーが連携の無さを返せば、どちらも unavailable にする", async () => {
		const run = bookingsDatabase();
		const store = new BookingStore(run);
		const mailbox = { findBookingConfirmation: vi.fn(async () => null) };
		const calendar = {
			addEvent: vi.fn(async () => null),
			deleteEvent: vi.fn(async () => null),
		};
		const grants = vi.fn(async (_user: ChatUser) => ({
			mail: false,
			calendar: true,
		}));
		const desk = new BookingDesk({
			store,
			errand: fakeErrand(),
			screenshots: { put: async (id) => `https://snapshots.example.com/${id}` },
			mailbox,
			calendar,
			grants: { grants },
			locale: () => "ja",
		});
		store.create(firstBooking);

		const outcome = await desk.press(
			{ kind: "confirm", bookingId: "bk-1" },
			alice,
		);

		expect(grants).toHaveBeenCalledWith(alice);
		expect(mailbox.findBookingConfirmation).not.toHaveBeenCalled();
		expect(calendar.addEvent).toHaveBeenCalledOnce();
		expect(outcome).toMatchObject({
			booking: { mail: "unavailable", calendar: { state: "unavailable" } },
		});
		const card = cardText(
			bookingCard((outcome as { booking: BookingRecord }).booking, "ja"),
		);
		expect(card).toContain("メールを探せる連携が無いため");
		expect(card).toContain(bookingWords("ja").linkMail);
		expect(card).toContain(bookingWords("ja").relinkGoogle);
	});

	it("権限を読めなければ、メールと予定はそれぞれに任せる", async () => {
		const run = bookingsDatabase();
		const store = new BookingStore(run);
		const mailbox = {
			findBookingConfirmation: vi.fn(async () => ({ messageId: "m1" })),
		};
		const calendar = {
			addEvent: vi.fn(async () => ({ id: "evt1" })),
			deleteEvent: vi.fn(async () => true),
		};
		vi.spyOn(console, "error").mockImplementation(() => {});
		const desk = new BookingDesk({
			store,
			errand: fakeErrand(),
			screenshots: { put: async (id) => `https://snapshots.example.com/${id}` },
			mailbox,
			calendar,
			grants: {
				grants: async () => {
					throw new Error("D1 down");
				},
			},
			locale: () => "ja",
		});
		store.create(firstBooking);

		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: { mail: "matched", calendar: { state: "added" } },
		});
	});

	it("abort は cancelBooking で終わらせる", async () => {
		const { desk, errand } = setup();
		await expect(
			desk.press({ kind: "abort", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: { status: "cancelled" },
		});
		expect(errand.cancelBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(errand.confirmBooking).not.toHaveBeenCalled();
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ kind: "closed" });
		expect(errand.confirmBooking).not.toHaveBeenCalled();
	});

	it("cancelBooking が失敗しても、確定させないので取りやめにする", async () => {
		const errand = fakeErrand();
		errand.cancelBooking.mockRejectedValueOnce(new Error("binding down"));
		const { desk } = setup(errand);
		await expect(
			desk.press({ kind: "abort", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({ booking: { status: "cancelled" } });
	});
});

describe("英語のスレッドの BookingDesk", () => {
	it("カレンダーの予定を英語で書く", async () => {
		const { desk, calendar } = setup(fakeErrand(), "en");
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		const [, event] = calendar.addEvent.mock.calls[0];
		expect(event).toMatchObject({
			title: "鮨 さとう (2 people)",
			location: "鮨 さとう",
			description: [
				"Booking number: R-123456",
				"2 people, 山田 花子",
				"Requests: カウンター希望",
				details.storeUrl,
			].join("\n"),
		});
	});

	it("出し直した予約の notice と、予約できなかった理由を英語で残す", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "slot_changed",
			booking: booking({ id }),
			change: "The 19:30 slot was taken",
			alternatives: [
				{
					startsAt: "2026-12-24T20:00:00+09:00",
					seatType: "Counter",
					bookingUrl: "https://www.tablecheck.com/b",
				},
			],
			screenshot: PNG,
		}));
		const { desk } = setup(errand, "en");
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: {
				bookingId: "bk-2",
				notice: "The 19:30 slot was taken (seat in the new slot: Counter)",
			},
		});
		expect(errand.confirmBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "en");
		expect(errand.cancelBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "en");
		expect(errand.prepareBooking).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ startsAt: "2026-12-24T20:00:00+09:00" }),
			"en",
		);

		const lost = fakeErrand();
		lost.confirmBooking.mockRejectedValueOnce(new Error("connection reset"));
		lost.getBooking.mockRejectedValueOnce(new Error("binding down"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const other = setup(lost, "en");
		await expect(
			other.desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: {
				status: "failed",
				reason:
					"The connection to the booking site was cut, so it is not known whether the booking went through. Please check on the booking site or in the confirmation mail.",
			},
		});
	});

	it("コードを受け付けられなかったことと、取り消しを手で続けることを英語で伝える", async () => {
		const errand = fakeErrand(async (id) => ({
			kind: "needs_code",
			booking: booking({ id, status: "awaiting_code" }),
			channel: "sms",
			destination: "090-****-5678",
			screenshot: PNG,
		}));
		const { desk, store } = setup(errand, "en");
		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		await expect(
			desk.submitCode("bk-1", "000000", alice),
		).resolves.toMatchObject({
			kind: "updated",
			notice:
				"The booking site did not accept the code. Please check the code you received and reply with it again.",
		});
		expect(errand.submitCode).toHaveBeenCalledExactlyOnceWith(
			"bk-1",
			"000000",
			"en",
		);

		store.claimCode("bk-1");
		store.settle("bk-1", {
			status: "booked",
			confirmationNumber: "R-1",
			screenshotUrl: null,
		});
		errand.cancelBooking.mockResolvedValueOnce({
			kind: "handoff",
			reason: "login",
			url: "https://www.tablecheck.com/cancel",
			booking: null,
			screenshot: null,
		});
		await expect(desk.cancel("bk-1", alice)).resolves.toEqual({
			kind: "kept",
			booking: expect.objectContaining({ status: "booked" }),
			reason:
				"The cancellation has to be finished by hand on the booking site (This venue takes no guest bookings, so you need to log in to the booking site).",
			url: "https://www.tablecheck.com/cancel",
		});
		expect(errand.cancelBooking).toHaveBeenLastCalledWith("bk-1", "en");
	});
});

describe("BookingStore", () => {
	it("同じ予約 ID を2回作っても1件のまま", () => {
		const { store } = setup();
		const again = store.create({ ...firstBooking, venue: "別の店" });
		expect(again.venue).toBe("鮨 さとう");
		expect(again.cardMessageId).toBe("1700000000.000100");
	});

	it("空の店名は RangeError", () => {
		const store = new BookingStore(bookingsDatabase());
		expect(() => store.create({ ...firstBooking, venue: " " })).toThrow(
			RangeError,
		);
	});

	it("承認待ちでない予約は claim できない", () => {
		const { store } = setup();
		expect(store.claim("bk-1", "confirming")).not.toBeNull();
		expect(store.claim("bk-1", "confirming")).toBeNull();
		expect(store.claim("bk-1", "cancelling")).toBeNull();
	});

	it("引き継いだ予約は handed_off で記録し、押しても取り消しても何もしない", () => {
		const { store } = setup();
		const handedOff = store.recordHandoff({
			...firstBooking,
			bookingId: "handoff-1",
			handoffReason: "unsupported_site",
			url: "https://reserve.example.jp/shops/x",
			reason: null,
		});
		expect(handedOff).toMatchObject({
			status: "handed_off",
			handoff: {
				reason: "unsupported_site",
				url: "https://reserve.example.jp/shops/x",
			},
		});
		expect(cardText(bookingCard(handedOff, "ja"))).toContain(
			"https://reserve.example.jp/shops/x",
		);
		expect(store.claim("handoff-1", "confirming")).toBeNull();
		expect(store.claimCancel("handoff-1")).toBeNull();
		expect(
			store.recordHandoff({
				...firstBooking,
				bookingId: "handoff-1",
				venue: "別の店",
				handoffReason: "captcha",
				url: "https://example.com",
				reason: null,
			}).venue,
		).toBe("鮨 さとう");
	});
});

describe("R2BookingScreenshots と画像の route", () => {
	function bucket() {
		const objects = new Map<string, Uint8Array>();
		return {
			objects,
			async put(key: string, value: Uint8Array) {
				objects.set(key, value);
				return null;
			},
			async get(key: string) {
				const bytes = objects.get(key);
				return bytes === undefined
					? null
					: { body: new Blob([bytes]).stream() };
			},
		};
	}
	const NAME = "0f8fad5b-d9cb-469f-a165-70867728950e";

	it("推測できない名前で置き、Worker の URL から PNG として読める", async () => {
		const snapshots = bucket();
		const screenshots = new R2BookingScreenshots({
			bucket: snapshots,
			origin: "https://agent.example.com",
			newId: () => NAME,
		});

		const url = await screenshots.put("bk-1", PNG);

		expect(url).toBe(
			`https://agent.example.com${BOOKING_SCREENSHOT_PATH}/bk-1/${NAME}.png`,
		);
		expect(snapshots.objects.get(`bookings/bk-1/${NAME}.png`)).toEqual(PNG);
		const env = { SNAPSHOTS: snapshots } as unknown as Env;
		const routes = bookingScreenshotRoutes();
		const served = await routes.request(url, {}, env);
		expect(served.status).toBe(200);
		expect(served.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);

		for (const missing of [
			`${BOOKING_SCREENSHOT_PATH}/bk-1/${NAME.replace("0f", "1f")}.png`,
			`${BOOKING_SCREENSHOT_PATH}/bk-1/prepared.png`,
			`${BOOKING_SCREENSHOT_PATH}/..%2Fsecrets/${NAME}.png`,
		]) {
			const res = await routes.request(
				`https://agent.example.com${missing}`,
				{},
				env,
			);
			expect(res.status, missing).toBe(404);
		}
	});

	it("Worker の origin が分からなければ置かずに失敗する", async () => {
		const snapshots = bucket();
		const screenshots = new R2BookingScreenshots({
			bucket: snapshots,
			origin: null,
		});
		await expect(screenshots.put("bk-1", PNG)).rejects.toThrow("origin");
		expect(snapshots.objects.size).toBe(0);
	});
});

describe("nearestSlot と mailSender", () => {
	it("同じ近さなら早い枠を選ぶ", () => {
		const slot = (startsAt: string) => ({
			startsAt,
			seatType: null,
			bookingUrl: "https://example.com",
		});
		expect(
			nearestSlot("2026-12-24T19:30:00+09:00", [
				slot("2026-12-24T20:00:00+09:00"),
				slot("2026-12-24T19:00:00+09:00"),
				slot("not a time"),
			])?.startsAt,
		).toBe("2026-12-24T19:00:00+09:00");
		expect(nearestSlot("2026-12-24T19:30:00+09:00", [])).toBeNull();
	});

	it("TableCheck はそのドメインから、他は店のページのドメインから探す", () => {
		expect(mailSender("https://www.tablecheck.com/ja/shops/x")).toBe(
			"tablecheck.com",
		);
		expect(mailSender("https://www.example.co.jp/reserve")).toBe(
			"example.co.jp",
		);
	});
});

describe("handleBookingAction", () => {
	function event(
		actionId: string,
		value: string | undefined,
		userId = alice.userId,
	) {
		const edits: CardElement[] = [];
		const ephemerals: string[] = [];
		const posts: string[] = [];
		const actionEvent: BookingActionEvent = {
			actionId,
			value,
			user: { userId },
			threadId: "slack:C1:1.0",
			messageId: "1700000000.000100",
			adapter: {
				name: "slack",
				async editMessage(_threadId, _messageId, message) {
					edits.push(message);
				},
			},
			thread: {
				async post(message) {
					posts.push(message);
				},
				async postEphemeral(_user, message) {
					ephemerals.push(message);
				},
			},
		};
		return { actionEvent, edits, ephemerals, posts };
	}

	const confirmValue = JSON.stringify({ kind: "confirm", bookingId: "bk-1" });

	it("予約カードのボタンでなければ false を返し、何もしない", async () => {
		const { desk } = setup();
		const press = vi.fn(desk.press.bind(desk));
		const { actionEvent } = event("decision:0", confirmValue);
		await expect(handleBookingAction(actionEvent, press, "ja")).resolves.toBe(
			false,
		);
		expect(press).not.toHaveBeenCalled();
	});

	it("本人以外が押すと、押した人にだけ断りを伝え、カードは変えない", async () => {
		const { desk } = setup();
		const { actionEvent, edits, ephemerals } = event(
			"booking:confirm",
			confirmValue,
			bob.userId,
		);
		await expect(
			handleBookingAction(
				actionEvent,
				(payload, user) => desk.press(payload, user),
				"ja",
			),
		).resolves.toBe(true);
		expect(edits).toEqual([]);
		expect(ephemerals).toHaveLength(1);
		expect(ephemerals[0]).toContain("<@U1>");
	});

	it("押されたら結果でカードを描き直し、2回目は押した人に伝える", async () => {
		const { desk, errand } = setup();
		const press: PressBookingButton = (payload, user) =>
			desk.press(payload, user);
		const first = event("booking:confirm", confirmValue);
		await handleBookingAction(first.actionEvent, press, "ja");
		expect(first.edits).toHaveLength(1);
		expect(cardText(first.edits[0])).toContain("予約番号: R-123456");
		expect(first.ephemerals).toEqual([]);

		const second = event("booking:confirm", confirmValue);
		await handleBookingAction(second.actionEvent, press, "ja");
		expect(second.edits).toHaveLength(1);
		expect(second.ephemerals).toEqual(["この予約はもう承認を待っていません"]);
		expect(second.posts).toEqual([]);
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("確定したらスレッドに予約番号とカレンダーのリンクを報告する", async () => {
		const { desk } = setup();
		const { actionEvent, posts } = event("booking:confirm", confirmValue);
		await handleBookingAction(
			actionEvent,
			(payload, user) => desk.press(payload, user),
			"ja",
		);
		expect(posts).toHaveLength(1);
		expect(posts[0]).toContain(
			"<@U1> 鮨 さとう 2026-12-24（木）19:30 2名の予約が確定しました",
		);
		expect(posts[0]).toContain("予約番号: R-123456");
		expect(posts[0]).toContain("https://calendar.google.com/event?eid=1");
	});

	it("カードを描き直せなくても、確定の報告はスレッドに出す", async () => {
		const { desk } = setup();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { actionEvent, posts } = event("booking:confirm", confirmValue);
		actionEvent.adapter.editMessage = async () => {
			throw new Error("message_not_found");
		};
		await expect(
			handleBookingAction(
				actionEvent,
				(payload, user) => desk.press(payload, user),
				"ja",
			),
		).resolves.toBe(true);
		expect(posts[0]).toContain("予約番号: R-123456");
	});

	it("やめたときは報告しない", async () => {
		const { desk } = setup();
		const { actionEvent, posts, edits } = event(
			"booking:abort",
			JSON.stringify({ kind: "abort", bookingId: "bk-1" }),
		);
		await handleBookingAction(
			actionEvent,
			(payload, user) => desk.press(payload, user),
			"ja",
		);
		expect(cardText(edits[0])).toContain("予約はしていません");
		expect(posts).toEqual([]);
	});

	it("英語のスレッドでは、描き直すカード・確定の報告・押した人への断りを英語で出す", async () => {
		const { desk } = setup(fakeErrand(), "en");
		const press: PressBookingButton = (payload, user) =>
			desk.press(payload, user);
		const first = event("booking:confirm", confirmValue);
		await handleBookingAction(first.actionEvent, press, "en");
		expect(cardText(first.edits[0])).toContain(
			"✅ The booking is confirmed. Booking number: R-123456",
		);
		expect(first.posts[0]).toBe(
			[
				"✅ <@U1> Your booking at 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people is confirmed.",
				"Booking number: R-123456",
				"📧 The confirmation mail has arrived.",
				"📅 Added the event to your calendar: https://calendar.google.com/event?eid=1",
			].join("\n"),
		);

		const second = event("booking:confirm", confirmValue);
		await handleBookingAction(second.actionEvent, press, "en");
		expect(second.ephemerals).toEqual([
			"This booking is no longer waiting for approval.",
		]);

		const stranger = event("booking:confirm", confirmValue, bob.userId);
		await handleBookingAction(stranger.actionEvent, press, "en");
		expect(stranger.ephemerals).toEqual([
			"Only <@U1>, who asked for this booking, can decide on it.",
		]);
	});
});

describe("途中で止まった予約の合わせ直し", () => {
	/** A desk whose store and desk share a clock that only `advance` moves, with the notices it schedules. */
	function stalled(errand = fakeErrand()) {
		let clock = Date.parse("2026-12-01T10:00:00+09:00");
		const store = new BookingStore(bookingsDatabase(), () => clock);
		const calendar = {
			addEvent: vi.fn(
				async (_user: ChatUser, _event: unknown) =>
					({ id: "evt0123" }) as { id: string; htmlLink?: string } | null,
			),
			deleteEvent: vi.fn(
				async (_user: ChatUser, _eventId: string) => true as boolean | null,
			),
		};
		const scheduleNotice = vi.fn(
			async (_at: Date, _payload: { kind: string; bookingId: string }) => {},
		);
		const deps = {
			store,
			errand,
			screenshots: {
				put: vi.fn(
					async (id: string, _png: Uint8Array) =>
						`https://snapshots.example.com/${id}.png`,
				),
			},
			mailbox: {
				findBookingConfirmation: vi.fn(
					async (_user: ChatUser, _query: unknown) =>
						({ messageId: "18c0ffee" }) as { messageId: string } | null,
				),
			},
			calendar,
			scheduleNotice,
			now: () => clock,
		};
		const desk = new BookingDesk({ ...deps, locale: () => "ja" });
		store.create(firstBooking);
		return {
			deps,
			store,
			desk,
			errand,
			calendar,
			scheduleNotice,
			advance: (ms: number) => {
				clock += ms;
			},
		};
	}

	it("押したときに、10 分後の見直しを予約する", async () => {
		const { desk, scheduleNotice } = stalled();
		const pressedAt = Date.parse("2026-12-01T10:00:00+09:00");

		await desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);

		expect(scheduleNotice).toHaveBeenCalledWith(
			new Date(pressedAt + BOOKING_UNSETTLED_MS),
			{ kind: BOOKING_CHECK_KIND, bookingId: "bk-1" },
		);
	});

	it("確定中のまま 10 分過ぎ、errand が予約済みなら予約番号つきの確定にし、リマインダーとカレンダーを足す", async () => {
		const { desk, store, errand, calendar, scheduleNotice, advance } =
			stalled();
		store.claim("bk-1", "confirming");
		errand.getBooking.mockResolvedValue(
			booking({ status: "booked", confirmationNumber: "R-77" }),
		);

		advance(BOOKING_UNSETTLED_MS - 1);
		await expect(desk.reconcile("bk-1")).resolves.toBeNull();
		expect(errand.getBooking).not.toHaveBeenCalled();

		advance(1);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			kind: "updated",
			booking: {
				status: "booked",
				confirmationNumber: "R-77",
				calendar: { state: "added", eventId: "evt0123" },
			},
		});
		expect(errand.confirmBooking).not.toHaveBeenCalled();
		expect(calendar.addEvent).toHaveBeenCalledOnce();
		expect(scheduleNotice).toHaveBeenCalledWith(expect.any(Date), {
			kind: BOOKING_REMINDER_KIND,
			bookingId: "bk-1",
		});
		await expect(desk.reconcile("bk-1")).resolves.toBeNull();
	});

	it("errand もまだ確定中なら、確定中のまま待つ", async () => {
		const { desk, store, errand, advance } = stalled();
		store.claim("bk-1", "confirming");
		errand.getBooking.mockResolvedValue(booking({ status: "confirming" }));
		advance(BOOKING_UNSETTLED_MS);

		await expect(desk.reconcile("bk-1")).resolves.toBeNull();

		expect(store.find("bk-1")?.status).toBe("confirming");
	});

	it("errand が失敗を返せば失敗にし、もう一度予約を準備できる", async () => {
		const { deps, desk, store, errand, advance } = stalled();
		store.claim("bk-1", "confirming");
		errand.getBooking.mockResolvedValue(
			booking({ status: "failed", reason: "空席がなくなりました" }),
		);
		advance(BOOKING_UNSETTLED_MS);

		await expect(desk.reconcile("bk-1")).resolves.toMatchObject({
			status: "failed",
			reason: "空席がなくなりました",
		});
		await expect(desk.reconcileAll()).resolves.toEqual([]);
		expect(errand.getBooking).toHaveBeenCalledOnce();

		const output = await bookingToolOver(deps).run(
			{
				operation: "prepare",
				venue: "鮨 さとう",
				store_url: details.storeUrl,
				starts_at: details.startsAt,
				party_size: 2,
				name: details.name,
				phone: details.phone,
				email: details.email,
			},
			{ threadId: "slack:C0DEV:1.0", user: alice, locale: "ja" } as never,
		);
		expect(output).toMatchObject({
			status: "awaiting_approval",
			booking_id: "bk-2",
		});
		expect(store.find("bk-2")?.status).toBe("awaiting_approval");
	});

	it("応答が失われて失敗にした予約も、errand が予約済みなら確定に直す", async () => {
		const errand = fakeErrand();
		errand.confirmBooking.mockRejectedValueOnce(new Error("connection reset"));
		errand.getBooking.mockRejectedValueOnce(new Error("binding down"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { desk, calendar } = stalled(errand);
		await expect(
			desk.press({ kind: "confirm", bookingId: "bk-1" }, alice),
		).resolves.toMatchObject({
			booking: { status: "failed", reason: bookingWords("ja").confirmLost },
		});

		errand.getBooking.mockResolvedValueOnce(booking({ status: "confirming" }));
		await expect(desk.reconcileAll()).resolves.toEqual([]);

		errand.getBooking.mockResolvedValueOnce(
			booking({ status: "booked", confirmationNumber: "R-55" }),
		);
		await expect(desk.reconcileAll()).resolves.toMatchObject([
			{ bookingId: "bk-1", status: "booked", confirmationNumber: "R-55" },
		]);
		expect(calendar.addEvent).toHaveBeenCalledOnce();
		expect(errand.confirmBooking).toHaveBeenCalledOnce();
	});

	it("確定済みの取り消し中に止まれば、errand が取り消していれば取り消しに、していなければ確定済みに戻す", async () => {
		const cancelled = stalled();
		await cancelled.desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		cancelled.store.claimCancel("bk-1");
		cancelled.errand.getBooking.mockResolvedValue(
			booking({ status: "cancelled", confirmationNumber: "R-123456" }),
		);
		cancelled.advance(BOOKING_UNSETTLED_MS);

		await expect(cancelled.desk.reconcile("bk-1")).resolves.toMatchObject({
			status: "cancelled",
			confirmationNumber: "R-123456",
		});
		expect(cancelled.calendar.deleteEvent).toHaveBeenCalledWith(
			alice,
			"evt0123",
		);

		const kept = stalled();
		await kept.desk.press({ kind: "confirm", bookingId: "bk-1" }, alice);
		kept.store.claimCancel("bk-1");
		kept.errand.getBooking.mockResolvedValue(
			booking({ status: "booked", confirmationNumber: "R-123456" }),
		);
		kept.advance(BOOKING_UNSETTLED_MS);

		await expect(
			bookingToolOver(kept.deps).run(
				{ operation: "cancel", booking_id: "bk-1" },
				{
					threadId: "slack:C0DEV:1.0",
					user: alice,
					locale: "ja",
				} as never,
			),
		).resolves.toMatchObject({ status: "cancelled", booking_id: "bk-1" });
		expect(kept.errand.cancelBooking).toHaveBeenCalledExactlyOnceWith(
			"bk-1",
			"ja",
		);
	});

	it("「やめる」の途中で止まった承認待ちの予約は、errand で取りやめて取り消しにする", async () => {
		const { desk, store, errand, advance } = stalled();
		store.claim("bk-1", "cancelling");
		errand.getBooking.mockResolvedValue(booking());
		advance(BOOKING_UNSETTLED_MS);

		const posted: unknown[] = [];
		await handleBookingCheck(
			(id) => desk.reconcile(id),
			() => "ja",
			{ kind: BOOKING_CHECK_KIND, bookingId: "bk-1" },
			{
				posts: async (posts) => {
					posted.push(...posts);
				},
			},
		);

		expect(errand.cancelBooking).toHaveBeenCalledExactlyOnceWith("bk-1", "ja");
		expect(store.find("bk-1")?.status).toBe("cancelled");
		expect(posted).toEqual([{ kind: "booking", booking: store.find("bk-1") }]);
	});
});
