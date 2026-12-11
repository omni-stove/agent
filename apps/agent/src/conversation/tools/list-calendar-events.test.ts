import { describe, expect, it, vi } from "vitest";
import {
	GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
} from "../../google/calendar-agenda";
import { CALENDAR_EVENTS_SCOPE } from "../../google/calendar-events";
import { ReferenceReadError } from "../../references/types";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	listCalendarEventsTool,
	MAX_EVENTS,
	MAX_RANGE_DAYS,
} from "./list-calendar-events";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const jst = (iso: string) => Date.parse(`${iso}+09:00`);
// 2026-12-10 (Thu) 08:30 JST.
const NOW = jst("2026-12-10T08:30");

const context = (user: ChatUser = alice, locale: "ja" | "en" = "ja") =>
	({
		threadId: "slack:C0DEV:1.0",
		user,
		locale,
		files: [],
	}) as unknown as ToolContext;

/** An `events.list` answer for 2026-12-10 (JST), as Google gives it. */
const DAY = {
	kind: "calendar#events",
	items: [
		{
			id: "offsite",
			status: "confirmed",
			summary: "合宿",
			htmlLink: "https://www.google.com/calendar/event?eid=b2Zmc2l0ZQ",
			start: { date: "2026-12-10" },
			end: { date: "2026-12-12" },
		},
		{
			id: "holiday",
			status: "confirmed",
			summary: "有給",
			start: { date: "2026-12-10" },
			end: { date: "2026-12-11" },
		},
		{
			id: "standup_20261210T010000Z",
			status: "confirmed",
			summary: "朝会",
			htmlLink: "https://www.google.com/calendar/event?eid=c3RhbmR1cA",
			hangoutLink: "https://meet.google.com/abc-defg-hij",
			organizer: { email: "lead@example.com" },
			attendees: [
				{ email: "lead@example.com", responseStatus: "accepted" },
				{
					email: "alice@example.com",
					self: true,
					responseStatus: "accepted",
				},
			],
			start: { dateTime: "2026-12-10T10:00:00+09:00" },
			end: { dateTime: "2026-12-10T10:15:00+09:00" },
		},
		{
			id: "client",
			status: "confirmed",
			summary: "A 社と打ち合わせ",
			location: "東京都千代田区丸の内1-1-1",
			organizer: { email: "alice@example.com", self: true },
			attendees: [
				{
					email: "alice@example.com",
					self: true,
					responseStatus: "accepted",
				},
				{ email: "client@example.com", responseStatus: "needsAction" },
			],
			start: { dateTime: "2026-12-10T06:00:00Z" },
			end: { dateTime: "2026-12-10T07:00:00Z" },
		},
		{
			id: "busy",
			status: "confirmed",
			start: { dateTime: "2026-12-10T18:00:00+09:00" },
			end: { dateTime: "2026-12-10T19:00:00+09:00" },
		},
	],
};

/**
 * The tool over a Calendar API whose `events.list` answers with `answer`. Alice has linked Google with `scopes`;
 * Bob has not.
 */
function setup(
	answer: (url: URL) => Response | object = () => DAY,
	scopes = `openid email ${CALENDAR_EVENTS_SCOPE}`,
) {
	const urls: URL[] = [];
	const agenda = new GoogleCalendarAgenda({
		links: {
			find: async (user) => (user.userId === alice.userId ? { scopes } : null),
			accessToken: async (user) =>
				user.userId === alice.userId ? "ya29.alice" : null,
		},
		fetch: (async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			urls.push(url);
			const body = answer(url);
			return body instanceof Response ? body : Response.json(body);
		}) as typeof fetch,
	});
	return { urls, tool: listCalendarEventsTool({ agenda, now: () => NOW }) };
}

/** The message of the {@link ToolError} `promise` rejects with, checking that it is posted to the thread as is. */
const posted = async (promise: Promise<unknown>) => {
	const error = await promise.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(ToolError);
	const told = toolErrorMessage(error, "ja");
	expect(told.final).toBe(true);
	return told.message;
};

