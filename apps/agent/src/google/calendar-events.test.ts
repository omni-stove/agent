import { describe, expect, it, vi } from "vitest";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	CALENDAR_EVENTS_SCOPE,
	type CalendarEventPatch,
	type EventResponse,
	calendarEventIdFor,
	GOOGLE_PRIMARY_EVENTS_URL,
	GoogleCalendarEventChangedError,
	GoogleCalendarEventNotFoundError,
	GoogleCalendarEvents,
	GoogleCalendarEventsError,
	GoogleCalendarNotAttendeeError,
	googleCalendarEventsFor,
	type NewCalendarEvent,
} from "./calendar-events";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const FREEBUSY = "https://www.googleapis.com/auth/calendar.freebusy";
const jst = (iso: string) => Date.parse(`${iso}+09:00`);
const EVENT = {
	title: "鮨 さとう（2名）",
	start: jst("2026-12-05T19:00"),
	end: jst("2026-12-05T21:00"),
	location: "東京都中央区銀座1-2-3",
	description: "予約番号 R-123456",
};

interface Call {
	url: URL;
	method: string;
	authorization: string | null;
	ifMatch: string | null;
	body: unknown;
}

/**
 * A Calendar API that answers with `answer`, recording the requests. Alice has linked a Google account with
 * `scopes` and the token `ya29.alice`; Bob has not.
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
				ifMatch: new Headers(init?.headers).get("If-Match"),
				body: JSON.parse(String(init?.body ?? "null")),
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
		events: new GoogleCalendarEvents({ links, fetch: fetcher }),
	};
}

const inserted = {
	kind: "calendar#event",
	id: "evt0123",
	htmlLink: "https://www.google.com/calendar/event?eid=ZXZ0MDEyMw",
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

const failures: [string, () => Response][] = [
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
	[
		"レート制限",
		() =>
			Response.json(
				{ error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } },
				{ status: 403 },
			),
	],
];

describe("GoogleCalendarEvents.addEvent", () => {
	it("primary カレンダーに予定を入れ、id とリンクを返す", async () => {
		const { events, calls } = fakeCalendar(() => inserted);

		await expect(events.addEvent(alice, EVENT)).resolves.toEqual({
			id: "evt0123",
			htmlLink: inserted.htmlLink,
		});
		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call.method).toBe("POST");
		expect(call.authorization).toBe("Bearer ya29.alice");
		expect(`${call.url.origin}${call.url.pathname}`).toBe(
			GOOGLE_PRIMARY_EVENTS_URL,
		);
		expect(call.url.searchParams.get("sendUpdates")).toBe("none");
		expect(call.body).toEqual({
			summary: "鮨 さとう（2名）",
			start: { dateTime: "2026-12-05T10:00:00.000Z" },
			end: { dateTime: "2026-12-05T12:00:00.000Z" },
			location: "東京都中央区銀座1-2-3",
			description: "予約番号 R-123456",
		});
	});

	it("カレンダーを指せば、そのカレンダーに入れる", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await events.addEvent(alice, EVENT, "team@group.calendar.google.com");
		expect(`${calls[0]?.url.origin}${calls[0]?.url.pathname}`).toBe(
			"https://www.googleapis.com/calendar/v3/calendars/team%40group.calendar.google.com/events",
		);
	});

	it("id を渡せば、その id で予定を作る", async () => {
		const id = await calendarEventIdFor("calendar-change:slack:U0ALICE:1:0");
		const { events, calls } = fakeCalendar(() => ({ ...inserted, id }));
		await expect(events.addEvent(alice, { ...EVENT, id })).resolves.toEqual({
			id,
			htmlLink: inserted.htmlLink,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.body).toMatchObject({ id });
	});

	it("その id の予定が既にあれば (409)、作り直さずにその予定を読んで返す", async () => {
		const { events, calls } = fakeCalendar((call) =>
			call.method === "POST"
				? Response.json({ error: { code: 409 } }, { status: 409 })
				: { ...alone, hangoutLink: "https://meet.google.com/abc-defg-hij" },
		);
		await expect(
			events.addEvent(alice, { ...EVENT, id: "evt0123", meet: true }),
		).resolves.toEqual({
			id: "evt0123",
			htmlLink: inserted.htmlLink,
			meetUrl: "https://meet.google.com/abc-defg-hij",
		});
		expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
		expect(calls[1]?.url.pathname).toBe(
			"/calendar/v3/calendars/primary/events/evt0123",
		);
	});

	it("409 の予定がもう取り消されていれば GoogleCalendarEventsError", async () => {
		const { events } = fakeCalendar((call) =>
			call.method === "POST"
				? Response.json({ error: { code: 409 } }, { status: 409 })
				: { ...alone, status: "cancelled" },
		);
		await expect(
			events.addEvent(alice, { ...EVENT, id: "evt0123" }),
		).rejects.toBeInstanceOf(GoogleCalendarEventsError);
	});

	it("id を渡さなければ 409 は GoogleCalendarEventsError で、読みにいかない", async () => {
		const { events, calls } = fakeCalendar(() =>
			Response.json({ error: { code: 409 } }, { status: 409 }),
		);
		await expect(events.addEvent(alice, EVENT)).rejects.toBeInstanceOf(
			GoogleCalendarEventsError,
		);
		expect(calls).toHaveLength(1);
	});

	it("calendarEventIdFor は同じ鍵に同じ、違う鍵に違う、Calendar の id に使える文字だけの id を返す", async () => {
		const first = await calendarEventIdFor("meeting:a:1");
		expect(first).toMatch(/^[0-9a-v]{5,1024}$/);
		await expect(calendarEventIdFor("meeting:a:1")).resolves.toBe(first);
		await expect(calendarEventIdFor("meeting:a:2")).resolves.not.toBe(first);
	});

	it("空のカレンダーは RangeError で、Google を呼ばない", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await expect(events.addEvent(alice, EVENT, "")).rejects.toBeInstanceOf(
			RangeError,
		);
		expect(calls).toEqual([]);
	});

	it("場所と説明が無ければ送らない", async () => {
		const { events, calls } = fakeCalendar(() => ({ id: "evt0123" }));
		await expect(
			events.addEvent(alice, {
				title: EVENT.title,
				start: EVENT.start,
				end: EVENT.end,
			}),
		).resolves.toEqual({ id: "evt0123" });
		expect(calls[0].body).toEqual({
			summary: "鮨 さとう（2名）",
			start: { dateTime: "2026-12-05T10:00:00.000Z" },
			end: { dateTime: "2026-12-05T12:00:00.000Z" },
		});
	});

	it("参加者があれば attendees に入れ、招待を送らせる", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await events.addEvent(alice, {
			title: "定例",
			start: EVENT.start,
			end: EVENT.end,
			attendees: ["bob@example.com", "carol@example.com"],
		});
		expect(calls[0].url.searchParams.get("sendUpdates")).toBe("all");
		expect(calls[0].body).toEqual({
			summary: "定例",
			start: { dateTime: "2026-12-05T10:00:00.000Z" },
			end: { dateTime: "2026-12-05T12:00:00.000Z" },
			attendees: [{ email: "bob@example.com" }, { email: "carol@example.com" }],
		});
	});

	it("参加者が空なら attendees を送らず、招待も送らせない", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await events.addEvent(alice, {
			title: "定例",
			start: EVENT.start,
			end: EVENT.end,
			attendees: [],
		});
		expect(calls[0].url.searchParams.get("sendUpdates")).toBe("none");
		expect(calls[0].body).not.toHaveProperty("attendees");
	});

	it("meet なら conferenceData の createRequest を送り、返った Meet のリンクを返す", async () => {
		const { events, calls } = fakeCalendar(() => ({
			...inserted,
			hangoutLink: "https://meet.google.com/abc-defg-hij",
		}));
		await expect(
			events.addEvent(alice, {
				title: "定例",
				start: EVENT.start,
				end: EVENT.end,
				meet: true,
			}),
		).resolves.toEqual({
			id: "evt0123",
			htmlLink: inserted.htmlLink,
			meetUrl: "https://meet.google.com/abc-defg-hij",
		});
		expect(calls[0].url.searchParams.get("conferenceDataVersion")).toBe("1");
		const body = calls[0].body as {
			conferenceData?: {
				createRequest?: {
					requestId?: unknown;
					conferenceSolutionKey?: unknown;
				};
			};
		};
		expect(body.conferenceData?.createRequest?.conferenceSolutionKey).toEqual({
			type: "hangoutsMeet",
		});
		expect(typeof body.conferenceData?.createRequest?.requestId).toBe("string");
	});

	it("hangoutLink が無ければ会議の video の入り口を Meet のリンクにする", async () => {
		const { events } = fakeCalendar(() => ({
			id: "evt0123",
			conferenceData: {
				entryPoints: [
					{ entryPointType: "phone", uri: "tel:+81-3-0000-0000" },
					{
						entryPointType: "video",
						uri: "https://meet.google.com/abc-defg-hij",
					},
				],
			},
		}));
		await expect(
			events.addEvent(alice, {
				title: "定例",
				start: EVENT.start,
				end: EVENT.end,
				meet: true,
			}),
		).resolves.toEqual({
			id: "evt0123",
			meetUrl: "https://meet.google.com/abc-defg-hij",
		});
	});

	it("meet でなければ conferenceData を送らない", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await events.addEvent(alice, EVENT);
		expect(calls[0].url.searchParams.has("conferenceDataVersion")).toBe(false);
		expect(calls[0].body).not.toHaveProperty("conferenceData");
	});

	it("紐付けていない人は null で、Google を呼ばない", async () => {
		const { events, calls, links } = fakeCalendar(() => inserted);
		await expect(events.addEvent(bob, EVENT)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("calendar.events の scope が無い人は null で、token も取らず Google を呼ばない", async () => {
		const { events, calls, links } = fakeCalendar(
			() => inserted,
			`openid email ${FREEBUSY} https://www.googleapis.com/auth/calendar.readonly`,
		);
		await expect(events.addEvent(alice, EVENT)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("calendar の広い scope でも書ける", async () => {
		const { events } = fakeCalendar(
			() => inserted,
			"openid https://www.googleapis.com/auth/calendar",
		);
		await expect(events.addEvent(alice, EVENT)).resolves.toMatchObject({
			id: "evt0123",
		});
	});

	it("保存した scope にあっても、Google が scope 不足と答えれば null", async () => {
		const { events } = fakeCalendar(scopeInsufficient);
		await expect(events.addEvent(alice, EVENT)).resolves.toBeNull();
	});

	it("token を取る間に紐付けが消えていれば null", async () => {
		const { events, calls, links } = fakeCalendar(() => inserted);
		links.accessToken.mockResolvedValueOnce(null);
		await expect(events.addEvent(alice, EVENT)).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("token を更新できなければ、元の例外を cause にした GoogleCalendarEventsError", async () => {
		const { events, calls, links } = fakeCalendar(() => inserted);
		const lost = new ReferenceReadError("Google の連携が切れました");
		links.accessToken.mockRejectedValueOnce(lost);
		const error = await events
			.addEvent(alice, EVENT)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleCalendarEventsError);
		expect((error as GoogleCalendarEventsError).cause).toBe(lost);
		expect(calls).toEqual([]);
	});

	it.each([
		["開始が終了より後", { ...EVENT, start: EVENT.end, end: EVENT.start }],
		["開始と終了が同じ", { ...EVENT, end: EVENT.start }],
		["時刻でない開始", { ...EVENT, start: Number.NaN }],
	])("%s は RangeError で、Google を呼ばない", async (_, event) => {
		const { events, calls } = fakeCalendar(() => inserted);
		await expect(events.addEvent(alice, event)).rejects.toBeInstanceOf(
			RangeError,
		);
		expect(calls).toEqual([]);
	});

	it.each<[string, () => Response | object]>([
		...failures,
		["JSON でない応答", () => new Response("<html></html>", { status: 200 })],
		["id の無い応答", () => ({ kind: "calendar#event" })],
	])("%s は GoogleCalendarEventsError", async (_, answer) => {
		const { events } = fakeCalendar(answer);
		await expect(events.addEvent(alice, EVENT)).rejects.toBeInstanceOf(
			GoogleCalendarEventsError,
		);
	});

	it("Google に接続できなければ GoogleCalendarEventsError", async () => {
		const events = new GoogleCalendarEvents({
			links: {
				find: async () => ({ scopes: CALENDAR_EVENTS_SCOPE }),
				accessToken: async () => "ya29.alice",
			},
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await expect(events.addEvent(alice, EVENT)).rejects.toBeInstanceOf(
			GoogleCalendarEventsError,
		);
	});
});

describe("GoogleCalendarEvents.addEvent（終日）", () => {
	it("startDate と endDate で date の予定を入れる", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await expect(
			events.addEvent(alice, {
				title: "出張",
				startDate: "2026-12-05",
				endDate: "2026-12-07",
			}),
		).resolves.toMatchObject({ id: "evt0123" });
		expect(calls[0].url.searchParams.get("sendUpdates")).toBe("none");
		expect(calls[0].body).toEqual({
			summary: "出張",
			start: { date: "2026-12-05" },
			end: { date: "2026-12-07" },
		});
	});

	it.each([
		["終了が開始と同じ日", "2026-12-05", "2026-12-05"],
		["終了が開始より前", "2026-12-06", "2026-12-05"],
		["ない日付", "2026-02-30", "2026-03-01"],
		["形の違う日付", "2026/12/05", "2026-12-06"],
	])(
		"%s は RangeError で、Google を呼ばない",
		async (_, startDate, endDate) => {
			const { events, calls } = fakeCalendar(() => inserted);
			await expect(
				events.addEvent(alice, { title: "出張", startDate, endDate }),
			).rejects.toBeInstanceOf(RangeError);
			expect(calls).toEqual([]);
		},
	);

	it("時刻と日付を両方与えれば RangeError", async () => {
		const { events, calls } = fakeCalendar(() => inserted);
		await expect(
			events.addEvent(alice, {
				title: "出張",
				startDate: "2026-12-05",
				endDate: "2026-12-06",
				start: EVENT.start,
				end: EVENT.end,
			} as unknown as NewCalendarEvent),
		).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});
});

/** Bob's address, an attendee of {@link withGuests}. */
const BOB = "bob@example.com";

