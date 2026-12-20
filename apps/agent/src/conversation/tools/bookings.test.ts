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
import type { Locale } from "../../i18n/locale";
import { alice, bob, threadDatabase } from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { toolErrorMessage } from "../errors";
import {
	type BookingInput,
	type BookingOperation,
	type BookingToolDeps,
	bookingTool,
} from "./booking";
import type { CancelBookingInput, CancelBookingOutput } from "./cancel-booking";
import type {
	PrepareBookingInput,
	PrepareBookingOutput,
} from "./prepare-booking";
import type {
	SearchBookingSlotsInput,
	SearchBookingSlotsOutput,
} from "./search-booking-slots";
import type {
	SubmitBookingCodeInput,
	SubmitBookingCodeOutput,
} from "./submit-booking-code";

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
	const deskDeps = { store, errand, screenshots, mailbox, calendar };
	return {
		store,
		errand,
		screenshots,
		mailbox,
		calendar,
		deskDeps,
		context: (user: ChatUser = alice, locale: Locale = "ja") =>
			({
				threadId: "slack:C0DEV:1.0",
				user,
				locale,
				timeZone: "Asia/Tokyo",
			}) as unknown as ToolContext,
	};
}

type Setup = ReturnType<typeof setup>;

/** `booking` over `env`'s desk, with no Google link and a free calendar unless `overrides` give them. */
function bookingOf(env: Setup, overrides: Partial<BookingToolDeps> = {}) {
	return bookingTool({
		...env.deskDeps,
		googleAccounts: { find: async () => null },
		slotCalendar: { busyIntervals: async () => [] },
		now: () => NOW,
		...overrides,
	});
}

/** One operation of `tool`, called as the model would, with that operation's input and output. */
function operationOf<Input extends object, Output>(
	tool: ReturnType<typeof bookingTool>,
	operation: BookingOperation,
) {
	return {
		run: async (input: Input, context: ToolContext): Promise<Output> =>
			(await tool.run(
				{ ...input, operation } as BookingInput,
				context,
			)) as Output,
	};
}

const searchOf = (tool: ReturnType<typeof bookingTool>) =>
	operationOf<SearchBookingSlotsInput, SearchBookingSlotsOutput>(
		tool,
		"search_slots",
	);
const prepareOf = (tool: ReturnType<typeof bookingTool>) =>
	operationOf<PrepareBookingInput, PrepareBookingOutput>(tool, "prepare");
const submitOf = (tool: ReturnType<typeof bookingTool>) =>
	operationOf<SubmitBookingCodeInput, SubmitBookingCodeOutput>(
		tool,
		"submit_code",
	);
const cancelOf = (tool: ReturnType<typeof bookingTool>) =>
	operationOf<CancelBookingInput, CancelBookingOutput>(tool, "cancel");

/** What the conversation makes of the error `run` rejects with, in a Japanese thread; fails when it resolves. */
async function refusal(run: Promise<unknown>) {
	const error = await run.then(
		(output) => {
			throw new Error(`resolved with ${JSON.stringify(output)}`);
		},
		(thrown: unknown) => thrown,
	);
	return toolErrorMessage(error, "ja");
}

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
	it("booking の1つだけを登録し、operation で4つの操作を受け、確定はボタンだけに任せる", () => {
		const definitions = new ToolRegistry()
			.register(bookingOf(setup()))
			.definitions();

		expect(definitions.map((definition) => definition.name)).toEqual([
			"booking",
		]);
		const [booking] = definitions;
		const schema = booking?.input_schema as unknown as {
			properties: Record<string, { enum?: string[] }>;
			required: string[];
		};
		expect(schema.properties.operation?.enum).toEqual([
			"search_slots",
			"prepare",
			"submit_code",
			"cancel",
		]);
		expect(schema.required).toEqual(["operation"]);
		expect(booking?.description).toContain("Only pressing 「予約する」");
		expect(booking?.description).not.toContain("_booking");
	});

	it("知らない operation は errand を呼ばずに、モデルが直せるよう断る", async () => {
		const env = setup();
		const tool = bookingOf(env);
		const unknown = {
			operation: "book_now",
			store_url: STORE_URL,
		} as unknown as BookingInput;

		await expect(refusal(tool.run(unknown, env.context()))).resolves.toEqual({
			message:
				'operation は search_slots・prepare・submit_code・cancel のどれかで指定してください: "book_now"',
			expected: true,
			final: false,
		});
		await expect(tool.run(unknown, env.context(alice, "en"))).rejects.toThrow(
			'Give the operation as one of search_slots, prepare, submit_code, cancel: "book_now"',
		);
		expect(env.errand.searchSlots).not.toHaveBeenCalled();
		expect(env.errand.prepareBooking).not.toHaveBeenCalled();
	});
});

