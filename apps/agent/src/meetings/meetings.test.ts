import type { CardElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarTool } from "../conversation/tools/calendar";
import type {
	FindMeetingSlotsInput,
	FindMeetingSlotsOutput,
} from "../conversation/tools/find-meeting-slots";
import type { DocumentOrigin } from "../documents/types";
import type { BusyInterval } from "../google/calendar";
import type {
	AddedCalendarEvent,
	NewCalendarEvent,
} from "../google/calendar-events";
import type { Locale } from "../i18n/locale";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import type { ChatUser, Env, ToolContext } from "../types";
import { handleMeetingAction, type MeetingActionEvent } from "./actions";
import {
	MEETING_ACTION_PREFIX,
	type MeetingActionPayload,
	meetingCard,
	parseMeetingAction,
} from "./card";
import { MeetingDesk } from "./desk";
import { defaultMeetingRange, freeSlots, type MeetingSlot } from "./slots";
import { MeetingStore } from "./store";

afterEach(() => {
	vi.restoreAllMocks();
});

const carol: ChatUser = { platform: "slack", userId: "U3" };

/** `calendar` with only `find_slots`, whose `run` takes `find_slots`'s input and sends it as operation `find_slots`. */
function slotsTool(deps: { desk: MeetingDesk; now: () => number }) {
	const tool = calendarTool({ meetings: deps.desk, now: deps.now });
	return {
		run: (input: FindMeetingSlotsInput, context: ToolContext) =>
			tool.run(
				{ operation: "find_slots", ...input },
				context,
			) as Promise<FindMeetingSlotsOutput>,
	};
}

const jst = (iso: string) => Date.parse(`${iso}+09:00`);
const slotAt = (iso: string, minutes = 30): MeetingSlot => ({
	start: jst(iso),
	end: jst(iso) + minutes * 60 * 1000,
});
// Wednesday.
const NOW = jst("2026-12-09T12:00");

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

function cardTitle(card: CardElement): unknown {
	return (card as unknown as { title?: unknown }).title;
}

type BusyAnswer = BusyInterval[] | null | Error;

/**
 * A desk over a fresh thread database, a fake Calendar whose free/busy answers `busy` by user ID (a user not in it
 * has not linked), a fake events.insert, Google links where alice and bob linked, and a fake Drive that creates
 * minutes documents (`minutes: null` leaves it out of the desk; an Error makes it fail).
 */
function setup(
	busy: Record<string, BusyAnswer> = {},
	options: {
		added?: AddedCalendarEvent | null | Error;
		minutes?: Error | null;
		now?: number;
	} = {},
) {
	let now = options.now ?? NOW;
	const answers = { ...busy };
	const calendar = {
		busyIntervals: vi.fn(
			async (user: ChatUser, _range: { from: number; to: number }) => {
				const answer = answers[user.userId];
				if (answer instanceof Error) {
					throw answer;
				}
				return answer === undefined ? null : answer;
			},
		),
	};
	const events = {
		addEvent: vi.fn(async (_user: ChatUser, _event: NewCalendarEvent) => {
			const added =
				options.added === undefined
					? {
							id: "evt1",
							htmlLink: "https://calendar.google.com/evt1",
							meetUrl: "https://meet.google.com/abc-defg-hij",
						}
					: options.added;
			if (added instanceof Error) {
				throw added;
			}
			return added;
		}),
	};
	const emails: Record<string, string> = {
		U1: "alice@example.com",
		U2: "bob@example.com",
	};
	const links = {
		find: vi.fn(async (user: ChatUser) =>
			emails[user.userId] === undefined
				? null
				: { googleEmail: emails[user.userId] },
		),
	};
	const minutes = {
		createDocument: vi.fn(
			async (
				_input: { title: string; markdown: string },
				_user: ChatUser,
				_origin: DocumentOrigin,
			) => {
				if (options.minutes instanceof Error) {
					throw options.minutes;
				}
				return { url: "https://docs.google.com/document/d/doc1/edit" };
			},
		),
	};
	const store = new MeetingStore(threadDatabase(), () => now);
	let locale: Locale = "ja";
	const desk = new MeetingDesk({
		store,
		calendar,
		events,
		links,
		...(options.minutes === null ? {} : { minutes }),
		threadId: "slack:C1:1.0",
		locale: () => locale,
		now: () => now,
	});
	return {
		desk,
		store,
		calendar,
		events,
		links,
		minutes,
		answers,
		setNow(value: number) {
			now = value;
		},
		setLocale(value: Locale) {
			locale = value;
		},
	};
}