/** An event Alice organizes alone. */
const alone = {
	kind: "calendar#event",
	id: "evt0123",
	etag: '"3181161784712000"',
	status: "confirmed",
	htmlLink: inserted.htmlLink,
	summary: "鮨 さとう（2名）",
	location: "東京都中央区銀座1-2-3",
	description: "予約番号 R-123456",
	start: { dateTime: "2026-12-05T19:00:00+09:00", timeZone: "Asia/Tokyo" },
	end: { dateTime: "2026-12-05T21:00:00+09:00", timeZone: "Asia/Tokyo" },
	organizer: { email: "alice@example.com", self: true },
};

/** An event Carol organizes, to which Alice and Bob are invited. */
const withGuests = {
	...alone,
	summary: "定例",
	organizer: { email: "carol@example.com", displayName: "Carol" },
	attendees: [
		{
			email: "carol@example.com",
			displayName: "Carol",
			organizer: true,
			responseStatus: "accepted",
		},
		{ email: "alice@example.com", self: true, responseStatus: "needsAction" },
		{
			email: BOB,
			responseStatus: "tentative",
			optional: true,
			comment: "遅れます",
		},
	],
};

/** A Calendar API whose events.get answers `event`, and whose other methods answer `write`. */
function fakeEvent(
	event: object,
	write: (call: Call) => Response | object = (call) =>
		call.method === "DELETE"
			? new Response(null, { status: 204 })
			: { ...event, ...(call.body as object) },
) {
	return fakeCalendar((call) => (call.method === "GET" ? event : write(call)));
}

