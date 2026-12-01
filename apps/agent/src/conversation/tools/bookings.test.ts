import type {
	Booking,
	BookingDetails,
	CancelBookingResult,
	CompleteBookingResult,
	ErrandService,
	PrepareBookingResult,
	SearchSlotsResult,
	SlotQuery,
} from "@agent/errand-contract";
import { describe, expect, it, vi } from "vitest";
import { bookedReport } from "../../bookings/card";
import { BookingStore } from "../../bookings/store";
import {
	alice,
	bob,
	fakeUsers,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { cancelBookingTool } from "./cancel-booking";
import { prepareBookingTool } from "./prepare-booking";
import { searchBookingSlotsTool } from "./search-booking-slots";
import { submitBookingCodeTool } from "./submit-booking-code";

const STORE_URL = "https://www.tablecheck.com/ja/shops/sushi-sato/reserve";
const NOW = Date.parse("2026-12-01T10:00:00+09:00");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const details: BookingDetails = {
	storeUrl: STORE_URL,
	startsAt: "2026-12-24T19:30:00+09:00",
	partySize: 2,
	name: "山田 花子",
	phone: "090-1234-5678",
	email: "hanako@example.com",
	requests: null,
};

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

/** An errand that books everything, with every call recorded; tests replace the answers they need. */
function fakeErrand() {
	return {
		searchSlots: vi.fn(
			async (_query: SlotQuery): Promise<SearchSlotsResult> => ({
				kind: "ok",
				slots: [
					{
						startsAt: "2026-12-24T18:00:00+09:00",
						seatType: "カウンター",
						bookingUrl: `${STORE_URL}?start_at=1800`,
					},
					{
						startsAt: "2026-12-24T21:00:00+09:00",
						seatType: null,
						bookingUrl: `${STORE_URL}?start_at=2100`,
					},
				],
			}),
		),
		prepareBooking: vi.fn(
			async (input: BookingDetails): Promise<PrepareBookingResult> => ({
				kind: "ok",
				booking: booking({ details: input }),
				screenshot: PNG,
			}),
		),
		confirmBooking: vi.fn(
			async (id: string): Promise<CompleteBookingResult> => ({
				kind: "ok",
				booking: booking({ id, status: "booked", confirmationNumber: "R-1" }),
				screenshot: PNG,
			}),
		),
		submitCode: vi.fn(
			async (id: string, _code: string): Promise<CompleteBookingResult> => ({
				kind: "ok",
				booking: booking({
					id,
					status: "booked",
					confirmationNumber: "R-123456",
				}),
				screenshot: PNG,
			}),
		),
		cancelBooking: vi.fn(
			async (id: string): Promise<CancelBookingResult> => ({
				kind: "ok",
				booking: booking({ id, status: "cancelled" }),
				screenshot: null,
			}),
		),
		getBooking: vi.fn(async (_id: string): Promise<Booking | null> => null),
	} satisfies ErrandService;
}

function setup() {
	const run = threadDatabase();
	let clock = NOW;
	const store = new BookingStore(run, () => clock++);
	const errand = fakeErrand();
	const screenshots = {
		put: vi.fn(
			async (id: string, _png: Uint8Array) =>
				`https://snapshots.example.com/${id}.png`,
		),
	};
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
	const users = fakeUsers();
	const deskDeps = { store, errand, screenshots, mailbox, calendar, users };
	return {
		store,
		errand,
		screenshots,
		mailbox,
		calendar,
		deskDeps,
		users,
		context: (user: ChatUser = alice) =>
			({ threadId: "slack:C0DEV:1.0", user }) as unknown as ToolContext,
	};
}

type Setup = ReturnType<typeof setup>;

/** Records booking `id` for alice, awaiting approval. */
function prepared({ store }: Setup, id = "bk-1", requestedBy = alice) {
	return store.create({
		bookingId: id,
		requestedBy,
		venue: "鮨 さとう",
		details,
		screenshotUrl: null,
	});
}

/** Records booking `id` for alice, waiting for the code sent by SMS. */
function awaitingCode(env: Setup, id = "bk-1", requestedBy = alice) {
	prepared(env, id, requestedBy);
	env.store.claim(id, "confirming");
	return env.store.settle(id, {
		status: "awaiting_code",
		channel: "sms",
		destination: "090-****-5678",
		screenshotUrl: null,
	});
}

/** Records booking `id` for alice, booked as R-123456 and put on the calendar as evt0123. */
function booked(env: Setup, id = "bk-1") {
	prepared(env, id);
	env.store.claim(id, "confirming");
	env.store.settle(id, {
		status: "booked",
		confirmationNumber: "R-123456",
		screenshotUrl: null,
	});
	return env.store.noteFollowUp(id, {
		mail: "matched",
		calendar: { state: "added", eventId: "evt0123", url: null },
	});
}

describe("予約の tool の定義", () => {
	it("4 つとも登録でき、prepare_booking の説明は確定をボタンだけに任せる", () => {
		const env = setup();
		const definitions = new ToolRegistry()
			.register(
				searchBookingSlotsTool({
					users: env.users,
					errand: env.errand,
					calendar: { busyIntervals: async () => null },
				}),
			)
			.register(
				prepareBookingTool({
					...env.deskDeps,
					googleAccounts: { find: async () => null },
				}),
			)
			.register(submitBookingCodeTool(env.deskDeps))
			.register(cancelBookingTool(env.deskDeps))
			.definitions();

		expect(definitions.map((definition) => definition.name)).toEqual([
			"search_booking_slots",
			"prepare_booking",
			"submit_booking_code",
			"cancel_booking",
		]);
		const prepare = definitions[1];
		expect(prepare?.description).toContain("It does NOT book");
		expect(prepare?.description).toContain("never take");
	});
});

describe("search_booking_slots", () => {
	function tool(
		env: Setup,
		busyIntervals: (
			user: ChatUser,
			range: { from: number; to: number },
		) => Promise<{ start: number; end: number }[] | null> = async () => [],
	) {
		const calendar = { busyIntervals: vi.fn(busyIntervals) };
		return {
			calendar,
			search: searchBookingSlotsTool({
				users: env.users,
				errand: env.errand,
				calendar,
			}),
		};
	}

	const input = {
		store_url: STORE_URL,
		date: "2026-12-24",
		time_from: "18:00",
		time_to: "21:00",
		party_size: 2,
	};

	it("errand で空きを探し、依頼者の予定と重なる枠に印をつける", async () => {
		const env = setup();
		const { search, calendar } = tool(env, async () => [
			{
				start: Date.parse("2026-12-24T19:00:00+09:00"),
				end: Date.parse("2026-12-24T20:00:00+09:00"),
			},
		]);

		const output = await search.run(input, env.context());

		expect(env.errand.searchSlots).toHaveBeenCalledWith({
			site: "tablecheck",
			storeUrl: STORE_URL,
			date: "2026-12-24",
			timeRange: { from: "18:00", to: "21:00" },
			partySize: 2,
		});
		expect(calendar.busyIntervals).toHaveBeenCalledWith(alice, {
			from: Date.parse("2026-12-24T18:00:00+09:00"),
			to: Date.parse("2026-12-24T23:00:00+09:00"),
		});
		expect(output).toEqual({
			status: "found",
			calendar: "checked",
			slots: [
				{
					starts_at: "2026-12-24T18:00:00+09:00",
					seat_type: "カウンター",
					booking_url: `${STORE_URL}?start_at=1800`,
					overlaps_calendar: true,
				},
				{
					starts_at: "2026-12-24T21:00:00+09:00",
					seat_type: null,
					booking_url: `${STORE_URL}?start_at=2100`,
					overlaps_calendar: false,
				},
			],
		});
	});

	it("Google が紐付いていない・読めないときは印をつけずに枠を返す", async () => {
		const env = setup();
		const unlinked = await tool(env, async () => null).search.run(
			input,
			env.context(),
		);
		expect(unlinked).toMatchObject({
			status: "found",
			calendar: "not_linked",
		});
		const failing = await tool(env, async () => {
			throw new Error("Google is down");
		}).search.run(input, env.context());
		expect(failing).toMatchObject({ status: "found", calendar: "failed" });
		for (const output of [unlinked, failing]) {
			if (output.status !== "found") {
				throw new Error("not found");
			}
			expect(output.slots.map((slot) => slot.overlaps_calendar)).toEqual([
				null,
				null,
			]);
		}
	});

	it("空きが無ければカレンダーは読まない", async () => {
		const env = setup();
		env.errand.searchSlots.mockResolvedValueOnce({ kind: "ok", slots: [] });
		const { search, calendar } = tool(env);

		await expect(search.run(input, env.context())).resolves.toEqual({
			status: "found",
			slots: [],
			calendar: null,
		});
		expect(calendar.busyIntervals).not.toHaveBeenCalled();
	});

	it.each<[string, Partial<typeof input>, string]>([
		["扱えないサイト", { store_url: "https://example.com/shop" }, "TableCheck"],
		["日付の形", { date: "12/24" }, "YYYY-MM-DD"],
		["無い日付", { date: "2026-02-30" }, "という日付はありません"],
		["時刻の形", { time_from: "7pm" }, "HH:MM"],
		["時間帯の順", { time_from: "21:00", time_to: "18:00" }, "より後"],
		["人数", { party_size: 0 }, "人数"],
	])("%s が正しくなければ errand を呼ばずに断る", async (_, patch, message) => {
		const env = setup();
		const { search } = tool(env);

		await expect(
			search.run({ ...input, ...patch }, env.context()),
		).rejects.toThrow(message);
		expect(env.errand.searchSlots).not.toHaveBeenCalled();
	});

	it("登録していない人には使わせない", async () => {
		const env = setup();
		await expect(
			tool(env).search.run(input, env.context(mallory)),
		).rejects.toThrow(NOT_REGISTERED_REASON);
		expect(env.errand.searchSlots).not.toHaveBeenCalled();
	});

	it("handoff なら予約ページのリンクを返し、failed なら理由で断る", async () => {
		const env = setup();
		const { search } = tool(env);
		env.errand.searchSlots.mockResolvedValueOnce({
			kind: "handoff",
			reason: "captcha",
			url: `${STORE_URL}?num_people=2`,
			booking: null,
			screenshot: null,
		});
		const output = await search.run(input, env.context());
		expect(output).toMatchObject({
			status: "handed_off",
			url: `${STORE_URL}?num_people=2`,
		});
		expect(output.status === "handed_off" && output.reply).toContain(
			`${STORE_URL}?num_people=2`,
		);

		env.errand.searchSlots.mockResolvedValueOnce({
			kind: "failed",
			reason: "店のページが見つかりません",
			booking: null,
			screenshot: null,
		});
		await expect(search.run(input, env.context())).rejects.toThrow(
			"店のページが見つかりません",
		);
	});
});

describe("prepare_booking", () => {
	function tool(env: Setup, googleEmail: string | null = "a@example.com") {
		const googleAccounts = {
			find: vi.fn(async (_user: ChatUser) =>
				googleEmail === null ? null : { googleEmail },
			),
		};
		return {
			googleAccounts,
			prepare: prepareBookingTool({
				users: env.users,
				errand: env.errand,
				store: env.store,
				screenshots: env.screenshots,
				googleAccounts,
				now: () => NOW,
			}),
		};
	}

	const input = {
		venue: " 鮨 さとう ",
		store_url: STORE_URL,
		starts_at: "2026-12-24T19:30:00+09:00",
		party_size: 2,
		name: "山田 花子",
		phone: "090-1234-5678",
	};

	it("確定せずに承認待ちで記録し、承認カードを posts で返す", async () => {
		const env = setup();
		const { prepare, googleAccounts } = tool(env);

		const output = await prepare.run(input, env.context());

		expect(googleAccounts.find).toHaveBeenCalledWith(alice);
		expect(env.errand.prepareBooking).toHaveBeenCalledWith({
			...details,
			email: "a@example.com",
		});
		expect(env.errand.confirmBooking).not.toHaveBeenCalled();
		const recorded = env.store.find("bk-1");
		expect(recorded).toMatchObject({
			status: "awaiting_approval",
			requestedBy: alice,
			venue: "鮨 さとう",
			screenshotUrl: "https://snapshots.example.com/bk-1.png",
			details: { email: "a@example.com" },
		});
		expect(output).toEqual({
			status: "awaiting_approval",
			booking_id: "bk-1",
			reply: expect.stringContaining("「予約する」を押してください"),
			posts: [{ kind: "booking", booking: recorded }],
		});
		if (output.status !== "awaiting_approval") {
			throw new Error("not awaiting approval");
		}
		expect(output.reply).toContain("まだ予約は確定していません");
	});

	it("メールが渡されればそれを使い、Google を読まない", async () => {
		const env = setup();
		const { prepare, googleAccounts } = tool(env);

		await prepare.run(
			{ ...input, email: "hanako@example.com", requests: " 記念日 " },
			env.context(),
		);

		expect(googleAccounts.find).not.toHaveBeenCalled();
		expect(env.errand.prepareBooking).toHaveBeenCalledWith({
			...details,
			requests: "記念日",
		});
	});

	it("メールが渡されず Google も紐付いていなければ断る", async () => {
		const env = setup();

		await expect(
			tool(env, null).prepare.run(input, env.context()),
		).rejects.toThrow("予約に使うメールアドレスが分かりません");
		expect(env.errand.prepareBooking).not.toHaveBeenCalled();
	});

	it.each<[string, Record<string, unknown>, string]>([
		["時差の無い日時", { starts_at: "2026-12-24T19:30" }, "時差つき"],
		["過ぎた日時", { starts_at: "2026-11-30T19:30:00+09:00" }, "過ぎています"],
		["電話番号", { phone: "なし" }, "電話番号として読めません"],
		["メール", { email: "hanako" }, "メールアドレスとして読めません"],
		["名前", { name: " " }, "予約者の名前が空です"],
	])("%s が正しくなければ errand を呼ばずに断る", async (_, patch, message) => {
		const env = setup();

		await expect(
			tool(env).prepare.run(
				{ ...input, ...patch } as typeof input,
				env.context(),
			),
		).rejects.toThrow(message);
		expect(env.errand.prepareBooking).not.toHaveBeenCalled();
	});

	it("枠が埋まっていたら errand の予約を取りやめ、空いている枠を返す", async () => {
		const env = setup();
		env.errand.prepareBooking.mockResolvedValueOnce({
			kind: "slot_changed",
			booking: booking(),
			change: "19:30 の枠が埋まりました",
			alternatives: [
				{
					startsAt: "2026-12-24T20:00:00+09:00",
					seatType: "個室",
					bookingUrl: `${STORE_URL}?start_at=2000`,
				},
			],
			screenshot: PNG,
		});

		const output = await tool(env).prepare.run(input, env.context());

		expect(output).toEqual({
			status: "slot_changed",
			change: "19:30 の枠が埋まりました",
			alternatives: [
				{ starts_at: "2026-12-24T20:00:00+09:00", seat_type: "個室" },
			],
		});
		expect(env.errand.cancelBooking).toHaveBeenCalledWith("bk-1");
		expect(env.store.find("bk-1")).toBeNull();
	});

	it("handoff なら引き継いだ予約として記録し、予約ページのリンクつきのカードを posts で返す", async () => {
		const env = setup();
		env.errand.prepareBooking.mockResolvedValueOnce({
			kind: "handoff",
			reason: "unsupported_site",
			url: STORE_URL,
			booking: null,
			screenshot: null,
		});

		const output = await tool(env).prepare.run(input, env.context());

		expect(output).toMatchObject({ status: "handed_off", url: STORE_URL });
		expect(output.status === "handed_off" && output.reply).toContain(
			"まだ対応していません",
		);
		expect(env.store.inStatus(["awaiting_approval"])).toEqual([]);
		const [handedOff] = env.store.inStatus(["handed_off"]);
		expect(handedOff).toMatchObject({
			requestedBy: alice,
			venue: "鮨 さとう",
			handoff: { reason: "unsupported_site", url: STORE_URL },
			details: { partySize: 2 },
		});
		expect(handedOff?.bookingId).toMatch(/^handoff-/);
		expect(output.status === "handed_off" && output.posts).toEqual([
			{ kind: "booking", booking: handedOff },
		]);
	});

	it("errand に届かなければ、言い直せる理由で断る", async () => {
		const env = setup();
		env.errand.prepareBooking.mockRejectedValueOnce(new Error("RPC failed"));
		const { prepare } = tool(env);

		await expect(prepare.run(input, env.context())).rejects.toThrow(
			"予約サイトを操作する仕組みにつながらず",
		);
	});
});

describe("submit_booking_code", () => {
	it("awaiting_code の予約にコードを送り、確定したカードを posts で返す", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitBookingCodeTool(env.deskDeps);

		const output = await submit.run({ code: " １２３ ４５６ " }, env.context());

		expect(env.errand.submitCode).toHaveBeenCalledWith("bk-1", "123456");
		expect(env.calendar.addEvent).toHaveBeenCalledOnce();
		const recorded = env.store.find("bk-1");
		expect(recorded).toMatchObject({
			status: "booked",
			confirmationNumber: "R-123456",
			mail: "matched",
		});
		expect(output).toEqual({
			status: "booked",
			booking_id: "bk-1",
			reply: recorded === null ? "" : bookedReport(recorded),
			posts: [{ kind: "booking", booking: recorded }],
		});
		expect(output.reply).toContain("予約番号: R-123456");
		expect(output.reply).toContain(
			"📅 カレンダーに予定を入れました https://calendar.google.com/event?eid=1",
		);
	});

	it("Google の連携に Gmail と Calendar の権限が無ければ、照合と予定を飛ばして連携のやり直しを伝える", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitBookingCodeTool({
			...env.deskDeps,
			grants: { grants: async () => ({ mail: false, calendar: false }) },
		});

		const output = await submit.run({ code: "123456" }, env.context());

		expect(env.mailbox.findBookingConfirmation).not.toHaveBeenCalled();
		expect(env.calendar.addEvent).not.toHaveBeenCalled();
		expect(env.store.find("bk-1")).toMatchObject({
			status: "booked",
			mail: "unavailable",
			calendar: { state: "unavailable" },
		});
		expect(output.reply).toContain("「Google と連携して」");
		});
	});

	it("awaiting_code でない予約へのコードは errand に送らずに断る", async () => {
		const env = setup();
		prepared(env);
		const submit = submitBookingCodeTool(env.deskDeps);

		await expect(
			submit.run({ code: "123456", booking_id: "bk-1" }, env.context()),
		).rejects.toThrow(
			"確認コードを待っていません（カードの承認を待っています）",
		);
		await expect(submit.run({ code: "123456" }, env.context())).rejects.toThrow(
			"確認コードを待っている予約はありません",
		);
		expect(env.errand.submitCode).not.toHaveBeenCalled();
		expect(env.store.find("bk-1")?.status).toBe("awaiting_approval");
	});

	it("依頼者でない人のコードは送らない", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitBookingCodeTool(env.deskDeps);

		await expect(
			submit.run({ code: "123456" }, env.context(bob)),
		).rejects.toThrow("あなたの確認コードを待っている予約はありません");
		await expect(
			submit.run({ code: "123456", booking_id: "bk-1" }, env.context(bob)),
		).rejects.toThrow("依頼した <@U1> だけ");
		expect(env.errand.submitCode).not.toHaveBeenCalled();
	});

	it("コードが違えば、もう一度コードを待つ", async () => {
		const env = setup();
		awaitingCode(env);
		env.errand.submitCode.mockResolvedValueOnce({
			kind: "needs_code",
			booking: booking({ status: "awaiting_code" }),
			channel: "sms",
			destination: "090-****-5678",
			screenshot: PNG,
		});
		const submit = submitBookingCodeTool(env.deskDeps);

		const output = await submit.run({ code: "000000" }, env.context());

		expect(output).toMatchObject({ status: "awaiting_code" });
		expect(output.reply).toContain("コードを受け付けませんでした");
		expect(env.store.find("bk-1")?.status).toBe("awaiting_code");
	});

	it("コードを待つ予約が2件あれば、どれか聞くよう断る", async () => {
		const env = setup();
		awaitingCode(env, "bk-1");
		awaitingCode(env, "bk-2");
		const submit = submitBookingCodeTool(env.deskDeps);

		await expect(submit.run({ code: "123456" }, env.context())).rejects.toThrow(
			"2 件あります",
		);
		expect(env.errand.submitCode).not.toHaveBeenCalled();
	});

	it("コードの形でなければ断る", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitBookingCodeTool(env.deskDeps);

		await expect(
			submit.run({ code: "コードは123456です" }, env.context()),
		).rejects.toThrow("確認コードとして読めません");
		expect(env.errand.submitCode).not.toHaveBeenCalled();
	});

	it("送った後に応答が失われたら、errand に今の状態を聞いて記録する", async () => {
		const env = setup();
		awaitingCode(env);
		env.errand.submitCode.mockRejectedValueOnce(new Error("RPC failed"));
		env.errand.getBooking.mockResolvedValueOnce(
			booking({ status: "booked", confirmationNumber: "R-9" }),
		);
		const submit = submitBookingCodeTool(env.deskDeps);

		const output = await submit.run({ code: "123456" }, env.context());

		expect(output).toMatchObject({ status: "booked" });
		expect(env.store.find("bk-1")?.confirmationNumber).toBe("R-9");
	});
});

