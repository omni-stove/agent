import type { CardElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolError } from "../conversation/errors";
import {
	type CalendarInput,
	calendarTool,
} from "../conversation/tools/calendar";
import type { CalendarChangeToolOutput } from "../conversation/tools/calendar-change-input";
import {
	type AddedCalendarEvent,
	CALENDAR_EVENTS_SCOPE,
	type CalendarEventDetail,
	type CalendarEventPatch,
	type EventResponse,
	GoogleCalendarEventChangedError,
	GoogleCalendarEventNotFoundError,
	GoogleCalendarEventsError,
	type NewCalendarEvent,
} from "../google/calendar-events";
import type { Locale } from "../i18n/locale";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env, ToolContext } from "../types";
import {
	type CalendarChangeActionEvent,
	handleCalendarChangeAction,
} from "./actions";
import {
	CALENDAR_CHANGE_ACTION_PREFIX,
	type CalendarChangeActionPayload,
	type CalendarChangePost,
	calendarChangeCard,
	parseCalendarChangeAction,
} from "./card";
import { CalendarChangeDesk } from "./desk";
import { CalendarChangeStore } from "./store";

afterEach(() => {
	vi.restoreAllMocks();
});

const jst = (iso: string) => Date.parse(`${iso}+09:00`);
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

/** An event alice organizes with bob and carol as guests, unless `overrides` say otherwise. */
function detail(
	overrides: Partial<CalendarEventDetail> = {},
): CalendarEventDetail {
	return {
		id: "evt1",
		allDay: false,
		start: jst("2026-12-10T10:00"),
		end: jst("2026-12-10T11:00"),
		title: "定例",
		location: "会議室A",
		htmlLink: "https://calendar.google.com/evt1",
		organizerIsSelf: true,
		organizer: { email: "alice@example.com" },
		attendees: [
			{
				email: "alice@example.com",
				responseStatus: "accepted",
				self: true,
				organizer: true,
				optional: false,
			},
			{
				email: "bob@example.com",
				responseStatus: "needsAction",
				self: false,
				organizer: false,
				optional: false,
			},
			{
				email: "carol@example.com",
				responseStatus: "accepted",
				self: false,
				organizer: false,
				optional: false,
			},
		],
		selfResponse: "accepted",
		etag: '"v1"',
		...overrides,
	} as CalendarEventDetail;
}

/** An invitation bob organizes, to which alice has not answered yet. */
function invitation(): CalendarEventDetail {
	return detail({
		organizerIsSelf: false,
		organizer: { email: "bob@example.com" },
		attendees: [
			{
				email: "bob@example.com",
				responseStatus: "accepted",
				self: false,
				organizer: true,
				optional: false,
			},
			{
				email: "alice@example.com",
				responseStatus: "needsAction",
				self: true,
				organizer: false,
				optional: false,
			},
		],
		selfResponse: "needsAction",
	});
}

/**
 * A desk over a fresh thread database and a fake Calendar whose events.get answers `event` (an Error makes it
 * throw, `null` reads as no scope), where alice linked with the scope that writes events unless `scopes` says
 * otherwise (`null`: not linked).
 */
