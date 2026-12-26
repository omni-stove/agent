import { describe, expect, it, vi } from "vitest";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
	googleCalendarAgendaFor,
	MAX_CALENDARS,
} from "./calendar-agenda";
import {
	CALENDAR_EVENTS_SCOPE,
	GOOGLE_PRIMARY_EVENTS_URL,
} from "./calendar-events";
import {
	CALENDAR_LIST_SCOPE,
	GOOGLE_CALENDAR_LIST_URL,
	GoogleCalendarListError,
} from "./calendar-list";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const FREEBUSY = "https://www.googleapis.com/auth/calendar.freebusy";
const jst = (iso: string) => Date.parse(`${iso}+09:00`);
const RANGE = { from: jst("2026-12-10T00:00"), to: jst("2026-12-11T00:00") };

/** An `events.list` answer for 2026-12-10 (JST), as Google gives it. */
const DAY = {
	kind: "calendar#events",
	summary: "alice@example.com",
	accessRole: "owner",
	timeZone: "Asia/Tokyo",
	items: [
		{
			kind: "calendar#event",
			id: "holiday1",
			status: "confirmed",
			summary: "社内イベント週間",
			htmlLink: "https://www.google.com/calendar/event?eid=aG9saWRheTE",
			start: { date: "2026-12-09" },
			end: { date: "2026-12-12" },
		},
		{
			kind: "calendar#event",
			id: "standup_20261210T010000Z",
			status: "confirmed",
			summary: "朝会",
			htmlLink: "https://www.google.com/calendar/event?eid=c3RhbmR1cA",
			hangoutLink: "https://meet.google.com/abc-defg-hij",
			recurringEventId: "standup",
			organizer: { email: "lead@example.com" },
			attendees: [
				{
					email: "lead@example.com",
					organizer: true,
					responseStatus: "accepted",
				},
				{
					email: "alice@example.com",
					self: true,
					responseStatus: "tentative",
				},
				{ email: "bob@example.com", responseStatus: "needsAction" },
			],
			start: { dateTime: "2026-12-10T10:00:00+09:00", timeZone: "Asia/Tokyo" },
			end: { dateTime: "2026-12-10T10:15:00+09:00", timeZone: "Asia/Tokyo" },
		},
		{
			kind: "calendar#event",
			id: "lunch",
			status: "cancelled",
			summary: "ランチ",
			start: { dateTime: "2026-12-10T12:00:00+09:00" },
			end: { dateTime: "2026-12-10T13:00:00+09:00" },
		},
		{
			kind: "calendar#event",
			id: "client",
			status: "confirmed",
			summary: "A 社と打ち合わせ",
			location: "東京都千代田区丸の内1-1-1",
			organizer: { email: "alice@example.com", self: true },
			attendees: [
				{
					email: "alice@example.com",
					self: true,
					organizer: true,
					responseStatus: "accepted",
				},
				{ email: "client@example.com", responseStatus: "accepted" },
			],
			conferenceData: {
				entryPoints: [
					{ entryPointType: "phone", uri: "tel:+81-3-0000-0000" },
					{
						entryPointType: "video",
						uri: "https://meet.google.com/xyz-uvwx-rst",
					},
				],
			},
			start: { dateTime: "2026-12-10T06:00:00Z" },
			end: { dateTime: "2026-12-10T07:00:00Z" },
		},
		{
			kind: "calendar#event",
			id: "private",
			status: "confirmed",
			organizer: { email: "alice@example.com", self: true },
			start: { dateTime: "2026-12-10T18:00:00+09:00" },
			end: { dateTime: "2026-12-10T19:00:00+09:00" },
		},
	],
};

const scopeInsufficient = () =>
	Response.json(
		{
			error: {
				code: 403,
				status: "PERMISSION_DENIED",
				details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
			},
		},
		{ status: 403 },
	);

interface Call {
	url: URL;
	method: string;
	authorization: string | null;
}