describe("list_calendar_events", () => {
	it("期間を省けば今日（JST）の予定を、開始順に終日・場所・Meet・リンク付きで返す", async () => {
		const { tool, urls } = setup();

		await expect(tool.run({}, context())).resolves.toEqual({
			period: { from: "2026-12-10", to: "2026-12-10" },
			events: [
				{
					id: "offsite",
					calendar_id: "primary",
					title: "合宿",
					start: "2026-12-10",
					end: "2026-12-11",
					all_day: true,
					link: "https://www.google.com/calendar/event?eid=b2Zmc2l0ZQ",
					organizer_self: false,
					attendee_count: 0,
				},
				{
					id: "holiday",
					calendar_id: "primary",
					title: "有給",
					start: "2026-12-10",
					end: "2026-12-10",
					all_day: true,
					organizer_self: false,
					attendee_count: 0,
				},
				{
					id: "standup_20261210T010000Z",
					calendar_id: "primary",
					title: "朝会",
					start: "2026-12-10T10:00:00+09:00",
					end: "2026-12-10T10:15:00+09:00",
					all_day: false,
					meet_link: "https://meet.google.com/abc-defg-hij",
					link: "https://www.google.com/calendar/event?eid=c3RhbmR1cA",
					organizer_self: false,
					my_response: "accepted",
					attendee_count: 2,
				},
				{
					id: "client",
					calendar_id: "primary",
					title: "A 社と打ち合わせ",
					start: "2026-12-10T15:00:00+09:00",
					end: "2026-12-10T16:00:00+09:00",
					all_day: false,
					location: "東京都千代田区丸の内1-1-1",
					organizer_self: true,
					attendee_count: 2,
				},
				{
					id: "busy",
					calendar_id: "primary",
					title: "（タイトルなし）",
					start: "2026-12-10T18:00:00+09:00",
					end: "2026-12-10T19:00:00+09:00",
					all_day: false,
					organizer_self: false,
					attendee_count: 0,
				},
			],
			truncated: false,
		});
		expect(urls).toHaveLength(1);
		expect(urls[0].searchParams.get("timeMin")).toBe(
			new Date(jst("2026-12-10T00:00")).toISOString(),
		);
		expect(urls[0].searchParams.get("timeMax")).toBe(
			new Date(jst("2026-12-11T00:00")).toISOString(),
		);
		expect(urls[0].searchParams.get("singleEvents")).toBe("true");
		expect(urls[0].searchParams.get("orderBy")).toBe("startTime");
	});

	it("英語のスレッドではタイトルの無い予定を英語で示す", async () => {
		const { tool } = setup(() => ({ items: [DAY.items[4]] }));
		const output = await tool.run({}, context(alice, "en"));
		expect(output.events[0].title).toBe("(No title)");
	});

	it("開始日と終了日の JST の日の始まりから終わりまでを読む", async () => {
		const { tool, urls } = setup(() => ({ items: [] }));
		await expect(
			tool.run({ date_from: "2026-12-14", date_to: "2026-12-18" }, context()),
		).resolves.toEqual({
			period: { from: "2026-12-14", to: "2026-12-18" },
			events: [],
			truncated: false,
		});
		expect(urls[0].searchParams.get("timeMin")).toBe(
			"2026-12-13T15:00:00.000Z",
		);
		expect(urls[0].searchParams.get("timeMax")).toBe(
			"2026-12-18T15:00:00.000Z",
		);
	});

	it("開始日だけならその日、終了日だけなら今日からその日まで", async () => {
		const { tool } = setup(() => ({ items: [] }));
		await expect(
			tool.run({ date_from: "2026-12-01" }, context()),
		).resolves.toMatchObject({
			period: { from: "2026-12-01", to: "2026-12-01" },
		});
		await expect(
			tool.run({ date_to: "2026-12-12" }, context()),
		).resolves.toMatchObject({
			period: { from: "2026-12-10", to: "2026-12-12" },
		});
	});

	it(`予定が ${MAX_EVENTS} 件を超えれば切って truncated にする`, async () => {
		const many = Array.from({ length: MAX_EVENTS + 1 }, (_, index) => ({
			...DAY.items[3],
			id: `event${index}`,
		}));
		const { tool } = setup((url) => ({
			items: many.slice(0, Number(url.searchParams.get("maxResults"))),
		}));
		const output = await tool.run({}, context());
		expect(output.events).toHaveLength(MAX_EVENTS);
		expect(output.truncated).toBe(true);
	});

	it.each([
		[
			"日付でない開始日",
			{ date_from: "12/14" },
			'日付は YYYY-MM-DD で指定してください: "12/14"',
		],
		[
			"無い日",
			{ date_to: "2026-02-30" },
			'日付は YYYY-MM-DD で指定してください: "2026-02-30"',
		],
		[
			"終了日が開始日より前",
			{ date_from: "2026-12-14", date_to: "2026-12-13" },
			"期間の始まり 2026-12-14 が終わり 2026-12-13 より後です",
		],
		[
			"終了日だけで今日より前",
			{ date_to: "2026-12-09" },
			"期間の始まり 2026-12-10 が終わり 2026-12-09 より後です",
		],
		[
			"長すぎる期間",
			{ date_from: "2026-12-01", date_to: "2027-01-01" },
			`期間が長すぎます。${MAX_RANGE_DAYS} 日以内にしてください`,
		],
	])("%s は断り、Google を呼ばない", async (_, input, message) => {
		const { tool, urls } = setup();
		const error = await tool
			.run(input, context())
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ToolError);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message,
			expected: true,
			final: false,
		});
		expect(urls).toEqual([]);
	});

	it(`${MAX_RANGE_DAYS} 日ちょうどの期間は読める`, async () => {
		const { tool } = setup(() => ({ items: [] }));
		await expect(
			tool.run({ date_from: "2026-12-01", date_to: "2026-12-31" }, context()),
		).resolves.toMatchObject({
			period: { from: "2026-12-01", to: "2026-12-31" },
		});
	});

	it("Google を連携していない人には、連携を頼む", async () => {
		const { tool, urls } = setup();
		await expect(posted(tool.run({}, context(bob)))).resolves.toBe(
			"Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してから、もう一度頼んでください",
		);
		expect(urls).toEqual([]);
	});

	it("カレンダーを読む scope の無い連携には、連携し直しを頼む", async () => {
		const { tool, urls } = setup(
			() => DAY,
			"openid email https://www.googleapis.com/auth/calendar.freebusy",
		);
		await expect(posted(tool.run({}, context(alice, "en")))).resolves.toBe(
			"Can't read your Google Calendar. Connect Google with permission to read your calendar's events, then ask again",
		);
		expect(urls).toEqual([]);
	});

	it("Google が scope 不足と答えても、連携し直しを頼む", async () => {
		const { tool } = setup(() =>
			Response.json(
				{
					error: {
						code: 403,
						details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
					},
				},
				{ status: 403 },
			),
		);
		await expect(posted(tool.run({}, context()))).resolves.toBe(
			"Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してから、もう一度頼んでください",
		);
	});

	it("Google が失敗すれば、待ってから頼み直すよう伝える", async () => {
		const { tool } = setup(() => new Response("oops", { status: 503 }));
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(posted(tool.run({}, context()))).resolves.toBe(
			"Google カレンダーの予定を読めませんでした。少し待ってからもう一度頼んでください",
		);
		expect(spy).toHaveBeenCalled();
		spy.mockRestore();
	});

	it("連携が切れたときは、その理由をそのまま伝える", async () => {
		const lost = new ReferenceReadError("Google の連携が切れました");
		const tool = listCalendarEventsTool({
			agenda: {
				listEvents: async () => {
					throw new GoogleCalendarAgendaError("cannot be used", {
						cause: lost,
					});
				},
			},
			now: () => NOW,
		});
		const error = await tool
			.run({}, context())
			.catch((caught: unknown) => caught);
		expect(error).toBe(lost);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message: "Google の連携が切れました",
			expected: true,
			final: true,
		});
	});
});