function setup(
	options: {
		event?: CalendarEventDetail | null | Error;
		scopes?: string | null;
		added?: AddedCalendarEvent | null | Error;
		updated?: CalendarEventDetail | null | Error;
		deleted?: boolean | null | Error;
		responded?: CalendarEventDetail | null | Error;
	} = {},
) {
	const answer = <T>(value: T | Error): T => {
		if (value instanceof Error) {
			throw value;
		}
		return value;
	};
	const events = {
		getEvent: vi.fn(
			async (_user: ChatUser, _eventId: string, _calendarId?: string) =>
				answer(options.event === undefined ? detail() : options.event),
		),
		addEvent: vi.fn(
			async (_user: ChatUser, _event: NewCalendarEvent, _calendarId?: string) =>
				answer(
					options.added === undefined
						? { id: "new1", htmlLink: "https://calendar.google.com/new1" }
						: options.added,
				),
		),
		updateEvent: vi.fn(
			async (
				_user: ChatUser,
				_eventId: string,
				_patch: CalendarEventPatch,
				_calendarId?: string,
				_options?: { ifMatch?: string },
			) =>
				answer(
					options.updated === undefined
						? detail({ title: "週次定例" })
						: options.updated,
				),
		),
		deleteEvent: vi.fn(
			async (
				_user: ChatUser,
				_eventId: string,
				_calendarId?: string,
				_options?: { ifMatch?: string },
			) => answer(options.deleted === undefined ? true : options.deleted),
		),
		respondToEvent: vi.fn(
			async (
				_user: ChatUser,
				_eventId: string,
				_response: EventResponse,
				_calendarId?: string,
			) =>
				answer(
					options.responded === undefined ? invitation() : options.responded,
				),
		),
	};
	const scopes =
		options.scopes === undefined ? CALENDAR_EVENTS_SCOPE : options.scopes;
	const links = {
		find: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId && scopes !== null ? { scopes } : null,
		),
	};
	const store = new CalendarChangeStore(threadDatabase(), () => NOW);
	const clock = { now: NOW };
	const desk = new CalendarChangeDesk({
		store,
		events,
		links,
		locale: () => "ja",
		now: () => clock.now,
	});
	const writes = () => [
		...events.addEvent.mock.calls,
		...events.updateEvent.mock.calls,
		...events.deleteEvent.mock.calls,
		...events.respondToEvent.mock.calls,
	];
	const calendar = calendarTool({ changes: desk, now: () => NOW });
	// Only the change operations are offered, so every output is a change's.
	const tool = {
		run: (input: CalendarInput, toolContext: ToolContext) =>
			calendar.run(input, toolContext) as Promise<CalendarChangeToolOutput>,
	};
	return { desk, store, events, links, writes, clock, tool };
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

function postOf(output: { posts: CalendarChangePost[] }): CalendarChangePost {
	const [post] = output.posts;
	if (post === undefined) {
		throw new Error("expected a card");
	}
	return post;
}

function event(
	payload: CalendarChangeActionPayload | string,
	userId = alice.userId,
) {
	const edits: CardElement[] = [];
	const ephemerals: string[] = [];
	const actionEvent: CalendarChangeActionEvent = {
		actionId:
			typeof payload === "string"
				? payload
				: `${CALENDAR_CHANGE_ACTION_PREFIX}${payload.kind}`,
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
			async post() {},
			async postEphemeral(_user, message) {
				ephemerals.push(message);
			},
		},
	};
	return { actionEvent, edits, ephemerals };
}

async function press(
	harness: ReturnType<typeof setup>,
	payload: CalendarChangeActionPayload,
	userId = alice.userId,
) {
	const pressed = event(payload, userId);
	const handled = await handleCalendarChangeAction(
		pressed.actionEvent,
		(value, user) => harness.desk.press(value, user),
		"ja",
	);
	return { ...pressed, handled };
}