describe("booking の search_slots", () => {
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
			search: searchOf(bookingOf(env, { slotCalendar: calendar })),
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

		expect(env.errand.searchSlots).toHaveBeenCalledWith(
			{
				site: "tablecheck",
				storeUrl: STORE_URL,
				date: "2026-12-24",
				timeRange: { from: "18:00", to: "21:00" },
				partySize: 2,
			},
			"ja",
		);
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

	it("英語のスレッドでは errand に英語で書かせる", async () => {
		const env = setup();
		const { search } = tool(env, async () => []);

		await search.run(input, env.context(alice, "en"));

		expect(env.errand.searchSlots).toHaveBeenCalledWith(
			expect.objectContaining({ storeUrl: STORE_URL }),
			"en",
		);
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
		["日付の形", { date: "12/24" }, "YYYY-MM-DD"],
		["無い日付", { date: "2026-02-30" }, "という日付はありません"],
		["時刻の形", { time_from: "7pm" }, "HH:MM"],
		["時間帯の順", { time_from: "21:00", time_to: "18:00" }, "より後"],
		["人数", { party_size: 0 }, "人数"],
	])(
		"%s が正しくなければ errand を呼ばずに、モデルが直せるよう断る",
		async (_, patch, message) => {
			const env = setup();
			const { search } = tool(env);

			await expect(
				refusal(search.run({ ...input, ...patch }, env.context())),
			).resolves.toEqual({
				message: expect.stringContaining(message),
				expected: true,
				final: false,
			});
			expect(env.errand.searchSlots).not.toHaveBeenCalled();
		},
	);

	it("扱えないサイトは errand を呼ばずに、そのまま投稿する文で断る", async () => {
		const env = setup();
		const { search } = tool(env);

		await expect(
			refusal(
				search.run(
					{ ...input, store_url: "https://example.com/shop" },
					env.context(),
				),
			),
		).resolves.toEqual({
			message:
				"example.com の空きは調べられません。今調べられる予約サイトは TableCheck だけです",
			expected: true,
			final: true,
		});
		expect(env.errand.searchSlots).not.toHaveBeenCalled();
	});

	it("errand に届かなければ、そのまま投稿する文で断る", async () => {
		const env = setup();
		env.errand.searchSlots.mockRejectedValueOnce(new Error("RPC failed"));
		const { search } = tool(env);

		await expect(refusal(search.run(input, env.context()))).resolves.toEqual({
			message:
				"予約サイトを操作する仕組みにつながらず、空きを調べられませんでした。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
	});

	it("handoff なら予約ページのリンクを返し、failed なら理由をそのまま投稿する文で断る", async () => {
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
		await expect(refusal(search.run(input, env.context()))).resolves.toEqual({
			message: "空きを調べられませんでした: 店のページが見つかりません",
			expected: true,
			final: true,
		});
	});
});

describe("booking の prepare", () => {
	function tool(env: Setup, googleEmail: string | null = "a@example.com") {
		const googleAccounts = {
			find: vi.fn(async (_user: ChatUser) =>
				googleEmail === null ? null : { googleEmail },
			),
		};
		return {
			googleAccounts,
			prepare: prepareOf(bookingOf(env, { googleAccounts })),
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
		expect(env.errand.prepareBooking).toHaveBeenCalledWith(
			{
				...details,
				email: "a@example.com",
			},
			"ja",
		);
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
		expect(env.errand.prepareBooking).toHaveBeenCalledWith(
			{
				...details,
				requests: "記念日",
			},
			"ja",
		);
	});

	it("メールが渡されず Google も紐付いていなければ、メールを聞けるようモデルに断る", async () => {
		const env = setup();

		await expect(
			refusal(tool(env, null).prepare.run(input, env.context())),
		).resolves.toEqual({
			message: expect.stringContaining(
				"予約に使うメールアドレスが分かりません",
			),
			expected: true,
			final: false,
		});
		expect(env.errand.prepareBooking).not.toHaveBeenCalled();
	});

	it.each<[string, Record<string, unknown>, string]>([
		["時差の無い日時", { starts_at: "2026-12-24T19:30" }, "時差つき"],
		["過ぎた日時", { starts_at: "2026-11-30T19:30:00+09:00" }, "過ぎています"],
		["電話番号", { phone: "なし" }, "電話番号として読めません"],
		["メール", { email: "hanako" }, "メールアドレスとして読めません"],
		["名前", { name: " " }, "予約者の名前が空です"],
	])(
		"%s が正しくなければ errand を呼ばずに、モデルが直せるよう断る",
		async (_, patch, message) => {
			const env = setup();

			await expect(
				refusal(
					tool(env).prepare.run(
						{ ...input, ...patch } as typeof input,
						env.context(),
					),
				),
			).resolves.toEqual({
				message: expect.stringContaining(message),
				expected: true,
				final: false,
			});
			expect(env.errand.prepareBooking).not.toHaveBeenCalled();
		},
	);

	it("姓と名が空白で分かれていなければ準備せず、姓と名を分けて聞くようモデルに返す", async () => {
		const env = setup();

		await expect(
			refusal(
				tool(env).prepare.run({ ...input, name: "山田太郎" }, env.context()),
			),
		).resolves.toEqual({
			message: expect.stringContaining("姓と名を空白で分けて"),
			expected: true,
			final: false,
		});
		expect(env.errand.prepareBooking).not.toHaveBeenCalled();
		expect(env.store.find("bk-1")).toBeNull();

		await tool(env).prepare.run(
			{ ...input, name: "山田　太郎" },
			env.context(),
		);
		expect(env.errand.prepareBooking).toHaveBeenCalledOnce();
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
		expect(env.errand.cancelBooking).toHaveBeenCalledWith("bk-1", "ja");
		expect(env.store.find("bk-1")).toBeNull();
	});

	it("英語のスレッドでは errand に英語で書かせ、その文のまま返す", async () => {
		const env = setup();
		env.errand.prepareBooking.mockResolvedValueOnce({
			kind: "slot_changed",
			booking: booking(),
			change:
				"The 19:30 slot on 2026-12-24 for 2 people is not open (no other slots are open that day)",
			alternatives: [],
			screenshot: PNG,
		});

		const output = await tool(env).prepare.run(input, env.context(alice, "en"));

		expect(env.errand.prepareBooking).toHaveBeenCalledWith(
			expect.objectContaining({ storeUrl: STORE_URL }),
			"en",
		);
		expect(env.errand.cancelBooking).toHaveBeenCalledWith("bk-1", "en");
		expect(output).toMatchObject({
			status: "slot_changed",
			change:
				"The 19:30 slot on 2026-12-24 for 2 people is not open (no other slots are open that day)",
		});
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

	it("errand に届かなければ、そのまま投稿する文で断る", async () => {
		const env = setup();
		env.errand.prepareBooking.mockRejectedValueOnce(new Error("RPC failed"));
		const { prepare } = tool(env);

		await expect(refusal(prepare.run(input, env.context()))).resolves.toEqual({
			message:
				"予約サイトを操作する仕組みにつながらず、予約の準備ができませんでした。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
	});

	it("errand が準備できなければ、その理由をそのまま投稿する文で断り、何も記録しない", async () => {
		const env = setup();
		env.errand.prepareBooking.mockResolvedValueOnce({
			kind: "failed",
			reason: "店のページが見つかりません",
			booking: null,
			screenshot: null,
		});
		const { prepare } = tool(env);

		await expect(refusal(prepare.run(input, env.context()))).resolves.toEqual({
			message: "予約の準備ができませんでした: 店のページが見つかりません",
			expected: true,
			final: true,
		});
		expect(env.store.inStatus(["awaiting_approval"])).toEqual([]);
	});
});

describe("booking の submit_code", () => {
	it("awaiting_code の予約にコードを送り、確定したカードを posts で返す", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitOf(bookingOf(env));

		const output = await submit.run({ code: " １２３ ４５６ " }, env.context());

		expect(env.errand.submitCode).toHaveBeenCalledWith("bk-1", "123456", "ja");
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
			reply: recorded === null ? "" : bookedReport(recorded, "ja"),
			posts: [{ kind: "booking", booking: recorded }],
		});
		expect(output.reply).toContain("予約番号: R-123456");
		expect(output.reply).toContain(
			"📅 カレンダーに予定を入れました https://calendar.google.com/event?eid=1",
		);
	});

	it("探せるメールボックスも Calendar の権限も無ければ、照合と予定を飛ばしてメールの連携と Google の連携のやり直しを伝える", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitOf(
			bookingOf(env, {
				grants: { grants: async () => ({ mail: false, calendar: false }) },
			}),
		);

		const output = await submit.run({ code: "123456" }, env.context());

		expect(env.mailbox.findBookingConfirmation).not.toHaveBeenCalled();
		expect(env.calendar.addEvent).not.toHaveBeenCalled();
		expect(env.store.find("bk-1")).toMatchObject({
			status: "booked",
			mail: "unavailable",
			calendar: { state: "unavailable" },
		});
		expect(output.reply).toContain("「メールと連携して」");
		expect(output.reply).toContain("「Google と連携して」");
	});

	it("awaiting_code でない予約へのコードは errand に送らずに、そのまま投稿する文で断る", async () => {
		const env = setup();
		prepared(env);
		const submit = submitOf(bookingOf(env));

		await expect(
			refusal(
				submit.run({ code: "123456", booking_id: "bk-1" }, env.context()),
			),
		).resolves.toEqual({
			message: expect.stringMatching(
				/^予約 bk-1: .+ は確認コードを待っていません（カードの承認を待っています）$/,
			),
			expected: true,
			final: true,
		});
		await expect(
			refusal(submit.run({ code: "123456" }, env.context())),
		).resolves.toEqual({
			message: "このスレッドにあなたの確認コードを待っている予約はありません",
			expected: true,
			final: true,
		});
		expect(env.errand.submitCode).not.toHaveBeenCalled();
		expect(env.store.find("bk-1")?.status).toBe("awaiting_approval");
	});

	it("スレッドに無い予約へのコードは、そのまま投稿する文で断る", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitOf(bookingOf(env));

		await expect(
			refusal(
				submit.run({ code: "123456", booking_id: "bk-9" }, env.context()),
			),
		).resolves.toEqual({
			message: "予約 bk-9 はこのスレッドにありません",
			expected: true,
			final: true,
		});
		expect(env.errand.submitCode).not.toHaveBeenCalled();
	});

	it("依頼者でない人のコードは送らず、そのまま投稿する文で断る", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitOf(bookingOf(env));

		await expect(
			refusal(submit.run({ code: "123456" }, env.context(bob))),
		).resolves.toEqual({
			message: "このスレッドにあなたの確認コードを待っている予約はありません",
			expected: true,
			final: true,
		});
		await expect(
			refusal(
				submit.run({ code: "123456", booking_id: "bk-1" }, env.context(bob)),
			),
		).resolves.toEqual({
			message: "この予約の確認コードを送れるのは、依頼した <@U1> だけです",
			expected: true,
			final: true,
		});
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
		const submit = submitOf(bookingOf(env));

		const output = await submit.run({ code: "000000" }, env.context());

		expect(output).toMatchObject({ status: "awaiting_code" });
		expect(output.reply).toContain("コードを受け付けませんでした");
		expect(env.store.find("bk-1")?.status).toBe("awaiting_code");
	});

	it("コードを待つ予約が2件あれば、どれか聞けるようモデルに断る", async () => {
		const env = setup();
		awaitingCode(env, "bk-1");
		awaitingCode(env, "bk-2");
		const submit = submitOf(bookingOf(env));

		await expect(
			refusal(submit.run({ code: "123456" }, env.context())),
		).resolves.toEqual({
			message: expect.stringContaining("2 件あります"),
			expected: true,
			final: false,
		});
		expect(env.errand.submitCode).not.toHaveBeenCalled();
	});

	it("コードの形でなければ、モデルが直せるよう断る", async () => {
		const env = setup();
		awaitingCode(env);
		const submit = submitOf(bookingOf(env));

		await expect(
			refusal(submit.run({ code: "コードは123456です" }, env.context())),
		).resolves.toEqual({
			message: expect.stringContaining("確認コードとして読めません"),
			expected: true,
			final: false,
		});
		expect(env.errand.submitCode).not.toHaveBeenCalled();
	});

	it("送った後に応答が失われたら、errand に今の状態を聞いて記録する", async () => {
		const env = setup();
		awaitingCode(env);
		env.errand.submitCode.mockRejectedValueOnce(new Error("RPC failed"));
		env.errand.getBooking.mockResolvedValueOnce(
			booking({ status: "booked", confirmationNumber: "R-9" }),
		);
		const submit = submitOf(bookingOf(env));

		const output = await submit.run({ code: "123456" }, env.context());

		expect(output).toMatchObject({ status: "booked" });
		expect(env.store.find("bk-1")?.confirmationNumber).toBe("R-9");
	});
});

