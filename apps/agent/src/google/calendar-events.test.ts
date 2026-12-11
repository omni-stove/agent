import { describe, expect, it, vi } from "vitest";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	CALENDAR_EVENTS_SCOPE,
	GOOGLE_PRIMARY_EVENTS_URL,
	GoogleCalendarEvents,
	GoogleCalendarEventsError,
	googleCalendarEventsFor,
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

describe("GoogleCalendarEvents.deleteEvent", () => {
	it("primary カレンダーから予定を消し、true を返す", async () => {
		const { events, calls } = fakeCalendar(
			() => new Response(null, { status: 204 }),
		);
		await expect(events.deleteEvent(alice, "evt/0123")).resolves.toBe(true);
		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call.method).toBe("DELETE");
		expect(call.authorization).toBe("Bearer ya29.alice");
		expect(`${call.url.origin}${call.url.pathname}`).toBe(
			`${GOOGLE_PRIMARY_EVENTS_URL}/evt%2F0123`,
		);
		expect(call.url.searchParams.get("sendUpdates")).toBe("none");
	});

	it.each([
		["消してある予定（410）", 410],
		["知らない予定（404）", 404],
	])("%s は false", async (_, status) => {
		const { events } = fakeCalendar(() =>
			Response.json({ error: { code: status } }, { status }),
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
		const { events, calls } = fakeCalendar(
			() => new Response(null, { status: 204 }),
		);
		await expect(
			events.deleteEvent(alice, "evt0123", "team@group.calendar.google.com"),
		).resolves.toBe(true);
		expect(calls[0]?.url.pathname).toBe(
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