/**
 * A Calendar API whose `events.list` answers with `answer`, recording the requests. Alice has linked a Google
 * account with `scopes` and the token `ya29.alice`; Bob has not.
 */
function fakeCalendar(
	answer: (call: Call) => Response | object,
	scopes = `openid email ${FREEBUSY} ${CALENDAR_EVENTS_SCOPE}`,
) {
	const calls: Call[] = [];
	const fetcher = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const call: Call = {
				url: new URL(String(input)),
				method: init?.method ?? "GET",
				authorization: new Headers(init?.headers).get("Authorization"),
			};
			calls.push(call);
			const body = answer(call);
			return body instanceof Response ? body : Response.json(body);
		},
	) as unknown as typeof fetch;
	const links = {
		find: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? { scopes } : null,
		),
		accessToken: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
		),
	};
	return {
		calls,
		links,
		agenda: new GoogleCalendarAgenda({ links, fetch: fetcher }),
	};
}

describe("GoogleCalendarAgenda.listEvents", () => {
	it("primary カレンダーの期間の予定を、繰り返しを展開して開始順に読む", async () => {
		const { agenda, calls } = fakeCalendar(() => DAY);

		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toEqual({
			events: [
				{
					id: "holiday1",
					calendarId: "primary",
					calendarName: "alice@example.com",
					calendarAccessRole: "owner",
					title: "社内イベント週間",
					organizerSelf: false,
					attendeeCount: 0,
					htmlLink: "https://www.google.com/calendar/event?eid=aG9saWRheTE",
					allDay: true,
					startDate: "2026-12-09",
					endDate: "2026-12-12",
				},
				{
					id: "standup_20261210T010000Z",
					recurringEventId: "standup",
					calendarId: "primary",
					calendarName: "alice@example.com",
					calendarAccessRole: "owner",
					title: "朝会",
					organizerSelf: false,
					myResponse: "tentative",
					attendeeCount: 3,
					htmlLink: "https://www.google.com/calendar/event?eid=c3RhbmR1cA",
					meetLink: "https://meet.google.com/abc-defg-hij",
					allDay: false,
					start: jst("2026-12-10T10:00"),
					end: jst("2026-12-10T10:15"),
				},
				{
					id: "client",
					calendarId: "primary",
					calendarName: "alice@example.com",
					calendarAccessRole: "owner",
					title: "A 社と打ち合わせ",
					organizerSelf: true,
					attendeeCount: 2,
					location: "東京都千代田区丸の内1-1-1",
					meetLink: "https://meet.google.com/xyz-uvwx-rst",
					allDay: false,
					start: jst("2026-12-10T15:00"),
					end: jst("2026-12-10T16:00"),
				},
				{
					id: "private",
					calendarId: "primary",
					calendarName: "alice@example.com",
					calendarAccessRole: "owner",
					title: "",
					organizerSelf: true,
					attendeeCount: 0,
					allDay: false,
					start: jst("2026-12-10T18:00"),
					end: jst("2026-12-10T19:00"),
				},
			],
			truncated: false,
			calendars: [
				{ id: "primary", name: "alice@example.com", accessRole: "owner" },
			],
			primaryOnly: true,
		});
		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call.method).toBe("GET");
		expect(call.authorization).toBe("Bearer ya29.alice");
		expect(`${call.url.origin}${call.url.pathname}`).toBe(
			GOOGLE_PRIMARY_EVENTS_URL,
		);
		expect(Object.fromEntries(call.url.searchParams)).toEqual({
			timeMin: "2026-12-09T15:00:00.000Z",
			timeMax: "2026-12-10T15:00:00.000Z",
			singleEvents: "true",
			orderBy: "startTime",
			maxResults: "101",
		});
	});

	it("知らない出欠の答えは、招待でない予定と同じく出欠なしにする", async () => {
		const { agenda } = fakeCalendar(() => ({
			items: [
				{
					...DAY.items[1],
					attendees: [{ self: true, responseStatus: "maybe" }],
				},
			],
		}));
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.events[0]).not.toHaveProperty("myResponse");
		expect(read?.events[0]?.attendeeCount).toBe(1);
	});

	it("予定の添付をタイトルとリンクで読み、fileUrl が無ければ fileId から Docs か Drive のページを作る", async () => {
		const { agenda } = fakeCalendar(() => ({
			items: [
				{
					...DAY.items[1],
					attachments: [
						{
							fileUrl:
								"https://docs.google.com/document/d/1notes/edit?usp=meet_tnfm_calendar",
							fileId: "1notes",
							title: "朝会 - Gemini によるメモ",
							mimeType: "application/vnd.google-apps.document",
						},
						{
							fileId: "1transcript",
							title: "朝会 - 文字起こし",
							mimeType: "application/vnd.google-apps.document",
						},
						{
							fileId: "1recording",
							title: "朝会 - 録画",
							mimeType: "video/mp4",
						},
						{ fileId: "1untitled" },
						{ title: "リンクの無い添付" },
						{ fileUrl: "javascript:alert(1)", title: "https でない添付" },
						null,
					],
				},
				DAY.items[3],
			],
		}));
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.events[0]?.attachments).toEqual([
			{
				title: "朝会 - Gemini によるメモ",
				url: "https://docs.google.com/document/d/1notes/edit?usp=meet_tnfm_calendar",
			},
			{
				title: "朝会 - 文字起こし",
				url: "https://docs.google.com/document/d/1transcript/edit",
			},
			{
				title: "朝会 - 録画",
				url: "https://drive.google.com/file/d/1recording/view",
			},
			{
				title: "https://drive.google.com/file/d/1untitled/view",
				url: "https://drive.google.com/file/d/1untitled/view",
			},
		]);
		expect(read?.events[1]).not.toHaveProperty("attachments");
	});

	it("読める添付が1つも無い予定には attachments を付けない", async () => {
		const { agenda } = fakeCalendar(() => ({
			items: [{ ...DAY.items[1], attachments: [{ title: "リンクなし" }] }],
		}));
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.events[0]).not.toHaveProperty("attachments");
	});

	it("次のページがあれば pageToken で続けて読む", async () => {
		const { agenda, calls } = fakeCalendar((call) =>
			call.url.searchParams.get("pageToken") === "p2"
				? { items: DAY.items.slice(3) }
				: { items: DAY.items.slice(0, 3), nextPageToken: "p2" },
		);
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.events.map((event) => event.id)).toEqual([
			"holiday1",
			"standup_20261210T010000Z",
			"client",
			"private",
		]);
		expect(read?.truncated).toBe(false);
		const pageTokens = calls.map((call) =>
			call.url.searchParams.get("pageToken"),
		);
		expect(pageTokens).toEqual([null, "p2"]);
	});

	it("limit を超える予定は切り、truncated にする", async () => {
		const { agenda, calls } = fakeCalendar(() => DAY);
		const read = await agenda.listEvents(alice, RANGE, 2);
		expect(read?.events.map((event) => event.id)).toEqual([
			"holiday1",
			"standup_20261210T010000Z",
		]);
		expect(read?.truncated).toBe(true);
		expect(calls).toHaveLength(1);
		expect(calls[0].url.searchParams.get("maxResults")).toBe("3");
	});

	it("limit ちょうどでも次のページがあれば truncated", async () => {
		const { agenda } = fakeCalendar((call) =>
			call.url.searchParams.get("pageToken") === null
				? { items: DAY.items.slice(0, 2), nextPageToken: "p2" }
				: { items: [], nextPageToken: "p3" },
		);
		const read = await agenda.listEvents(alice, RANGE, 2);
		expect(read?.events).toHaveLength(2);
		expect(read?.truncated).toBe(true);
	});

	it("予定が無ければ空", async () => {
		const { agenda } = fakeCalendar(() => ({ kind: "calendar#events" }));
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toEqual({
			events: [],
			truncated: false,
			calendars: [{ id: "primary", name: "primary", accessRole: "owner" }],
			primaryOnly: true,
		});
	});

	it("id や読める時刻の無い項目は飛ばす", async () => {
		const { agenda } = fakeCalendar(() => ({
			items: [
				{ summary: "no id", start: DAY.items[1].start, end: DAY.items[1].end },
				{ id: "a", start: { dateTime: "not a time" }, end: {} },
				{
					id: "b",
					start: { date: "2026-12-10" },
					end: { date: "2026-12-10" },
				},
				DAY.items[1],
			],
		}));
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.events.map((event) => event.id)).toEqual([
			"standup_20261210T010000Z",
		]);
	});

	it("紐付けていない人は null で、Google を呼ばない", async () => {
		const { agenda, calls, links } = fakeCalendar(() => DAY);
		await expect(agenda.listEvents(bob, RANGE, 100)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("予定を読める scope が無い人は null で、token も取らず Google を呼ばない", async () => {
		const { agenda, calls, links } = fakeCalendar(
			() => DAY,
			`openid email ${FREEBUSY}`,
		);
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it.each([
		"https://www.googleapis.com/auth/calendar.readonly",
		"https://www.googleapis.com/auth/calendar.events.readonly",
		"https://www.googleapis.com/auth/calendar",
	])("%s でも読める", async (scope) => {
		const { agenda } = fakeCalendar(() => DAY, `openid ${scope}`);
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.not.toBeNull();
	});

	it("保存した scope にあっても、Google が scope 不足と答えれば null", async () => {
		const { agenda } = fakeCalendar(scopeInsufficient);
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toBeNull();
	});

	it("token を取る間に紐付けが消えていれば null", async () => {
		const { agenda, calls, links } = fakeCalendar(() => DAY);
		links.accessToken.mockResolvedValueOnce(null);
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("token を更新できなければ、元の例外を cause にした GoogleCalendarAgendaError", async () => {
		const { agenda, links } = fakeCalendar(() => DAY);
		const lost = new ReferenceReadError("Google の連携が切れました");
		links.accessToken.mockRejectedValueOnce(lost);
		const error = await agenda
			.listEvents(alice, RANGE, 100)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleCalendarAgendaError);
		expect((error as GoogleCalendarAgendaError).cause).toBe(lost);
	});

	it.each([
		["始まりが終わりより後", { from: RANGE.to, to: RANGE.from }, 100],
		["時刻でない始まり", { from: Number.NaN, to: RANGE.to }, 100],
		["0 件", RANGE, 0],
	])("%s は RangeError で、Google を呼ばない", async (_, range, limit) => {
		const { agenda, calls } = fakeCalendar(() => DAY);
		await expect(agenda.listEvents(alice, range, limit)).rejects.toBeInstanceOf(
			RangeError,
		);
		expect(calls).toEqual([]);
	});

	it.each<[string, () => Response | object]>([
		["5xx", () => new Response("oops", { status: 503 })],
		[
			"401",
			() =>
				Response.json(
					{ error: { code: 401, status: "UNAUTHENTICATED" } },
					{ status: 401 },
				),
		],
		[
			"API が無効",
			() =>
				Response.json(
					{ error: { code: 403, errors: [{ reason: "accessNotConfigured" }] } },
					{ status: 403 },
				),
		],
		["JSON でない応答", () => new Response("<html></html>", { status: 200 })],
		["items が配列でない応答", () => ({ items: "none" })],
	])("%s は GoogleCalendarAgendaError", async (_, answer) => {
		const { agenda } = fakeCalendar(answer);
		await expect(agenda.listEvents(alice, RANGE, 100)).rejects.toBeInstanceOf(
			GoogleCalendarAgendaError,
		);
	});

	it("Google に接続できなければ GoogleCalendarAgendaError", async () => {
		const agenda = new GoogleCalendarAgenda({
			links: {
				find: async () => ({ scopes: CALENDAR_EVENTS_SCOPE }),
				accessToken: async () => "ya29.alice",
			},
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await expect(agenda.listEvents(alice, RANGE, 100)).rejects.toBeInstanceOf(
			GoogleCalendarAgendaError,
		);
	});
});

const TEAM_ID = "team0123@group.calendar.google.com";
const HOLIDAY_ID = "ja.japanese#holiday@group.v.calendar.google.com";
const WITH_LIST = `openid email ${CALENDAR_EVENTS_SCOPE} ${CALENDAR_LIST_SCOPE}`;

/** A `calendarList.list` answer, as Google gives it: Google lists the calendars in no particular order. */
const CALENDAR_LIST = {
	kind: "calendar#calendarList",
	items: [
		{
			id: TEAM_ID,
			summary: "チーム",
			accessRole: "writer",
			selected: true,
		},
		{
			id: "alice@example.com",
			summary: "alice@example.com",
			accessRole: "owner",
			primary: true,
			selected: true,
		},
		{
			id: HOLIDAY_ID,
			summary: "日本の祝日",
			summaryOverride: "祝日",
			accessRole: "reader",
			selected: true,
		},
		{
			id: "boss@example.com",
			summary: "boss@example.com",
			accessRole: "freeBusyReader",
			selected: true,
		},
		{
			id: "old0123@group.calendar.google.com",
			summary: "旧プロジェクト",
			accessRole: "owner",
		},
	],
};

const TEAM_DAY = {
	kind: "calendar#events",
	summary: "チーム",
	accessRole: "writer",
	timeZone: "Asia/Tokyo",
	items: [
		{
			id: "early",
			status: "confirmed",
			summary: "早朝リリース",
			start: { dateTime: "2026-12-10T08:00:00+09:00" },
			end: { dateTime: "2026-12-10T08:30:00+09:00" },
		},
		{
			id: "review",
			status: "confirmed",
			summary: "週次レビュー",
			start: { dateTime: "2026-12-10T12:00:00+09:00" },
			end: { dateTime: "2026-12-10T13:00:00+09:00" },
		},
	],
};

const HOLIDAY_DAY = {
	kind: "calendar#events",
	summary: "日本の祝日",
	accessRole: "reader",
	timeZone: "Asia/Tokyo",
	items: [
		{
			id: "20261210_holiday",
			status: "confirmed",
			summary: "記念日",
			start: { date: "2026-12-10" },
			end: { date: "2026-12-11" },
		},
	],
};

const PRIMARY_DAY = { ...DAY, items: [DAY.items[1], DAY.items[3]] };

const notFound = () =>
	Response.json(
		{ error: { code: 404, errors: [{ reason: "notFound" }] } },
		{ status: 404 },
	);

/** The id of the calendar whose `events.list` `call` is, or `"calendarList"` for `calendarList.list`. */
function target(call: Call): string {
	if (call.url.pathname === new URL(GOOGLE_CALENDAR_LIST_URL).pathname) {
		return "calendarList";
	}
	return decodeURIComponent(call.url.pathname.split("/")[4] ?? "");
}

/** Answers each call with `answers[target(call)]`, or 404 for a calendar without one. */
function route(answers: Record<string, (call: Call) => Response | object>) {
	return (call: Call) => answers[target(call)]?.(call) ?? notFound();
}

const EVERY_CALENDAR = {
	calendarList: () => CALENDAR_LIST,
	primary: () => PRIMARY_DAY,
	[TEAM_ID]: () => TEAM_DAY,
	[HOLIDAY_ID]: () => HOLIDAY_DAY,
};

describe("GoogleCalendarAgenda.listEvents（表示中のカレンダーすべて）", () => {
	it("表示中のカレンダーの予定を、開始順に混ぜてカレンダーの名前と権限付きで返す", async () => {
		const { agenda, calls } = fakeCalendar(route(EVERY_CALENDAR), WITH_LIST);

		const read = await agenda.listEvents(alice, RANGE, 100);

		expect(
			read?.events.map((event) => [
				event.id,
				event.calendarId,
				event.calendarName,
				event.calendarAccessRole,
			]),
		).toEqual([
			["20261210_holiday", HOLIDAY_ID, "祝日", "reader"],
			["early", TEAM_ID, "チーム", "writer"],
			["standup_20261210T010000Z", "primary", "alice@example.com", "owner"],
			["review", TEAM_ID, "チーム", "writer"],
			["client", "primary", "alice@example.com", "owner"],
		]);
		expect(read?.truncated).toBe(false);
		expect(read?.primaryOnly).toBe(false);
		expect(read?.calendars).toEqual([
			{ id: "primary", name: "alice@example.com", accessRole: "owner" },
			{ id: TEAM_ID, name: "チーム", accessRole: "writer" },
			{ id: HOLIDAY_ID, name: "祝日", accessRole: "reader" },
		]);
		expect(calls.map(target).sort()).toEqual(
			["calendarList", "primary", TEAM_ID, HOLIDAY_ID].sort(),
		);
		for (const call of calls) {
			expect(call.authorization).toBe("Bearer ya29.alice");
		}
		const teamCall = calls.find((call) => target(call) === TEAM_ID);
		expect(teamCall?.url.searchParams.get("timeMin")).toBe(
			"2026-12-09T15:00:00.000Z",
		);
		expect(teamCall?.url.searchParams.get("maxResults")).toBe("101");
	});

	it("混ぜた予定が limit を超えれば、開始の早いものから残して truncated にする", async () => {
		const { agenda } = fakeCalendar(route(EVERY_CALENDAR), WITH_LIST);
		const read = await agenda.listEvents(alice, RANGE, 3);
		expect(read?.events.map((event) => event.id)).toEqual([
			"20261210_holiday",
			"early",
			"standup_20261210T010000Z",
		]);
		expect(read?.truncated).toBe(true);
	});

	it("calendar を渡せば、名前にそれを含むカレンダーだけを読む", async () => {
		const { agenda, calls } = fakeCalendar(route(EVERY_CALENDAR), WITH_LIST);
		const read = await agenda.listEvents(alice, RANGE, 100, {
			calendar: "ﾁｰﾑ",
		});
		expect(read?.events.map((event) => event.id)).toEqual(["early", "review"]);
		expect(read?.calendars).toHaveLength(3);
		expect(calls.map(target)).toEqual(["calendarList", TEAM_ID]);
	});

	it("どのカレンダーの名前にも合わなければ、予定は読まずに空", async () => {
		const { agenda, calls } = fakeCalendar(route(EVERY_CALENDAR), WITH_LIST);
		const read = await agenda.listEvents(alice, RANGE, 100, {
			calendar: "存在しない",
		});
		expect(read?.events).toEqual([]);
		expect(read?.truncated).toBe(false);
		expect(calls.map(target)).toEqual(["calendarList"]);
	});

	it("消えたか共有が外れたカレンダーは飛ばしてほかを読む", async () => {
		const { agenda } = fakeCalendar(
			route({ ...EVERY_CALENDAR, [TEAM_ID]: notFound }),
			WITH_LIST,
		);
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.events.map((event) => event.id)).toEqual([
			"20261210_holiday",
			"standup_20261210T010000Z",
			"client",
		]);
	});

	it("primary を読めなければ GoogleCalendarAgendaError", async () => {
		const { agenda } = fakeCalendar(
			route({ ...EVERY_CALENDAR, primary: notFound }),
			WITH_LIST,
		);
		await expect(agenda.listEvents(alice, RANGE, 100)).rejects.toBeInstanceOf(
			GoogleCalendarAgendaError,
		);
	});

	it("どれかのカレンダーで予定を読む scope が無いと答えられれば null", async () => {
		const { agenda } = fakeCalendar(
			route({ ...EVERY_CALENDAR, [HOLIDAY_ID]: scopeInsufficient }),
			WITH_LIST,
		);
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toBeNull();
	});

	it("カレンダーの一覧を読む scope が無い連携は、一覧を呼ばず primary だけを読んで primaryOnly にする", async () => {
		const { agenda, calls } = fakeCalendar(route(EVERY_CALENDAR));
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.primaryOnly).toBe(true);
		expect(read?.events.map((event) => event.calendarId)).toEqual([
			"primary",
			"primary",
		]);
		expect(calls.map(target)).toEqual(["primary"]);
	});

	it("一覧の scope を保存していても、Google が scope 不足と答えれば primary だけを読む", async () => {
		const { agenda, calls } = fakeCalendar(
			route({ ...EVERY_CALENDAR, calendarList: scopeInsufficient }),
			WITH_LIST,
		);
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.primaryOnly).toBe(true);
		expect(read?.calendars).toEqual([
			{ id: "primary", name: "alice@example.com", accessRole: "owner" },
		]);
		expect(calls.map(target)).toEqual(["calendarList", "primary"]);
	});

	it("primary だけを読むときも、calendar に合わなければ予定は空", async () => {
		const { agenda } = fakeCalendar(route(EVERY_CALENDAR));
		const read = await agenda.listEvents(alice, RANGE, 100, {
			calendar: "チーム",
		});
		expect(read?.events).toEqual([]);
		expect(read?.primaryOnly).toBe(true);
	});

	it("カレンダーの一覧を読めなければ、それを cause にした GoogleCalendarAgendaError", async () => {
		const { agenda } = fakeCalendar(
			route({
				...EVERY_CALENDAR,
				calendarList: () => new Response("oops", { status: 503 }),
			}),
			WITH_LIST,
		);
		const error = await agenda
			.listEvents(alice, RANGE, 100)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleCalendarAgendaError);
		expect((error as GoogleCalendarAgendaError).cause).toBeInstanceOf(
			GoogleCalendarListError,
		);
	});

	it(`表示中のカレンダーが ${MAX_CALENDARS} を超えれば、primary から ${MAX_CALENDARS} 個だけ読んで truncated にする`, async () => {
		const shared = Array.from({ length: MAX_CALENDARS }, (_, index) => ({
			id: `shared${index}@group.calendar.google.com`,
			summary: `共有 ${index}`,
			accessRole: "reader",
			selected: true,
		}));
		const { agenda, calls } = fakeCalendar((call) => {
			const id = target(call);
			if (id === "calendarList") {
				return { items: [...shared, CALENDAR_LIST.items[1]] };
			}
			return { items: [] };
		}, WITH_LIST);
		const read = await agenda.listEvents(alice, RANGE, 100);
		expect(read?.truncated).toBe(true);
		const readIds = calls.map(target).filter((id) => id !== "calendarList");
		expect(readIds).toHaveLength(MAX_CALENDARS);
		expect(readIds).toContain("primary");
		expect(readIds).not.toContain(
			`shared${MAX_CALENDARS - 1}@group.calendar.google.com`,
		);
	});
});

describe("GoogleCalendarAgenda.listOccurrences", () => {
	const SERIES = {
		calendarId: "primary",
		calendarName: "alice@example.com",
		calendarAccessRole: "owner" as const,
		recurringEventId: "weekly",
	};
	const PAST = { from: jst("2026-10-11T00:00"), to: jst("2026-12-10T10:00") };
	const occurrence = (id: string, day: string, extra: object = {}) => ({
		id,
		recurringEventId: "weekly",
		status: "confirmed",
		summary: "定例",
		start: { dateTime: `${day}T10:00:00+09:00` },
		end: { dateTime: `${day}T11:00:00+09:00` },
		...extra,
	});

	it("その繰り返し予定の回だけを events.instances で読み、開始順に添付つきで返す", async () => {
		const { agenda, calls } = fakeCalendar(() => ({
			timeZone: "Asia/Tokyo",
			items: [
				occurrence("weekly_20261203", "2026-12-03", {
					attachments: [
						{
							fileId: "notes1",
							title: "Gemini によるメモ",
							mimeType: "application/vnd.google-apps.document",
						},
					],
				}),
				occurrence("weekly_20261126", "2026-11-26"),
				occurrence("weekly_20261119", "2026-11-19", { status: "cancelled" }),
			],
		}));

		const read = await agenda.listOccurrences(alice, SERIES, PAST, 50);
		expect(read).not.toBe("missing");
		expect(read).not.toBeNull();
		if (read === null || read === "missing") {
			return;
		}
		expect(read.truncated).toBe(false);
		expect(read.events.map((event) => event.id)).toEqual([
			"weekly_20261126",
			"weekly_20261203",
		]);
		expect(read.events[1]).toMatchObject({
			recurringEventId: "weekly",
			calendarName: "alice@example.com",
			attachments: [
				{
					title: "Gemini によるメモ",
					url: "https://docs.google.com/document/d/notes1/edit",
				},
			],
		});
		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(`${call.url.origin}${call.url.pathname}`).toBe(
			`${GOOGLE_PRIMARY_EVENTS_URL}/weekly/instances`,
		);
		expect(call.url.searchParams.get("timeMin")).toBe(
			new Date(PAST.from).toISOString(),
		);
		expect(call.url.searchParams.get("timeMax")).toBe(
			new Date(PAST.to).toISOString(),
		);
	});

	it("limit を超えれば最新の回を残して truncated にする", async () => {
		const { agenda } = fakeCalendar(() => ({
			items: [
				occurrence("a", "2026-11-19"),
				occurrence("b", "2026-11-26"),
				occurrence("c", "2026-12-03"),
			],
		}));
		const read = await agenda.listOccurrences(alice, SERIES, PAST, 2);
		expect(read).toMatchObject({ truncated: true });
		expect(
			read !== null && read !== "missing" && read.events.map((e) => e.id),
		).toEqual(["b", "c"]);
	});

	it("繰り返し予定が見つからなければ missing、scope が無ければ null、未連携も null", async () => {
		const missing = fakeCalendar(
			() => Response.json({ error: { code: 404 } }, { status: 404 }),
		);
		await expect(
			missing.agenda.listOccurrences(alice, SERIES, PAST, 10),
		).resolves.toBe("missing");
		const scopeless = fakeCalendar(scopeInsufficient);
		await expect(
			scopeless.agenda.listOccurrences(alice, SERIES, PAST, 10),
		).resolves.toBeNull();
		await expect(
			scopeless.agenda.listOccurrences(bob, SERIES, PAST, 10),
		).resolves.toBeNull();
	});

	it("Google が失敗すれば GoogleCalendarAgendaError", async () => {
		const { agenda } = fakeCalendar(
			() => new Response("oops", { status: 503 }),
		);
		await expect(
			agenda.listOccurrences(alice, SERIES, PAST, 10),
		).rejects.toBeInstanceOf(GoogleCalendarAgendaError);
	});
});

describe("googleCalendarAgendaFor", () => {
	it("Google の secret が無ければ誰も紐付けていないので null", async () => {
		const agenda = googleCalendarAgendaFor({} as Env, {
			fetch: (async () => {
				throw new Error("Google must not be called");
			}) as typeof fetch,
			locale: () => "ja",
		});
		await expect(agenda.listEvents(alice, RANGE, 100)).resolves.toBeNull();
	});
});