describe("calendar: create", () => {
	it("すぐには書き込まず提案を記録し、内容と通知の有無を書いたカードを返す", async () => {
		const harness = setup();
		const { tool } = harness;

		const output = await tool.run(
			{
				operation: "create",
				title: "歯医者",
				start: "2026-12-10T10:00",
				end: "2026-12-10T11:00",
				location: "駅前クリニック",
			},
			context(),
		);

		expect(harness.writes()).toEqual([]);
		expect(harness.events.getEvent).not.toHaveBeenCalled();
		const stored = harness.store.get(output.change_id);
		expect(stored).toMatchObject({
			operation: "create",
			createdBy: alice,
			calendarId: "primary",
			eventId: null,
			status: "pending",
			event: {
				title: "歯医者",
				time: {
					start: jst("2026-12-10T10:00"),
					end: jst("2026-12-10T11:00"),
				},
				location: "駅前クリニック",
			},
		});

		const card = calendarChangeCard(postOf(output).change, "ja");
		expect(cardTitle(card)).toBe("予定を追加しますか？");
		const text = cardText(card);
		expect(text).toContain("*タイトル*: 歯医者");
		expect(text).toContain("*日時*: 12/10（木）10:00〜11:00");
		expect(text).toContain("*場所*: 駅前クリニック");
		expect(text).toContain("*カレンダー*: メインのカレンダー");
		expect(text).toContain("誰にも通知は届きません");
		expect(text).toContain("押せるのは <@U1> さんだけです");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"実行する",
			"やめる",
		]);
		expect(
			buttons(card).every((button) =>
				button.id.startsWith(CALENDAR_CHANGE_ACTION_PREFIX),
			),
		).toBe(true);
	});

	it("終日の予定は終わりの日を含めて受け、終わりが無ければ 1 時間・1 日にする", async () => {
		const harness = setup();
		const { tool } = harness;

		const allDay = await tool.run(
			{
				operation: "create",
				title: "出張",
				start: "2026-12-10",
				end: "2026-12-11",
			},
			context(),
		);
		expect(postOf(allDay).change).toMatchObject({
			event: { time: { startDate: "2026-12-10", endDate: "2026-12-12" } },
		});
		expect(cardText(calendarChangeCard(postOf(allDay).change, "ja"))).toContain(
			"*日時*: 12/10（木）〜12/11（金） 終日",
		);

		const oneHour = await tool.run(
			{
				operation: "create",
				title: "面談",
				start: "2026-12-10T15:00:00+09:00",
			},
			context(),
		);
		expect(postOf(oneHour).change).toMatchObject({
			event: {
				time: {
					start: jst("2026-12-10T15:00"),
					end: jst("2026-12-10T16:00"),
				},
			},
		});

		// 今日の終日の予定は、もう始まっていても作れる。
		const today = await tool.run(
			{ operation: "create", title: "在宅", start: "2026-12-09" },
			context(),
		);
		expect(postOf(today).change).toMatchObject({
			event: { time: { startDate: "2026-12-09", endDate: "2026-12-10" } },
		});
	});

	it.each<[string, Record<string, unknown>, RegExp]>([
		["過去の日時", { title: "歯医者", start: "2026-12-09T09:00" }, /過ぎて/],
		["過去の日付", { title: "歯医者", start: "2026-12-08" }, /過ぎて/],
		["空のタイトル", { title: " ", start: "2026-12-10T10:00" }, /空/],
		["読めない日時", { title: "歯医者", start: "12/10 10:00" }, /YYYY-MM-DD/],
		[
			"日時と日付の混在",
			{ title: "歯医者", start: "2026-12-10T10:00", end: "2026-12-11" },
			/どちらも/,
		],
		[
			"逆さの日時",
			{ title: "歯医者", start: "2026-12-10T10:00", end: "2026-12-10T09:00" },
			/より前/,
		],
	])("%s は断り、何も記録しない", async (_, input, reason) => {
		const harness = setup();
		await expect(
			harness.tool.run({ operation: "create", ...input } as never, context()),
		).rejects.toThrow(reason);
		expect(harness.links.find).not.toHaveBeenCalled();
		expect(harness.store.get(1)).toBeNull();
	});

	it("Google を連携していない・書く許可がないときは list と同じ文面で案内し、final にする", async () => {
		for (const scopes of [
			null,
			"https://www.googleapis.com/auth/calendar.readonly",
		]) {
			const harness = setup({ scopes });
			const error = await harness.tool
				.run(
					{ operation: "create", title: "歯医者", start: "2026-12-10T10:00" },
					context(),
				)
				.catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(ToolError);
			expect((error as ToolError).message).toBe(
				"Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してから、もう一度頼んでください",
			);
			expect((error as ToolError).final).toBe(true);
			expect(harness.store.get(1)).toBeNull();
		}
	});

	it("連携が切れたことは、その理由のまま伝える", async () => {
		const harness = setup();
		harness.links.find.mockRejectedValueOnce(
			new ReferenceReadError("Google の連携が切れました"),
		);
		await expect(
			harness.tool.run(
				{ operation: "create", title: "歯医者", start: "2026-12-10T10:00" },
				context(),
			),
		).rejects.toThrow("Google の連携が切れました");
	});
});