describe("GoogleCalendarEvents.getEvent", () => {
	it("時間・場所・説明・主催者が自分かを返す", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(events.getEvent(alice, "evt/0123")).resolves.toEqual({
			id: "evt0123",
			allDay: false,
			start: EVENT.start,
			end: EVENT.end,
			title: "鮨 さとう（2名）",
			location: "東京都中央区銀座1-2-3",
			description: "予約番号 R-123456",
			htmlLink: inserted.htmlLink,
			organizerIsSelf: true,
			organizer: { email: "alice@example.com" },
			attendees: [],
			selfResponse: null,
			etag: alone.etag,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].method).toBe("GET");
		expect(calls[0].authorization).toBe("Bearer ya29.alice");
		expect(`${calls[0].url.origin}${calls[0].url.pathname}`).toBe(
			`${GOOGLE_PRIMARY_EVENTS_URL}/evt%2F0123`,
		);
	});

	it("参加者と自分の出欠を返す", async () => {
		const { events } = fakeEvent(withGuests);
		const event = await events.getEvent(alice, "evt0123");
		expect(event).toMatchObject({
			organizerIsSelf: false,
			organizer: { email: "carol@example.com", displayName: "Carol" },
			selfResponse: "needsAction",
		});
		expect(event?.attendees).toEqual([
			{
				email: "carol@example.com",
				displayName: "Carol",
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
			{
				email: BOB,
				responseStatus: "tentative",
				self: false,
				organizer: false,
				optional: true,
			},
		]);
	});

	it("終日の予定は日付で返す", async () => {
		const { events } = fakeEvent({
			...alone,
			start: { date: "2026-12-05" },
			end: { date: "2026-12-06" },
		});
		await expect(events.getEvent(alice, "evt0123")).resolves.toMatchObject({
			allDay: true,
			startDate: "2026-12-05",
			endDate: "2026-12-06",
		});
	});

	it("カレンダーを指せば、そのカレンダーから読む", async () => {
		const { events, calls } = fakeEvent(alone);
		await events.getEvent(alice, "evt0123", "team@group.calendar.google.com");
		expect(calls[0]?.url.pathname).toBe(
			"/calendar/v3/calendars/team%40group.calendar.google.com/events/evt0123",
		);
	});

	it("読むだけの scope でも読める", async () => {
		const { events } = fakeCalendar(
			() => alone,
			"openid https://www.googleapis.com/auth/calendar.readonly",
		);
		await expect(events.getEvent(alice, "evt0123")).resolves.toMatchObject({
			id: "evt0123",
		});
	});

	it("Calendar の scope が無い人は null で、Google を呼ばない", async () => {
		const { events, calls } = fakeCalendar(
			() => alone,
			`openid email ${FREEBUSY}`,
		);
		await expect(events.getEvent(alice, "evt0123")).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("紐付けていない人は null", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(events.getEvent(bob, "evt0123")).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("Google が scope 不足と答えれば null", async () => {
		const { events } = fakeCalendar(scopeInsufficient);
		await expect(events.getEvent(alice, "evt0123")).resolves.toBeNull();
	});

	it.each<[string, () => Response | object]>([
		["知らない予定（404）", () => Response.json({}, { status: 404 })],
		["消してある予定（410）", () => Response.json({}, { status: 410 })],
		["取り消された予定", () => ({ ...alone, status: "cancelled" })],
	])("%s は GoogleCalendarEventNotFoundError", async (_, answer) => {
		const { events } = fakeCalendar(answer);
		await expect(events.getEvent(alice, "evt0123")).rejects.toBeInstanceOf(
			GoogleCalendarEventNotFoundError,
		);
	});

	it.each<[string, () => Response | object]>([
		...failures,
		["時間の無い応答", () => ({ id: "evt0123", summary: "x" })],
	])("%s は GoogleCalendarEventsError", async (_, answer) => {
		const { events } = fakeCalendar(answer);
		await expect(events.getEvent(alice, "evt0123")).rejects.toBeInstanceOf(
			GoogleCalendarEventsError,
		);
	});

	it("空の id は RangeError", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(events.getEvent(alice, "")).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});
});

describe("GoogleCalendarEvents.updateEvent", () => {
	it("参加者のいない予定は sendUpdates=none で、変える項目だけ patch する", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.updateEvent(alice, "evt0123", {
				title: "鮨 さとう（3名）",
				location: "",
			}),
		).resolves.toMatchObject({ id: "evt0123", title: "鮨 さとう（3名）" });
		expect(calls.map((call) => call.method)).toEqual(["GET", "PATCH"]);
		const patch = calls[1];
		expect(patch.authorization).toBe("Bearer ya29.alice");
		expect(`${patch.url.origin}${patch.url.pathname}`).toBe(
			`${GOOGLE_PRIMARY_EVENTS_URL}/evt0123`,
		);
		expect(patch.url.searchParams.get("sendUpdates")).toBe("none");
		expect(patch.body).toEqual({ summary: "鮨 さとう（3名）", location: "" });
	});

	it("参加者のいる予定は sendUpdates=all にする", async () => {
		const { events, calls } = fakeEvent(withGuests);
		await events.updateEvent(alice, "evt0123", { description: "議題あり" });
		expect(calls[1].method).toBe("PATCH");
		expect(calls[1].url.searchParams.get("sendUpdates")).toBe("all");
		expect(calls[1].body).toEqual({ description: "議題あり" });
	});

	it("時間を変えるときは date を消して dateTime を送る", async () => {
		const { events, calls } = fakeEvent(alone);
		await events.updateEvent(alice, "evt0123", {
			start: jst("2026-12-06T19:00"),
			end: jst("2026-12-06T20:30"),
		});
		expect(calls[1].body).toEqual({
			start: { dateTime: "2026-12-06T10:00:00.000Z", date: null },
			end: { dateTime: "2026-12-06T11:30:00.000Z", date: null },
		});
	});

	it("終日にするときは dateTime を消して date を送り、終日の予定を返す", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.updateEvent(alice, "evt0123", {
				startDate: "2026-12-06",
				endDate: "2026-12-07",
			}),
		).resolves.toMatchObject({
			allDay: true,
			startDate: "2026-12-06",
			endDate: "2026-12-07",
		});
		expect(calls[1].body).toEqual({
			start: { date: "2026-12-06", dateTime: null },
			end: { date: "2026-12-07", dateTime: null },
		});
	});

	it.each<[string, CalendarEventPatch]>([
		["何も変えない", {}],
		["開始だけ", { start: EVENT.start } as unknown as CalendarEventPatch],
		["開始が終了より後", { start: EVENT.end, end: EVENT.start }],
		[
			"終日の終わりが始まりと同じ",
			{ startDate: "2026-12-06", endDate: "2026-12-06" },
		],
	])("%s は RangeError で、Google を呼ばない", async (_, patch) => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.updateEvent(alice, "evt0123", patch),
		).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});

	it("無い予定は GoogleCalendarEventNotFoundError で、patch しない", async () => {
		const { events, calls } = fakeCalendar(() =>
			Response.json({}, { status: 404 }),
		);
		await expect(
			events.updateEvent(alice, "evt0123", { title: "x" }),
		).rejects.toBeInstanceOf(GoogleCalendarEventNotFoundError);
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});

	it("書く scope が無い人は null で、Google を呼ばない", async () => {
		const { events, calls } = fakeCalendar(
			() => alone,
			"openid https://www.googleapis.com/auth/calendar.readonly",
		);
		await expect(
			events.updateEvent(alice, "evt0123", { title: "x" }),
		).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("patch で Google が scope 不足と答えれば null", async () => {
		const { events } = fakeEvent(alone, scopeInsufficient);
		await expect(
			events.updateEvent(alice, "evt0123", { title: "x" }),
		).resolves.toBeNull();
	});

	it.each(failures)(
		"patch が %s なら GoogleCalendarEventsError",
		async (_, answer) => {
			const { events } = fakeEvent(alone, answer);
			await expect(
				events.updateEvent(alice, "evt0123", { title: "x" }),
			).rejects.toBeInstanceOf(GoogleCalendarEventsError);
		},
	);

	it("ifMatch が今の版と同じなら、If-Match を付けて patch する", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.updateEvent(alice, "evt0123", { title: "x" }, "primary", {
				ifMatch: alone.etag,
			}),
		).resolves.toMatchObject({ title: "x" });
		expect(calls.map((call) => [call.method, call.ifMatch])).toEqual([
			["GET", null],
			["PATCH", alone.etag],
		]);
	});

	it("ifMatch のあとに予定が変わっていれば GoogleCalendarEventChangedError で、patch しない", async () => {
		const { events, calls } = fakeEvent({ ...withGuests, etag: '"later"' });
		await expect(
			events.updateEvent(alice, "evt0123", { title: "x" }, "primary", {
				ifMatch: alone.etag,
			}),
		).rejects.toBeInstanceOf(GoogleCalendarEventChangedError);
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});

	it("読んだあとに変わって Google が 412 と答えれば GoogleCalendarEventChangedError", async () => {
		const { events } = fakeEvent(alone, () =>
			Response.json({ error: { code: 412 } }, { status: 412 }),
		);
		await expect(
			events.updateEvent(alice, "evt0123", { title: "x" }, "primary", {
				ifMatch: alone.etag,
			}),
		).rejects.toBeInstanceOf(GoogleCalendarEventChangedError);
	});
});