describe("booking の cancel", () => {
	it("確定済みの予約をサイトで取り消し、カレンダーの予定を消す", async () => {
		const env = setup();
		booked(env);
		const cancel = cancelOf(bookingOf(env));

		const output = await cancel.run({}, env.context());

		expect(env.errand.cancelBooking).toHaveBeenCalledWith("bk-1", "ja");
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
		const cancel = cancelOf(bookingOf(env));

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
		const cancel = cancelOf(bookingOf(env));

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
		const cancel = cancelOf(bookingOf(env));

		const output = await cancel.run({}, env.context());

		expect(output).toMatchObject({ status: "kept" });
		expect(output.reply).toContain("取り消せたかどうか分かりません");
		expect(env.store.find("bk-1")?.status).toBe("booked");
	});

	it("取り消せる予約が無い、または依頼者でなければ、そのまま投稿する文で断る", async () => {
		const env = setup();
		booked(env);
		const cancel = cancelOf(bookingOf(env));

		await expect(refusal(cancel.run({}, env.context(bob)))).resolves.toEqual({
			message: "このスレッドにあなたの取り消せる予約はありません",
			expected: true,
			final: true,
		});
		await expect(
			refusal(cancel.run({ booking_id: "bk-1" }, env.context(bob))),
		).resolves.toEqual({
			message: "この予約を取り消せるのは、依頼した <@U1> だけです",
			expected: true,
			final: true,
		});
		await expect(
			refusal(cancel.run({ booking_id: "bk-9" }, env.context())),
		).resolves.toEqual({
			message: "予約 bk-9 はこのスレッドにありません",
			expected: true,
			final: true,
		});
		await cancel.run({}, env.context());
		await expect(
			refusal(cancel.run({ booking_id: "bk-1" }, env.context())),
		).resolves.toEqual({
			message: expect.stringMatching(
				/^予約 bk-1: .+ は取り消せません（取り消し済みです）$/,
			),
			expected: true,
			final: true,
		});
		expect(env.errand.cancelBooking).toHaveBeenCalledOnce();
	});

	it("取り消せる予約が2件あれば、どれか聞けるようモデルに断る", async () => {
		const env = setup();
		prepared(env, "bk-1");
		prepared(env, "bk-2");
		const cancel = cancelOf(bookingOf(env));

		await expect(refusal(cancel.run({}, env.context()))).resolves.toEqual({
			message: expect.stringContaining("取り消せる予約が 2 件あります"),
			expected: true,
			final: false,
		});
		expect(env.errand.cancelBooking).not.toHaveBeenCalled();
	});
});