describe("calendar: 予定の変更の operation", () => {
	it.each<[string, Record<string, unknown>, RegExp]>([
		[
			"operation が無い",
			{ title: "歯医者" },
			/create・update・delete・respond/,
		],
		[
			"知らない operation",
			{ operation: "move", event_id: "evt1" },
			/create・update・delete・respond/,
		],
		[
			"respond で返事が無い",
			{ operation: "respond", event_id: "evt1" },
			/accepted・declined・tentative/,
		],
		["delete で予定 ID が無い", { operation: "delete" }, /event_id/],
	])("%s は断り、予定を読まない", async (_, input, reason) => {
		const harness = setup();
		await expect(harness.tool.run(input as never, context())).rejects.toThrow(
			reason,
		);
		expect(harness.links.find).not.toHaveBeenCalled();
		expect(harness.events.getEvent).not.toHaveBeenCalled();
	});
});

describe("calendar: update", () => {
	it("今の予定を読み、変更前と変更後を並べ、参加者全員に通知が届くことを書く", async () => {
		const harness = setup();
		const { tool } = harness;

		const output = await tool.run(
			{
				operation: "update",
				event_id: "evt1",
				calendar_id: "primary",
				title: "週次定例",
				start: "2026-12-11T14:00",
				end: "2026-12-11T15:00",
			},
			context(),
		);

		expect(harness.events.getEvent).toHaveBeenCalledWith(
			alice,
			"evt1",
			"primary",
		);
		expect(harness.writes()).toEqual([]);
		const card = calendarChangeCard(postOf(output).change, "ja");
		expect(cardTitle(card)).toBe("予定を変更しますか？");
		const text = cardText(card);
		const before = text.indexOf("*変更前*");
		const after = text.indexOf("*変更後*");
		expect(before).toBeGreaterThanOrEqual(0);
		expect(after).toBeGreaterThan(before);
		expect(text.slice(before, after)).toContain("*タイトル*: 定例");
		expect(text.slice(before, after)).toContain(
			"*日時*: 12/10（木）10:00〜11:00",
		);
		expect(text.slice(after)).toContain("*タイトル*: 週次定例");
		expect(text.slice(after)).toContain("*日時*: 12/11（金）14:00〜15:00");
		expect(text.slice(after)).toContain("*場所*: 会議室A");
		expect(text).toContain("参加者 2 人全員に変更の通知が届きます");
	});

	it("参加者のいない予定なら、通知は届かないと書く", async () => {
		const harness = setup({
			event: detail({
				attendees: [],
				selfResponse: null,
			}),
		});
		const output = await harness.tool.run(
			{ operation: "update", event_id: "evt1", location: "" },
			context(),
		);

		const text = cardText(calendarChangeCard(postOf(output).change, "ja"));
		expect(text).toContain("参加者はいないので、誰にも通知は届きません");
		expect(text.slice(text.indexOf("*変更後*"))).toContain("*場所*: （なし）");
	});

	it("自分が主催者でない予定の変更は、欠席の返事を案内して final で断る", async () => {
		const harness = setup({ event: invitation() });

		const error = await harness.tool
			.run(
				{ operation: "update", event_id: "evt1", title: "別の件名" },
				context(),
			)
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ToolError);
		expect((error as ToolError).message).toContain("主催していない");
		expect((error as ToolError).message).toContain("欠席");
		expect((error as ToolError).final).toBe(true);
		expect(harness.store.get(1)).toBeNull();
		expect(harness.writes()).toEqual([]);
	});

	it("見つからない予定は、id を確かめ直せるよう final にしない", async () => {
		const harness = setup({
			event: new GoogleCalendarEventNotFoundError("gone"),
		});
		const error = await harness.tool
			.run(
				{ operation: "update", event_id: "evt9", title: "別の件名" },
				context(),
			)
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ToolError);
		expect((error as ToolError).final).toBe(false);
		expect((error as ToolError).message).toContain("evt9");
	});

	it.each<[string, Record<string, unknown>, RegExp]>([
		["変える内容が無い", { event_id: "evt1" }, /変える内容/],
		["始まりだけ", { event_id: "evt1", start: "2026-12-11T14:00" }, /両方/],
		["予定 ID が無い", { event_id: " ", title: "x" }, /event_id/],
	])("%s は断り、予定を読まない", async (_, input, reason) => {
		const harness = setup();
		await expect(
			harness.tool.run({ operation: "update", ...input } as never, context()),
		).rejects.toThrow(reason);
		expect(harness.events.getEvent).not.toHaveBeenCalled();
	});
});