describe("GoogleCalendarEvents.respondToEvent", () => {
	it.each<EventResponse>(["accepted", "declined", "tentative"])(
		"自分の出欠だけを %s にし、sendUpdates=all で patch する",
		async (response) => {
			const { events, calls } = fakeEvent(withGuests);
			await expect(
				events.respondToEvent(alice, "evt0123", response),
			).resolves.toMatchObject({ selfResponse: response });
			expect(calls.map((call) => call.method)).toEqual(["GET", "PATCH"]);
			const patch = calls[1];
			expect(patch.url.searchParams.get("sendUpdates")).toBe("all");
			expect(patch.body).toEqual({
				attendees: [
					withGuests.attendees[0],
					{ ...withGuests.attendees[1], responseStatus: response },
					withGuests.attendees[2],
				],
			});
		},
	);

	it("読んだ版を If-Match で送る", async () => {
		const headers: (string | null)[] = [];
		const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
			headers.push(new Headers(init?.headers).get("If-Match"));
			return Response.json(withGuests);
		}) as typeof fetch;
		const events = new GoogleCalendarEvents({
			links: {
				find: async () => ({ scopes: CALENDAR_EVENTS_SCOPE }),
				accessToken: async () => "ya29.alice",
			},
			fetch: fetcher,
		});
		await events.respondToEvent(alice, "evt0123", "accepted");
		expect(headers).toEqual([null, withGuests.etag]);
	});

	it("読んでから予定が変わっていれば (412) 読み直して返答する", async () => {
		let patches = 0;
		const { events, calls } = fakeEvent(withGuests, (call) => {
			patches += 1;
			return patches === 1
				? Response.json({ error: { code: 412 } }, { status: 412 })
				: { ...withGuests, ...(call.body as object) };
		});
		await expect(
			events.respondToEvent(alice, "evt0123", "declined"),
		).resolves.toMatchObject({ selfResponse: "declined" });
		expect(calls.map((call) => call.method)).toEqual([
			"GET",
			"PATCH",
			"GET",
			"PATCH",
		]);
	});

	it("変わり続ければ GoogleCalendarEventsError", async () => {
		const { events } = fakeEvent(withGuests, () =>
			Response.json({ error: { code: 412 } }, { status: 412 }),
		);
		await expect(
			events.respondToEvent(alice, "evt0123", "declined"),
		).rejects.toBeInstanceOf(GoogleCalendarEventsError);
	});

	it("自分が参加者にいなければ GoogleCalendarNotAttendeeError で、patch しない", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.respondToEvent(alice, "evt0123", "accepted"),
		).rejects.toBeInstanceOf(GoogleCalendarNotAttendeeError);
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});

	it("無い予定は GoogleCalendarEventNotFoundError", async () => {
		const { events } = fakeCalendar(() => Response.json({}, { status: 410 }));
		await expect(
			events.respondToEvent(alice, "evt0123", "accepted"),
		).rejects.toBeInstanceOf(GoogleCalendarEventNotFoundError);
	});

	it("返答でない値は RangeError で、Google を呼ばない", async () => {
		const { events, calls } = fakeEvent(withGuests);
		await expect(
			events.respondToEvent(
				alice,
				"evt0123",
				"needsAction" as unknown as EventResponse,
			),
		).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});

	it("紐付けていない人は null", async () => {
		const { events, calls } = fakeEvent(withGuests);
		await expect(
			events.respondToEvent(bob, "evt0123", "accepted"),
		).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it.each(failures)(
		"patch が %s なら GoogleCalendarEventsError",
		async (_, answer) => {
			const { events } = fakeEvent(withGuests, answer);
			await expect(
				events.respondToEvent(alice, "evt0123", "accepted"),
			).rejects.toBeInstanceOf(GoogleCalendarEventsError);
		},
	);
});