function context(user: ChatUser = alice, locale: Locale = "ja"): ToolContext {
	return {
		timeZone: "Asia/Tokyo",
		env: {} as Env,
		threadId: "slack:C1:1.0",
		user,
		files: [],
		locale,
	};
}

describe("freeSlots", () => {
	it("平日 10:00〜19:00 に収まる枠だけを 30 分刻みで出す", () => {
		const slots = freeSlots({
			zone: "Asia/Tokyo",
			range: { from: jst("2026-12-10T00:00"), to: jst("2026-12-11T00:00") },
			durationMs: 60 * 60 * 1000,
			busy: [],
			now: NOW,
			limit: 100,
		});
		expect(slots).toHaveLength(17);
		expect(slots[0]).toEqual(slotAt("2026-12-10T10:00", 60));
		expect(slots[1]).toEqual(slotAt("2026-12-10T10:30", 60));
		expect(slots.at(-1)).toEqual(slotAt("2026-12-10T18:00", 60));
	});

	it("週末と祝日と年末年始を除く", () => {
		const slots = freeSlots({
			zone: "Asia/Tokyo",
			range: { from: jst("2027-01-08T00:00"), to: jst("2027-01-13T00:00") },
			durationMs: 9 * 60 * 60 * 1000,
			busy: [],
			now: NOW,
			limit: 100,
		});
		// 1/9・1/10 は週末、1/11 は成人の日。
		expect(slots).toEqual([
			slotAt("2027-01-08T10:00", 540),
			slotAt("2027-01-12T10:00", 540),
		]);

		const yearEnd = freeSlots({
			zone: "Asia/Tokyo",
			range: { from: jst("2026-12-28T00:00"), to: jst("2027-01-06T00:00") },
			durationMs: 9 * 60 * 60 * 1000,
			busy: [],
			now: NOW,
			limit: 100,
		});
		expect(yearEnd).toEqual([
			slotAt("2026-12-28T10:00", 540),
			slotAt("2027-01-04T10:00", 540),
			slotAt("2027-01-05T10:00", 540),
		]);
	});

	it("今より前と、埋まっている時間に重なる枠を除き、接するだけなら残す", () => {
		const slots = freeSlots({
			zone: "Asia/Tokyo",
			range: { from: jst("2026-12-09T00:00"), to: jst("2026-12-10T00:00") },
			durationMs: 30 * 60 * 1000,
			busy: [{ start: jst("2026-12-09T12:30"), end: jst("2026-12-09T18:30") }],
			now: NOW,
		});
		expect(slots).toEqual([
			slotAt("2026-12-09T12:00"),
			slotAt("2026-12-09T18:30"),
		]);
	});

	it("候補は、渡したタイムゾーンの 10:00〜19:00 から出す", () => {
		const at = (text: string) => Date.parse(text);
		const slots = freeSlots({
			range: {
				from: at("2026-12-10T00:00-05:00"),
				to: at("2026-12-11T00:00-05:00"),
			},
			durationMs: 9 * 60 * 60 * 1000,
			busy: [],
			now: NOW,
			zone: "America/New_York",
		});
		expect(slots).toEqual([
			{
				start: at("2026-12-10T10:00-05:00"),
				end: at("2026-12-10T19:00-05:00"),
			},
		]);
	});

	it("既定の期間は翌営業日から 5 営業日", () => {
		expect(defaultMeetingRange(NOW, "Asia/Tokyo")).toEqual({
			from: jst("2026-12-10T00:00"),
			to: jst("2026-12-17T00:00"),
		});
		// 金曜の夜からなら週末を飛ばす。
		expect(defaultMeetingRange(jst("2026-12-11T22:00"), "Asia/Tokyo")).toEqual({
			from: jst("2026-12-14T00:00"),
			to: jst("2026-12-19T00:00"),
		});
	});
});