describe("calendar: delete", () => {
	it("消す予定と、参加者に取り消しの通知が届くことを書く", async () => {
		const harness = setup();

		const output = await harness.tool.run(
			{ operation: "delete", event_id: "evt1" },
			context(),
		);

		const card = calendarChangeCard(postOf(output).change, "ja");
		expect(cardTitle(card)).toBe("予定を削除しますか？");
		const text = cardText(card);
		expect(text).toContain("*対象の予定*");
		expect(text).toContain("*タイトル*: 定例");
		expect(text).toContain("参加者 2 人全員に取り消しの通知が届きます");
		expect(harness.writes()).toEqual([]);
	});

	it("自分が主催者でない予定の削除は final で断る", async () => {
		const harness = setup({ event: invitation() });

		const error = await harness.tool
			.run({ operation: "delete", event_id: "evt1" }, context())
			.catch((caught: unknown) => caught);

		expect((error as ToolError).message).toContain("削除できません");
		expect((error as ToolError).message).toContain("欠席");
		expect((error as ToolError).final).toBe(true);
	});
});

describe("calendar: respond", () => {
	it("招待された予定への返事を、主催者に届くと書いたカードにする", async () => {
		const harness = setup({ event: invitation() });

		const output = await harness.tool.run(
			{ operation: "respond", event_id: "evt1", response: "declined" },
			context(),
		);

		const card = calendarChangeCard(postOf(output).change, "ja");
		expect(cardTitle(card)).toBe("出欠を返事しますか？");
		const text = cardText(card);
		expect(text).toContain("*返事*: 欠席");
		expect(text).toContain("主催者と参加者に返事が届きます");
	});

	it("自分が主催する予定と、招待されていない予定には返事できない", async () => {
		const own = setup();
		await expect(
			own.tool.run(
				{ operation: "respond", event_id: "evt1", response: "accepted" },
				context(),
			),
		).rejects.toThrow("自分が主催している");

		const other = setup({
			event: detail({
				organizerIsSelf: false,
				organizer: { email: "bob@example.com" },
				attendees: [],
				selfResponse: null,
			}),
		});
		await expect(
			other.tool.run(
				{ operation: "respond", event_id: "evt1", response: "accepted" },
				context(),
			),
		).rejects.toThrow("招待されていない");
	});
});