describe("英語のスレッドの予約の tool", () => {
	const en = (env: Setup, user: ChatUser = alice) => env.context(user, "en");

	it("search_slots は断りと引き継ぎを英語で返す", async () => {
		const env = setup();
		const search = searchOf(bookingOf(env));
		const input = {
			store_url: STORE_URL,
			date: "2026-12-24",
			time_from: "18:00",
			time_to: "21:00",
			party_size: 2,
		};

		await expect(
			search.run({ ...input, time_from: "21:00", time_to: "18:00" }, en(env)),
		).rejects.toThrow(
			"The start of the time range (21:00) is after its end (18:00).",
		);
		await expect(
			search.run({ ...input, time_from: "7pm" }, en(env)),
		).rejects.toThrow(
			'Give the start of the time range as HH:MM in 24 hours: "7pm"',
		);
		await expect(
			search.run({ ...input, store_url: "https://example.com/shop" }, en(env)),
		).rejects.toThrow(
			"Cannot look up free slots on example.com. TableCheck is the only booking site that can be searched for now.",
		);

		env.errand.searchSlots.mockResolvedValueOnce({
			kind: "handoff",
			reason: "captcha",
			url: `${STORE_URL}?num_people=2`,
			booking: null,
			screenshot: null,
		});
		await expect(search.run(input, en(env))).resolves.toEqual({
			status: "handed_off",
			reply: `Could not look up free slots. The booking site is asking for an image check (CAPTCHA). Please continue on the booking page: ${STORE_URL}?num_people=2`,
			url: `${STORE_URL}?num_people=2`,
		});
	});

	it("prepare は返事と断りを英語で返す", async () => {
		const env = setup();
		const prepare = (googleEmail: string | null) =>
			prepareOf(
				bookingOf(env, {
					googleAccounts: {
						find: async () => (googleEmail === null ? null : { googleEmail }),
					},
				}),
			);
		const input = {
			venue: "鮨 さとう",
			store_url: STORE_URL,
			starts_at: "2026-12-24T19:30:00+09:00",
			party_size: 2,
			name: "Hanako Yamada",
			phone: "090-1234-5678",
		};

		await expect(
			prepare("a@example.com").run({ ...input, name: " " }, en(env)),
		).rejects.toThrow("The name to book under is empty.");
		await expect(prepare(null).run(input, en(env))).rejects.toThrow(
			'The email address to book with is not known. Ask for one, or have them ask me to "connect Google".',
		);

		const output = await prepare("a@example.com").run(input, en(env));
		expect(output).toMatchObject({
			status: "awaiting_approval",
			reply:
				'I filled in the booking page and stopped just before sending it. If the card looks right, please press "Book" (only the person who asked can press it). Nothing is booked yet.',
		});

		env.errand.prepareBooking.mockResolvedValueOnce({
			kind: "handoff",
			reason: "unsupported_site",
			url: STORE_URL,
			booking: null,
			screenshot: null,
		});
		await expect(
			prepare("a@example.com").run(input, en(env)),
		).resolves.toMatchObject({
			status: "handed_off",
			reply: `This booking site is not supported yet. Please continue on the booking page from the card's link: ${STORE_URL}`,
		});
	});

	it("submit_code は確定の報告と断りを英語で返す", async () => {
		const env = setup();
		awaitingCode(env, "bk-1");
		awaitingCode(env, "bk-2");
		const submit = submitOf(bookingOf(env));

		await expect(submit.run({ code: "123456" }, en(env))).rejects.toThrow(
			[
				"You have 2 bookings waiting for a confirmation code. Check which one and give its booking_id:",
				"bk-2: 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people",
				"bk-1: 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people",
			].join("\n"),
		);
		await expect(
			submit.run({ code: "123456", booking_id: "bk-1" }, en(env, bob)),
		).rejects.toThrow(
			"Only <@U1>, who asked for this booking, can send its confirmation code.",
		);

		const output = await submit.run(
			{ code: "123456", booking_id: "bk-1" },
			en(env),
		);
		expect(output.reply).toBe(
			[
				"✅ <@U1> Your booking at 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people is confirmed.",
				"Booking number: R-123456",
				"📧 The confirmation mail has arrived.",
				"📅 Added the event to your calendar: https://calendar.google.com/event?eid=1",
			].join("\n"),
		);
		await expect(
			submit.run({ code: "123456", booking_id: "bk-1" }, en(env)),
		).rejects.toThrow(
			"Booking bk-1: 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people is not waiting for a confirmation code: it is booked.",
		);
	});

	it("cancel は取り消しの結果を英語で返す", async () => {
		const env = setup();
		booked(env);
		const cancel = cancelOf(bookingOf(env));

		const output = await cancel.run({}, en(env));
		expect(output.reply).toBe(
			[
				"Cancelled the booking (booking number: R-123456): bk-1: 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people",
				"📅 Also removed the event from your calendar.",
			].join("\n"),
		);
		await expect(cancel.run({}, en(env))).rejects.toThrow(
			"You have no booking that can be cancelled in this thread.",
		);
		await expect(cancel.run({ booking_id: "bk-1" }, en(env))).rejects.toThrow(
			"Booking bk-1: 鮨 さとう on Thu, Dec 24, 2026 at 19:30 for 2 people cannot be cancelled: it has been cancelled.",
		);
	});

	it("cancel でサイトが取り消せなければ、その理由と予約ページを英語で返す", async () => {
		const env = setup();
		booked(env);
		env.errand.cancelBooking.mockResolvedValueOnce({
			kind: "unchanged",
			booking: booking({ status: "booked" }),
		});
		const cancel = cancelOf(bookingOf(env));

		await expect(cancel.run({}, en(env))).resolves.toEqual({
			status: "kept",
			booking_id: "bk-1",
			reply:
				"Could not cancel the booking. It is still booked: Could not cancel, as another operation is under way on the booking site. Please wait a little and cancel again.",
		});
	});
});