describe("calendar: find_slots", () => {
	it("全員の空きが重なる枠だけを早い順に最大 5 件出し、カードを posts に入れる", async () => {
		const { desk, calendar, store } = setup({
			U1: [
				{ start: jst("2026-12-10T10:00"), end: jst("2026-12-10T11:00") },
				{ start: jst("2026-12-10T12:30"), end: jst("2026-12-10T19:00") },
			],
			U2: [{ start: jst("2026-12-10T11:00"), end: jst("2026-12-10T12:00") }],
		});
		const tool = slotsTool({ desk, now: () => NOW });

		const output = await tool.run(
			{ title: "定例", duration_minutes: 30, attendee_user_ids: ["<@U2>"] },
			context(),
		);

		expect(output.status).toBe("proposed");
		if (output.status !== "proposed") {
			return;
		}
		expect(output.period).toEqual({ from: "2026-12-10", to: "2026-12-16" });
		expect(output.candidates).toEqual([
			{ start: "2026-12-10T12:00:00+09:00", end: "2026-12-10T12:30:00+09:00" },
			{ start: "2026-12-11T10:00:00+09:00", end: "2026-12-11T10:30:00+09:00" },
			{ start: "2026-12-11T10:30:00+09:00", end: "2026-12-11T11:00:00+09:00" },
			{ start: "2026-12-11T11:00:00+09:00", end: "2026-12-11T11:30:00+09:00" },
			{ start: "2026-12-11T11:30:00+09:00", end: "2026-12-11T12:00:00+09:00" },
		]);
		expect(output.unknown_availability).toEqual([]);
		expect(calendar.busyIntervals).toHaveBeenCalledWith(alice, {
			from: jst("2026-12-10T00:00"),
			to: jst("2026-12-17T00:00"),
		});
		expect(calendar.busyIntervals).toHaveBeenCalledWith(bob, {
			from: jst("2026-12-10T00:00"),
			to: jst("2026-12-17T00:00"),
		});

		const [post] = output.posts;
		expect(post.kind).toBe("meeting");
		const stored = store.get(output.proposal_id);
		expect(stored).toMatchObject({
			requestedBy: alice,
			title: "定例",
			durationMinutes: 30,
			attendees: [bob],
			status: "proposed",
			minutesDoc: false,
		});
		expect(stored?.candidates).toHaveLength(5);

		const card = meetingCard(post.proposal, "ja", post.notes);
		const labels = buttons(card).map((button) => button.label);
		expect(labels).toEqual([
			"12/10（木）12:00〜12:30",
			"12/11（金）10:00〜10:30",
			"12/11（金）10:30〜11:00",
			"12/11（金）11:00〜11:30",
			"12/11（金）11:30〜12:00",
			"やめる",
		]);
		expect(
			buttons(card).every((button) =>
				button.id.startsWith(MEETING_ACTION_PREFIX),
			),
		).toBe(true);
		expect(cardText(card)).toContain("押せるのは <@U1> さんだけです");
		expect(cardText(card)).not.toContain("議事録");
	});

	it("議事録を頼まれたら minutes_doc を記録し、カードに作ることを書く", async () => {
		const { desk, store } = setup({ U1: [], U2: [] });
		const tool = slotsTool({ desk, now: () => NOW });

		const output = await tool.run(
			{
				title: "定例",
				duration_minutes: 30,
				attendee_user_ids: ["U2"],
				minutes_doc: true,
			},
			context(),
		);

		if (output.status !== "proposed") {
			throw new Error("expected candidates");
		}
		expect(store.get(output.proposal_id)?.minutesDoc).toBe(true);
		const [post] = output.posts;
		expect(cardText(meetingCard(post.proposal, "ja", post.notes))).toContain(
			"議事録のドキュメントも作ります",
		);
	});

	it("連携していない人と読めなかった人は候補から外さず、名前で返してカードに書く", async () => {
		const { desk } = setup({
			U1: [],
			U2: new Error("token revoked"),
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const tool = slotsTool({ desk, now: () => NOW });

		const output = await tool.run(
			{
				title: "定例",
				duration_minutes: 30,
				attendee_user_ids: ["U2", "U3", "U1"],
			},
			context(),
		);

		expect(output.unknown_availability).toEqual([
			{ user_id: "U2", name: "<@U2>", reason: "failed" },
			{ user_id: "U3", name: "<@U3>", reason: "not_linked" },
		]);
		if (output.status !== "proposed") {
			throw new Error("expected candidates");
		}
		expect(output.candidates[0]).toEqual({
			start: "2026-12-10T10:00:00+09:00",
			end: "2026-12-10T10:30:00+09:00",
		});
		const [post] = output.posts;
		expect(post.proposal.attendees).toEqual([bob, carol]);
		expect(cardText(meetingCard(post.proposal, "ja", post.notes))).toContain(
			"<@U2> <@U3> は空きが分からない",
		);
	});

	it("期間を指定すればその日から数え、全員が空く枠が無ければ何も記録せずに伝える", async () => {
		const busyAllDay = [
			{ start: jst("2026-12-14T00:00"), end: jst("2026-12-16T00:00") },
		];
		const { desk, calendar } = setup({ U1: busyAllDay, U2: [] });
		const tool = slotsTool({ desk, now: () => NOW });

		const output = await tool.run(
			{
				title: "定例",
				duration_minutes: 60,
				attendee_user_ids: ["U2"],
				date_from: "2026-12-12",
				date_to: "2026-12-15",
			},
			context(),
		);

		expect(calendar.busyIntervals).toHaveBeenCalledWith(alice, {
			from: jst("2026-12-12T00:00"),
			to: jst("2026-12-16T00:00"),
		});
		expect(output).toMatchObject({
			status: "no_slots",
			period: { from: "2026-12-12", to: "2026-12-15" },
		});
		expect(output).not.toHaveProperty("posts");
	});

	it.each<[string, Record<string, unknown>, RegExp]>([
		["空の件名", { title: " ", duration_minutes: 30 }, /件名が空/],
		["件名が無い", { duration_minutes: 30 }, /件名が空/],
		["短すぎる長さ", { title: "定例", duration_minutes: 5 }, /15〜540/],
		["長さが無い", { title: "定例" }, /15〜540/],
		[
			"読めない日付",
			{ title: "定例", duration_minutes: 30, date_from: "12/10" },
			/YYYY-MM-DD/,
		],
		[
			"逆さの期間",
			{
				title: "定例",
				duration_minutes: 30,
				date_from: "2026-12-15",
				date_to: "2026-12-14",
			},
			/より後/,
		],
		[
			"過ぎた期間",
			{
				title: "定例",
				duration_minutes: 30,
				date_from: "2026-12-01",
				date_to: "2026-12-08",
			},
			/過ぎて/,
		],
		[
			"長すぎる期間",
			{
				title: "定例",
				duration_minutes: 30,
				date_from: "2026-12-10",
				date_to: "2027-03-01",
			},
			/31 日以内/,
		],
	])("%s は断り、Calendar を読まない", async (_, input, reason) => {
		const { desk, calendar } = setup();
		const tool = slotsTool({ desk, now: () => NOW });
		await expect(tool.run(input as never, context())).rejects.toThrow(reason);
		expect(calendar.busyIntervals).not.toHaveBeenCalled();
	});
});

describe("parseMeetingAction", () => {
	it.each<[string, string, string | undefined, MeetingActionPayload | null]>([
		[
			"候補",
			"meeting:pick:0",
			JSON.stringify({ kind: "pick", proposalId: 3, start: 1000 }),
			{ kind: "pick", proposalId: 3, start: 1000 },
		],
		[
			"やめる",
			"meeting:abort",
			JSON.stringify({ kind: "abort", proposalId: 3 }),
			{ kind: "abort", proposalId: 3 },
		],
		[
			"ほかのカード",
			"booking:confirm",
			JSON.stringify({ kind: "abort", proposalId: 3 }),
			null,
		],
		["値の無いボタン", "meeting:abort", undefined, null],
		["JSON でない値", "meeting:abort", "abort", null],
		[
			"時刻の無い候補",
			"meeting:pick:0",
			JSON.stringify({ kind: "pick", proposalId: 3 }),
			null,
		],
		[
			"数でない ID",
			"meeting:abort",
			JSON.stringify({ kind: "abort", proposalId: "3" }),
			null,
		],
	])("%s", (_, actionId, value, expected) => {
		expect(parseMeetingAction(actionId, value)).toEqual(expected);
	});
});

describe("handleMeetingAction", () => {
	function event(
		payload: MeetingActionPayload | string,
		userId = alice.userId,
		actionId = typeof payload === "string"
			? payload
			: `meeting:${payload.kind}`,
	) {
		const edits: CardElement[] = [];
		const ephemerals: string[] = [];
		const posts: string[] = [];
		const actionEvent: MeetingActionEvent = {
			actionId,
			value: typeof payload === "string" ? undefined : JSON.stringify(payload),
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

	function proposed(
		harness: ReturnType<typeof setup>,
		candidates = [
			slotAt("2026-12-10T10:00"),
			slotAt("2026-12-10T10:30"),
			slotAt("2026-12-10T11:00"),
		],
		attendees: ChatUser[] = [bob, carol],
		minutesDoc = false,
	) {
		return harness.store.create({
			timeZone: "Asia/Tokyo",
			requestedBy: alice,
			title: "定例",
			durationMinutes: 30,
			attendees,
			candidates,
			minutesDoc,
		});
	}

	function pick(harness: ReturnType<typeof setup>, proposalId: number) {
		const pressed = event({
			kind: "pick",
			proposalId,
			start: jst("2026-12-10T10:30"),
		});
		return {
			...pressed,
			done: handleMeetingAction(
				pressed.actionEvent,
				(payload, user) => harness.desk.press(payload, user),
				"ja",
			),
		};
	}

	it("日程調整のカードのボタンでなければ false を返し、何もしない", async () => {
		const harness = setup();
		const press = vi.fn(harness.desk.press.bind(harness.desk));
		const { actionEvent } = event("booking:confirm");
		await expect(handleMeetingAction(actionEvent, press, "ja")).resolves.toBe(
			false,
		);
		expect(press).not.toHaveBeenCalled();
	});

	it("空いていれば依頼者の予定に attendees と Meet 付きで入れ、カードを予定と Meet のリンクに書き換える", async () => {
		const harness = setup({ U1: [], U2: [], U3: [] });
		const proposal = proposed(harness);
		const { actionEvent, edits, ephemerals } = event({
			kind: "pick",
			proposalId: proposal.id,
			start: jst("2026-12-10T10:30"),
		});

		await expect(
			handleMeetingAction(
				actionEvent,
				(payload, user) => harness.desk.press(payload, user),
				"ja",
			),
		).resolves.toBe(true);

		expect(harness.events.addEvent).toHaveBeenCalledOnce();
		expect(harness.events.addEvent).toHaveBeenCalledWith(alice, {
			title: "定例",
			start: jst("2026-12-10T10:30"),
			end: jst("2026-12-10T11:00"),
			attendees: ["bob@example.com"],
			meet: true,
			id: expect.stringMatching(/^[0-9a-v]{5,1024}$/),
		});
		expect(harness.minutes.createDocument).not.toHaveBeenCalled();
		expect(ephemerals).toEqual([]);
		expect(edits).toHaveLength(1);
		expect(cardTitle(edits[0])).toBe("予定を入れました");
		const text = cardText(edits[0]);
		expect(text).toContain("12/10（木）10:30〜11:00");
		expect(text).toContain("https://calendar.google.com/evt1");
		expect(text).toContain(
			"🎥 Google Meet: https://meet.google.com/abc-defg-hij",
		);
		expect(text).not.toContain("議事録");
		expect(text).toContain(
			"<@U3> は Google を連携していないので招待を送れませんでした",
		);
		expect(buttons(edits[0])).toEqual([]);
		expect(harness.store.get(proposal.id)).toMatchObject({
			status: "scheduled",
			calendarEventId: "evt1",
			calendarUrl: "https://calendar.google.com/evt1",
			meetUrl: "https://meet.google.com/abc-defg-hij",
			scheduledSlot: slotAt("2026-12-10T10:30"),
		});
	});

	it("議事録を頼まれていれば依頼者の Drive にドキュメントを作り、予定の説明とカードにリンクを入れる", async () => {
		const harness = setup({ U1: [], U2: [], U3: [] });
		const proposal = proposed(harness, undefined, undefined, true);

		const { edits, ephemerals, done } = pick(harness, proposal.id);
		await done;

		expect(harness.minutes.createDocument).toHaveBeenCalledOnce();
		const [input, requester, origin] =
			harness.minutes.createDocument.mock.calls[0];
		expect(requester).toEqual(alice);
		expect(origin).toEqual({
			requesterName: "alice@example.com",
			threadUrl: "https://slack.com/archives/C1/p10",
		});
		expect(input.title).toBe("定例 議事録 2026-12-10");
		expect(input.markdown).toBe(
			[
				"## 日時",
				"",
				"12/10（木）10:30〜11:00",
				"",
				"## 参加者",
				"",
				"- alice@example.com",
				"- bob@example.com",
				"- slack U3",
				"",
				"## アジェンダ",
				"",
			].join("\n"),
		);
		expect(harness.events.addEvent).toHaveBeenCalledWith(alice, {
			title: "定例",
			start: jst("2026-12-10T10:30"),
			end: jst("2026-12-10T11:00"),
			attendees: ["bob@example.com"],
			meet: true,
			description: "議事録: https://docs.google.com/document/d/doc1/edit",
			id: expect.any(String),
		});
		expect(ephemerals).toEqual([]);
		const text = cardText(edits[0]);
		expect(text).toContain(
			"📝 議事録: https://docs.google.com/document/d/doc1/edit",
		);
		expect(text).toContain("https://meet.google.com/abc-defg-hij");
		expect(text).not.toContain("用意できませんでした");
		expect(harness.store.get(proposal.id)).toMatchObject({
			status: "scheduled",
			minutesUrl: "https://docs.google.com/document/d/doc1/edit",
		});
	});

	it("議事録のドキュメントを作れなくても予定は入れ、カードに作れなかったことを出す", async () => {
		const harness = setup(
			{ U1: [], U2: [], U3: [] },
			{ minutes: new Error("drive.file not granted") },
		);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const proposal = proposed(harness, undefined, undefined, true);

		const { edits, ephemerals, done } = pick(harness, proposal.id);
		await done;

		expect(harness.minutes.createDocument).toHaveBeenCalledOnce();
		expect(harness.events.addEvent).toHaveBeenCalledOnce();
		expect(harness.events.addEvent.mock.calls[0][1]).not.toHaveProperty(
			"description",
		);
		expect(ephemerals).toEqual([]);
		expect(cardTitle(edits[0])).toBe("予定を入れました");
		expect(cardText(edits[0])).toContain(
			"議事録のドキュメントは用意できませんでした",
		);
		expect(harness.store.get(proposal.id)).toMatchObject({
			status: "scheduled",
			minutesUrl: null,
		});
	});

	it("ドキュメントを作る口が無ければ作らずに予定を入れ、カードに作れなかったことを出す", async () => {
		const harness = setup({ U1: [], U2: [], U3: [] }, { minutes: null });
		const proposal = proposed(harness, undefined, undefined, true);

		const { edits, done } = pick(harness, proposal.id);
		await done;

		expect(harness.minutes.createDocument).not.toHaveBeenCalled();
		expect(harness.store.get(proposal.id)?.status).toBe("scheduled");
		expect(cardText(edits[0])).toContain(
			"議事録のドキュメントは用意できませんでした",
		);
	});

	it("ドキュメントを作った後に予定を入れられなければ、押し直したときは同じドキュメントを使う", async () => {
		const harness = setup({ U1: [], U2: [], U3: [] });
		vi.spyOn(console, "error").mockImplementation(() => {});
		harness.events.addEvent.mockRejectedValueOnce(new Error("503"));
		const proposal = proposed(harness, undefined, undefined, true);

		const first = pick(harness, proposal.id);
		await first.done;
		expect(first.ephemerals[0]).toContain("入れられませんでした");
		expect(harness.store.get(proposal.id)).toMatchObject({
			status: "proposed",
			minutesUrl: "https://docs.google.com/document/d/doc1/edit",
		});

		const second = pick(harness, proposal.id);
		await second.done;
		expect(harness.minutes.createDocument).toHaveBeenCalledOnce();
		expect(harness.events.addEvent).toHaveBeenCalledTimes(2);
		expect(harness.events.addEvent.mock.calls[1][1].description).toBe(
			"議事録: https://docs.google.com/document/d/doc1/edit",
		);
		expect(harness.events.addEvent.mock.calls[1][1].id).toBe(
			harness.events.addEvent.mock.calls[0][1].id,
		);
		expect(harness.store.get(proposal.id)?.status).toBe("scheduled");
	});

	it("押した候補が埋まっていたら、まだ空いている残りの候補でカードを出し直し、予定は入れない", async () => {
		const harness = setup({
			U1: [],
			U2: [{ start: jst("2026-12-10T10:30"), end: jst("2026-12-10T11:00") }],
			U3: [{ start: jst("2026-12-10T11:00"), end: jst("2026-12-10T11:30") }],
		});
		const proposal = proposed(harness);
		const { actionEvent, edits } = event({
			kind: "pick",
			proposalId: proposal.id,
			start: jst("2026-12-10T10:30"),
		});

		await handleMeetingAction(
			actionEvent,
			(payload, user) => harness.desk.press(payload, user),
			"ja",
		);

		expect(harness.events.addEvent).not.toHaveBeenCalled();
		expect(harness.calendar.busyIntervals).toHaveBeenCalledWith(alice, {
			from: jst("2026-12-10T10:00"),
			to: jst("2026-12-10T11:30"),
		});
		expect(edits).toHaveLength(1);
		expect(cardTitle(edits[0])).toBe("日程の候補");
		expect(cardText(edits[0])).toContain(
			"12/10（木）10:30〜11:00 は埋まっていました",
		);
		expect(buttons(edits[0]).map((button) => button.label)).toEqual([
			"12/10（木）10:00〜10:30",
			"やめる",
		]);
		expect(harness.store.get(proposal.id)?.candidates).toEqual([
			slotAt("2026-12-10T10:00"),
		]);
	});

	it("依頼者以外が押すと、押した人にだけ断りを伝え、カードも予定も変えない", async () => {
		const harness = setup({ U1: [], U2: [] });
		const proposal = proposed(harness);
		const { actionEvent, edits, ephemerals } = event(
			{ kind: "pick", proposalId: proposal.id, start: jst("2026-12-10T10:00") },
			bob.userId,
		);

		await handleMeetingAction(
			actionEvent,
			(payload, user) => harness.desk.press(payload, user),
			"ja",
		);

		expect(edits).toEqual([]);
		expect(ephemerals).toEqual([
			"この日程調整のボタンを押せるのは <@U1> さんだけです",
		]);
		expect(harness.calendar.busyIntervals).not.toHaveBeenCalled();
		expect(harness.store.get(proposal.id)?.status).toBe("proposed");
	});

	it("カレンダーに書ける連携が無ければ、押した人に連携し直しを頼み、候補を残す", async () => {
		const harness = setup({ U1: [] }, { added: null });
		const proposal = proposed(harness, undefined, []);
		const { actionEvent, edits, ephemerals } = event({
			kind: "pick",
			proposalId: proposal.id,
			start: jst("2026-12-10T10:00"),
		});

		await handleMeetingAction(
			actionEvent,
			(payload, user) => harness.desk.press(payload, user),
			"ja",
		);

		expect(harness.events.addEvent).toHaveBeenCalledWith(alice, {
			title: "定例",
			start: jst("2026-12-10T10:00"),
			end: jst("2026-12-10T10:30"),
			attendees: [],
			meet: true,
			id: expect.any(String),
		});
		expect(edits).toEqual([]);
		expect(ephemerals[0]).toContain("連携し直して");
		expect(harness.store.get(proposal.id)?.status).toBe("proposed");
	});

	it("やめると取り消し、2回目は押した人にもう終わったことを伝える", async () => {
		const harness = setup();
		const proposal = proposed(harness);
		const press = (payload: MeetingActionPayload, user: ChatUser) =>
			harness.desk.press(payload, user);

		const first = event({ kind: "abort", proposalId: proposal.id });
		await handleMeetingAction(first.actionEvent, press, "ja");
		expect(cardTitle(first.edits[0])).toBe("日程調整をやめました");
		expect(harness.store.get(proposal.id)?.status).toBe("cancelled");

		const second = event({
			kind: "pick",
			proposalId: proposal.id,
			start: jst("2026-12-10T10:00"),
		});
		await handleMeetingAction(second.actionEvent, press, "ja");
		expect(second.ephemerals).toEqual(["この日程調整はもうやめました"]);
		expect(harness.events.addEvent).not.toHaveBeenCalled();
	});

	it("カードに無い候補は断る", async () => {
		const harness = setup({ U1: [] });
		harness.setLocale("en");
		const proposal = proposed(harness);
		const { actionEvent, ephemerals } = event({
			kind: "pick",
			proposalId: proposal.id,
			start: jst("2026-12-10T15:00"),
		});
		await handleMeetingAction(
			actionEvent,
			(payload, user) => harness.desk.press(payload, user),
			"en",
		);
		expect(ephemerals).toEqual([
			"That option is no longer offered. Please choose from the card's current options",
		]);
		expect(harness.events.addEvent).not.toHaveBeenCalled();
	});
});

describe("meetingCard", () => {
	it("英語でも組める", () => {
		const store = new MeetingStore(threadDatabase(), () => NOW);
		const proposal = store.create({
			timeZone: "Asia/Tokyo",
			requestedBy: alice,
			title: "Weekly",
			durationMinutes: 30,
			attendees: [bob],
			candidates: [slotAt("2026-12-10T10:00")],
		});
		const card = meetingCard(proposal, "en");
		expect(cardTitle(card)).toBe("Meeting time options");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"Thu, Dec 10 10:00–10:30",
			"Stop",
		]);
	});
});