describe("handleCalendarChangeAction", () => {
	async function proposedCreate(harness: ReturnType<typeof setup>) {
		const output = await harness.tool.run(
			{ operation: "create", title: "歯医者", start: "2026-12-10T10:00" },
			context(),
		);
		return output.change_id;
	}

	it("頼んだ人以外の押下は本人にだけ断り、何も書き込まずカードも変えない", async () => {
		const harness = setup();
		const changeId = await proposedCreate(harness);

		const { handled, edits, ephemerals } = await press(
			harness,
			{ kind: "confirm", changeId },
			bob.userId,
		);

		expect(handled).toBe(true);
		expect(ephemerals).toEqual([
			"このカードのボタンを押せるのは <@U1> さんだけです",
		]);
		expect(edits).toEqual([]);
		expect(harness.writes()).toEqual([]);
		expect(harness.store.get(changeId)?.status).toBe("pending");
	});

	it("「やめる」は何も書き込まず、カードをやめたと書き換える", async () => {
		const harness = setup();
		const changeId = await proposedCreate(harness);

		const { edits, ephemerals } = await press(harness, {
			kind: "abort",
			changeId,
		});

		expect(harness.writes()).toEqual([]);
		expect(ephemerals).toEqual([]);
		expect(harness.store.get(changeId)).toMatchObject({
			status: "cancelled",
			decidedAt: NOW,
		});
		const [card] = edits;
		expect(cardTitle(card)).toBe("予定の追加をやめました");
		expect(buttons(card)).toEqual([]);
		expect(cardText(card)).toContain("<@U1> さんがやめました");
	});

	it("「実行する」で予定を追加し、カードを「追加しました」とリンクに書き換える", async () => {
		const harness = setup();
		const changeId = await proposedCreate(harness);

		const { edits } = await press(harness, { kind: "confirm", changeId });

		expect(harness.events.addEvent).toHaveBeenCalledWith(
			alice,
			{
				title: "歯医者",
				start: jst("2026-12-10T10:00"),
				end: jst("2026-12-10T11:00"),
				id: expect.stringMatching(/^[0-9a-v]{5,1024}$/),
			},
			"primary",
		);
		expect(harness.store.get(changeId)).toMatchObject({
			status: "done",
			eventId: "new1",
			link: "https://calendar.google.com/new1",
		});
		const [card] = edits;
		expect(cardTitle(card)).toBe("追加しました");
		expect(buttons(card)).toEqual([]);
		expect(cardText(card)).toContain(
			"📅 カレンダーの予定: https://calendar.google.com/new1",
		);
	});

	it("押した時には予定の日時が過ぎていたら、何も書き込まず failed にする", async () => {
		const harness = setup();
		const changeId = await proposedCreate(harness);
		harness.clock.now = jst("2026-12-10T10:30");

		const { edits } = await press(harness, { kind: "confirm", changeId });

		expect(harness.writes()).toEqual([]);
		expect(harness.store.get(changeId)).toMatchObject({
			status: "failed",
			failure: "in_past",
		});
		expect(cardText(edits[0])).toContain("予定の日時がもう過ぎています");
	});

	it("変更・削除・返事をそれぞれ実行し、カードを書き換える", async () => {
		const harness = setup();
		const updated = await harness.tool.run(
			{
				operation: "update",
				event_id: "evt1",
				title: "週次定例",
				start: "2026-12-10",
				end: "2026-12-10",
			},
			context(),
		);
		const changed = await press(harness, {
			kind: "confirm",
			changeId: updated.change_id,
		});
		expect(harness.events.updateEvent).toHaveBeenCalledWith(
			alice,
			"evt1",
			{ title: "週次定例", startDate: "2026-12-10", endDate: "2026-12-11" },
			"primary",
			{ ifMatch: '"v1"' },
		);
		expect(cardTitle(changed.edits[0])).toBe("変更しました");
		expect(cardText(changed.edits[0])).toContain(
			"https://calendar.google.com/evt1",
		);

		const deleted = await harness.tool.run(
			{ operation: "delete", event_id: "evt1" },
			context(),
		);
		const removed = await press(harness, {
			kind: "confirm",
			changeId: deleted.change_id,
		});
		expect(harness.events.deleteEvent).toHaveBeenCalledWith(
			alice,
			"evt1",
			"primary",
			{ ifMatch: '"v1"' },
		);
		expect(cardTitle(removed.edits[0])).toBe("削除しました");

		harness.events.getEvent.mockResolvedValueOnce(invitation());
		const responded = await harness.tool.run(
			{ operation: "respond", event_id: "evt1", response: "declined" },
			context(),
		);
		const answered = await press(harness, {
			kind: "confirm",
			changeId: responded.change_id,
		});
		expect(harness.events.respondToEvent).toHaveBeenCalledWith(
			alice,
			"evt1",
			"declined",
			"primary",
		);
		expect(cardTitle(answered.edits[0])).toBe("欠席と返事しました");
	});

	it("実行に失敗したら、カードに理由を出す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const harness = setup({
			updated: new GoogleCalendarEventsError("events.patch failed: 403"),
		});
		const output = await harness.tool.run(
			{ operation: "update", event_id: "evt1", title: "週次定例" },
			context(),
		);

		const { edits } = await press(harness, {
			kind: "confirm",
			changeId: output.change_id,
		});

		expect(harness.store.get(output.change_id)).toMatchObject({
			status: "failed",
			failure: "failed",
		});
		const [card] = edits;
		expect(cardTitle(card)).toBe("予定を変更できませんでした");
		expect(buttons(card)).toEqual([]);
		expect(cardText(card)).toContain("Google カレンダーが受け付けませんでした");
	});

	it.each([
		["update", { operation: "update", event_id: "evt1", title: "週次定例" }],
		["delete", { operation: "delete", event_id: "evt1" }],
	] as const)(
		"カードを出したあとに予定が変わっていたら、%s を実行せずにやり直しを案内してカードを閉じる",
		async (operation, input) => {
			const harness = setup({
				updated: new GoogleCalendarEventChangedError("412"),
				deleted: new GoogleCalendarEventChangedError("412"),
			});
			const output = await harness.tool.run(input as never, context());

			const { edits } = await press(harness, {
				kind: "confirm",
				changeId: output.change_id,
			});

			const writes = harness.writes();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.[1]).toBe("evt1");
			expect(writes[0]?.at(-1)).toEqual({ ifMatch: '"v1"' });
			expect(
				(operation === "update"
					? harness.events.updateEvent
					: harness.events.deleteEvent
				).mock.calls,
			).toHaveLength(1);
			expect(harness.store.get(output.change_id)).toMatchObject({
				status: "failed",
				failure: "changed",
			});
			const [card] = edits;
			expect(buttons(card)).toEqual([]);
			expect(cardText(card)).toContain("確認のあとで予定が変わったので");
			expect(cardText(card)).toContain("もう一度頼んでください");
		},
	);

	it("実行するときに連携が無くなっていれば、連携の案内をカードに出す", async () => {
		const harness = setup({ added: null });
		const changeId = await proposedCreate(harness);

		const { edits } = await press(harness, { kind: "confirm", changeId });

		expect(cardText(edits[0])).toContain(
			"カレンダーの予定を読める許可付きで連携してから",
		);
	});

	it("もう決まった変更をもう一度押すと、カードを描き直して本人に伝える", async () => {
		const harness = setup();
		const changeId = await proposedCreate(harness);
		await press(harness, { kind: "abort", changeId });

		const { edits, ephemerals } = await press(harness, {
			kind: "confirm",
			changeId,
		});

		expect(harness.writes()).toEqual([]);
		expect(cardTitle(edits[0])).toBe("予定の追加をやめました");
		expect(ephemerals).toEqual(["この予定の変更はもうやめました"]);
	});

	it("ほかのカードのボタンは扱わない", async () => {
		const harness = setup();
		const { actionEvent } = event("meeting:abort");
		await expect(
			handleCalendarChangeAction(
				actionEvent,
				(value, user) => harness.desk.press(value, user),
				"ja",
			),
		).resolves.toBe(false);
	});
});