describe("cancel_booking", () => {
	it("確定済みの予約をサイトで取り消し、カレンダーの予定を消す", async () => {
		const env = setup();
		booked(env);
		const cancel = cancelBookingTool(env.deskDeps);

		const output = await cancel.run({}, env.context());

		expect(env.errand.cancelBooking).toHaveBeenCalledWith("bk-1");
		expect(env.calendar.deleteEvent).toHaveBeenCalledWith(alice, "evt0123");
		const recorded = env.store.find("bk-1");
		expect(recorded).toMatchObject({
			status: "cancelled",
			confirmationNumber: "R-123456",
		});
		expect(output).toEqual({
			status: "cancelled",
			booking_id: "bk-1",
			reply: expect.stringContaining("予約番号: R-123456"),
			posts: [{ kind: "booking", booking: recorded }],
		});
		expect(output.reply).toContain("カレンダーの予定も消しました");
	});

	it("承認待ちの予約は取りやめ、カレンダーには触れない", async () => {
		const env = setup();
		prepared(env);
		const cancel = cancelBookingTool(env.deskDeps);

		const output = await cancel.run({ booking_id: "bk-1" }, env.context());

		expect(output).toMatchObject({ status: "cancelled" });
		expect(output.reply).not.toContain("カレンダー");
		expect(env.calendar.deleteEvent).not.toHaveBeenCalled();
		expect(env.store.find("bk-1")?.status).toBe("cancelled");
	});

	it("サイトで取り消せなければ確定済みのまま残し、理由と予約ページを返す", async () => {
		const env = setup();
		booked(env);
		env.errand.cancelBooking.mockResolvedValueOnce({
			kind: "handoff",
			reason: "login",
			url: `${STORE_URL}/cancel`,
			booking: null,
			screenshot: null,
		});
		const cancel = cancelBookingTool(env.deskDeps);

		const output = await cancel.run({}, env.context());

		expect(output).toMatchObject({ status: "kept", booking_id: "bk-1" });
		expect(output.reply).toContain(`${STORE_URL}/cancel`);
		expect(env.store.find("bk-1")?.status).toBe("booked");
		expect(env.calendar.deleteEvent).not.toHaveBeenCalled();
	});

	it("取り消しの応答が失われ、errand でも取り消されていなければ確定済みのまま残す", async () => {
		const env = setup();
		booked(env);
		env.errand.cancelBooking.mockRejectedValueOnce(new Error("RPC failed"));
		env.errand.getBooking.mockResolvedValueOnce(booking({ status: "booked" }));
		const cancel = cancelBookingTool(env.deskDeps);

		const output = await cancel.run({}, env.context());

		expect(output).toMatchObject({ status: "kept" });
		expect(output.reply).toContain("取り消せたかどうか分かりません");
		expect(env.store.find("bk-1")?.status).toBe("booked");
	});

	it("取り消せる予約が無い、または依頼者でなければ断る", async () => {
		const env = setup();
		booked(env);
		const cancel = cancelBookingTool(env.deskDeps);

		await expect(cancel.run({}, env.context(bob))).rejects.toThrow(
			"あなたの取り消せる予約はありません",
		);
		await expect(
			cancel.run({ booking_id: "bk-1" }, env.context(bob)),
		).rejects.toThrow("依頼した <@U1> だけ");
		await cancel.run({}, env.context());
		await expect(
			cancel.run({ booking_id: "bk-1" }, env.context()),
		).rejects.toThrow("取り消せません（取り消し済みです）");
		expect(env.errand.cancelBooking).toHaveBeenCalledOnce();
	});
});