describe("GoogleCalendarEvents.deleteEvent", () => {
	it("参加者のいない予定は sendUpdates=none で消し、true を返す", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(events.deleteEvent(alice, "evt/0123")).resolves.toBe(true);
		expect(calls.map((call) => call.method)).toEqual(["GET", "DELETE"]);
		const call = calls[1];
		expect(call.authorization).toBe("Bearer ya29.alice");
		expect(`${call.url.origin}${call.url.pathname}`).toBe(
			`${GOOGLE_PRIMARY_EVENTS_URL}/evt%2F0123`,
		);
		expect(call.url.searchParams.get("sendUpdates")).toBe("none");
	});

	it("参加者のいる予定は sendUpdates=all で消し、主催者に取り消しを届ける", async () => {
		const { events, calls } = fakeEvent(withGuests);
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBe(true);
		expect(calls[1].method).toBe("DELETE");
		expect(calls[1].url.searchParams.get("sendUpdates")).toBe("all");
	});

	it.each([
		["消してある予定（410）", 410],
		["知らない予定（404）", 404],
	])("%s は false で、消しにいかない", async (_, status) => {
		const { events, calls } = fakeCalendar(() =>
			Response.json({ error: { code: status } }, { status }),
		);
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBe(false);
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});

	it("取り消された予定は false", async () => {
		const { events, calls } = fakeEvent({ ...alone, status: "cancelled" });
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBe(false);
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});

	it("読んだ後に消えていれば false", async () => {
		const { events } = fakeEvent(alone, () =>
			Response.json({ error: { code: 410 } }, { status: 410 }),
		);
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBe(false);
	});

	it("紐付けていない人は null で、Google を呼ばない", async () => {
		const { events, calls } = fakeCalendar(
			() => new Response(null, { status: 204 }),
		);
		await expect(events.deleteEvent(bob, "evt0123")).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("calendar.events の scope が無い人は null で、Google を呼ばない", async () => {
		const { events, calls, links } = fakeCalendar(
			() => new Response(null, { status: 204 }),
			`openid email ${FREEBUSY}`,
		);
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("保存した scope にあっても、Google が scope 不足と答えれば null", async () => {
		const { events } = fakeCalendar(scopeInsufficient);
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBeNull();
	});

	it("カレンダーを指せば、そのカレンダーから消す", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.deleteEvent(alice, "evt0123", "team@group.calendar.google.com"),
		).resolves.toBe(true);
		expect(calls[1]?.url.pathname).toBe(
			"/calendar/v3/calendars/team%40group.calendar.google.com/events/evt0123",
		);
	});

	it.each([
		["空の id", "", "primary"],
		["空のカレンダー", "evt0123", ""],
	])(
		"%s は RangeError で、Google を呼ばない",
		async (_, eventId, calendarId) => {
			const { events, calls } = fakeCalendar(
				() => new Response(null, { status: 204 }),
			);
			await expect(
				events.deleteEvent(alice, eventId, calendarId),
			).rejects.toBeInstanceOf(RangeError);
			expect(calls).toEqual([]);
		},
	);

	it.each(failures)("%s は GoogleCalendarEventsError", async (_, answer) => {
		const { events } = fakeCalendar(answer);
		await expect(events.deleteEvent(alice, "evt0123")).rejects.toBeInstanceOf(
			GoogleCalendarEventsError,
		);
	});

	it.each(failures)(
		"消すのが %s なら GoogleCalendarEventsError",
		async (_, answer) => {
			const { events } = fakeEvent(alone, answer);
			await expect(events.deleteEvent(alice, "evt0123")).rejects.toBeInstanceOf(
				GoogleCalendarEventsError,
			);
		},
	);

	it("ifMatch が今の版と同じなら、If-Match を付けて消す", async () => {
		const { events, calls } = fakeEvent(alone);
		await expect(
			events.deleteEvent(alice, "evt0123", "primary", { ifMatch: alone.etag }),
		).resolves.toBe(true);
		expect(calls.map((call) => [call.method, call.ifMatch])).toEqual([
			["GET", null],
			["DELETE", alone.etag],
		]);
	});

	it("ifMatch のあとにゲストが足されていれば GoogleCalendarEventChangedError で、消さない", async () => {
		const { events, calls } = fakeEvent({ ...withGuests, etag: '"later"' });
		await expect(
			events.deleteEvent(alice, "evt0123", "primary", { ifMatch: alone.etag }),
		).rejects.toBeInstanceOf(GoogleCalendarEventChangedError);
		expect(calls.map((call) => call.method)).toEqual(["GET"]);
	});

	it("読んだあとに変わって Google が 412 と答えれば GoogleCalendarEventChangedError", async () => {
		const { events } = fakeEvent(alone, () =>
			Response.json({ error: { code: 412 } }, { status: 412 }),
		);
		await expect(
			events.deleteEvent(alice, "evt0123", "primary", { ifMatch: alone.etag }),
		).rejects.toBeInstanceOf(GoogleCalendarEventChangedError);
	});
});

describe("googleCalendarEventsFor", () => {
	it("Google の secret が無ければ誰も紐付けていないので null", async () => {
		const events = googleCalendarEventsFor({} as Env, {
			fetch: (async () => {
				throw new Error("Google must not be called");
			}) as typeof fetch,
			locale: () => "ja",
		});
		await expect(events.addEvent(alice, EVENT)).resolves.toBeNull();
		await expect(events.deleteEvent(alice, "evt0123")).resolves.toBeNull();
	});
});