describe("parseCalendarChangeAction", () => {
	it.each<
		[string, string, string | undefined, CalendarChangeActionPayload | null]
	>([
		[
			"実行する",
			"calendar_change:confirm",
			JSON.stringify({ kind: "confirm", changeId: 3 }),
			{ kind: "confirm", changeId: 3 },
		],
		[
			"やめる",
			"calendar_change:abort",
			JSON.stringify({ kind: "abort", changeId: 3 }),
			{ kind: "abort", changeId: 3 },
		],
		[
			"ほかのカード",
			"meeting:abort",
			JSON.stringify({ kind: "abort", changeId: 3 }),
			null,
		],
		["値の無いボタン", "calendar_change:abort", undefined, null],
		[
			"知らない種類",
			"calendar_change:confirm",
			JSON.stringify({ kind: "pick", changeId: 3 }),
			null,
		],
		[
			"数でない ID",
			"calendar_change:abort",
			JSON.stringify({ kind: "abort", changeId: "3" }),
			null,
		],
	])("%s", (_, actionId, value, expected) => {
		expect(parseCalendarChangeAction(actionId, value)).toEqual(expected);
	});
});

describe("calendarChangeCard (en)", () => {
	it("英語のスレッドでは英語で書く", async () => {
		const harness = setup();
		const output = await harness.tool.run(
			{ operation: "update", event_id: "evt1", title: "Weekly" },
			context(alice, "en"),
		);
		const card = calendarChangeCard(postOf(output).change, "en");
		expect(cardTitle(card)).toBe("Change this event?");
		expect(cardText(card)).toContain("*When*: Thu, Dec 10 10:00–11:00");
		expect(cardText(card)).toContain(
			"All 2 guests will be notified of the change",
		);
	});
});
