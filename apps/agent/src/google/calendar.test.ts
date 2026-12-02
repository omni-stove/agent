import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	CALENDAR_FREEBUSY_SCOPE,
	GOOGLE_FREEBUSY_URL,
	GoogleCalendar,
	GoogleCalendarError,
	googleCalendarFor,
} from "./calendar";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const DRIVE = "https://www.googleapis.com/auth/drive.readonly";
const jst = (iso: string) => Date.parse(`${iso}+09:00`);
const RANGE = { from: jst("2026-12-01T09:00"), to: jst("2026-12-15T10:00") };

interface Call {
	url: string;
	method: string;
	authorization: string | null;
	body: unknown;
}

/**
 * A Calendar API whose `freeBusy` answers with `answer`, recording the requests. Alice has linked a Google
 * account with `scopes` and the token `ya29.alice`; Bob has not.
 */
function fakeCalendar(
	answer: (call: Call) => Response | object,
	scopes = `openid email ${DRIVE} ${CALENDAR_FREEBUSY_SCOPE}`,
) {
	const calls: Call[] = [];
	const fetcher = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const call: Call = {
				url: String(input),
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
		calendar: new GoogleCalendar({ links, fetch: fetcher }),
	};
}

const primary = (busy: { start: string; end: string }[]) => ({
	kind: "calendar#freeBusy",
	calendars: { primary: { busy } },
});

describe("GoogleCalendar.busyIntervals", () => {
	it("primary の busy 区間を開始順に、ミリ秒で返す", async () => {
		const { calendar, calls } = fakeCalendar(() =>
			primary([
				{ start: "2026-12-03T00:00:00Z", end: "2026-12-04T00:00:00Z" },
				{ start: "2026-12-01T01:00:00Z", end: "2026-12-01T02:30:00Z" },
			]),
		);

		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toEqual([
			{
				start: Date.parse("2026-12-01T01:00:00Z"),
				end: Date.parse("2026-12-01T02:30:00Z"),
			},
			{
				start: Date.parse("2026-12-03T00:00:00Z"),
				end: Date.parse("2026-12-04T00:00:00Z"),
			},
		]);
		expect(calls).toEqual([
			{
				url: GOOGLE_FREEBUSY_URL,
				method: "POST",
				authorization: "Bearer ya29.alice",
				body: {
					timeMin: "2026-12-01T00:00:00.000Z",
					timeMax: "2026-12-15T01:00:00.000Z",
					items: [{ id: "primary" }],
				},
			},
		]);
	});

	it("予定が無ければ空の配列を返す", async () => {
		const { calendar } = fakeCalendar(() => primary([]));
		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toEqual([]);
	});

	it("紐付けていない人は null で、Google を呼ばない", async () => {
		const { calendar, calls, links } = fakeCalendar(() => primary([]));
		await expect(calendar.busyIntervals(bob, RANGE)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("calendar.freebusy の scope が無い人は null で、token も取らない", async () => {
		const { calendar, calls, links } = fakeCalendar(
			() => primary([]),
			`openid email ${DRIVE}`,
		);
		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("calendar.readonly のように広い scope でも読める", async () => {
		const { calendar } = fakeCalendar(
			() => primary([]),
			`openid https://www.googleapis.com/auth/calendar.readonly`,
		);
		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toEqual([]);
	});

	it("保存した scope にあっても、Google が scope 不足と答えれば null", async () => {
		const { calendar } = fakeCalendar(() =>
			Response.json(
				{
					error: {
						code: 403,
						status: "PERMISSION_DENIED",
						details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
					},
				},
				{ status: 403 },
			),
		);
		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toBeNull();
	});

	it("token を取る間に紐付けが消えていれば null", async () => {
		const { calendar, calls, links } = fakeCalendar(() => primary([]));
		links.accessToken.mockResolvedValueOnce(null);
		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("token を更新できなければ、元の例外を cause にした GoogleCalendarError", async () => {
		const { calendar, calls, links } = fakeCalendar(() => primary([]));
		const lost = new ReferenceReadError("Google の連携が切れました");
		links.accessToken.mockRejectedValueOnce(lost);
		const error = await calendar
			.busyIntervals(alice, RANGE)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleCalendarError);
		expect((error as GoogleCalendarError).cause).toBe(lost);
		expect(calls).toEqual([]);
	});

	it.each([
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
					{
						error: {
							code: 403,
							errors: [{ reason: "accessNotConfigured" }],
						},
					},
					{ status: 403 },
				),
		],
		["JSON でない応答", () => new Response("<html></html>", { status: 200 })],
		["primary が無い応答", () => ({ calendars: {} })],
		[
			"primary を読めなかった応答",
			() => ({
				calendars: {
					primary: {
						busy: [],
						errors: [{ domain: "global", reason: "notFound" }],
					},
				},
			}),
		],
		[
			"読めない時刻",
			() => primary([{ start: "yesterday", end: "2026-12-01T00:00:00Z" }]),
		],
	])("%s は GoogleCalendarError", async (_, answer) => {
		const { calendar } = fakeCalendar(answer);
		await expect(calendar.busyIntervals(alice, RANGE)).rejects.toBeInstanceOf(
			GoogleCalendarError,
		);
	});

	it("Google に接続できなければ GoogleCalendarError", async () => {
		const links = {
			find: async () => ({ scopes: CALENDAR_FREEBUSY_SCOPE }),
			accessToken: async () => "ya29.alice",
		};
		const calendar = new GoogleCalendar({
			links,
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await expect(calendar.busyIntervals(alice, RANGE)).rejects.toBeInstanceOf(
			GoogleCalendarError,
		);
	});
});

describe("googleCalendarFor", () => {
	const unexpectedFetch = (async () => {
		throw new Error("Google must not be called");
	}) as typeof fetch;

	it("Google の secret が無ければ誰も紐付けていないので null", async () => {
		const calendar = googleCalendarFor({} as Env, {
			fetch: unexpectedFetch,
			locale: () => "ja",
		});
		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toBeNull();
	});

	it("D1 に保存した scope に calendar.freebusy が無い人は null", async () => {
		const { db, sqlite } = fakeD1();
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, ?, 0)",
			)
			.run(alice.platform, alice.userId, "alice");
		sqlite
			.prepare(
				"INSERT INTO google_links (platform, user_id, google_email, refresh_token, scopes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)",
			)
			.run(
				alice.platform,
				alice.userId,
				"alice@example.com",
				"not-decrypted",
				`openid email ${DRIVE}`,
			);
		const env = {
			DB: db,
			GOOGLE_OAUTH_CLIENT_ID: "client-123.apps.googleusercontent.com",
			GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
			GOOGLE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
		} as unknown as Env;

		const calendar = googleCalendarFor(env, {
			fetch: unexpectedFetch,
			locale: () => "ja",
		});

		await expect(calendar.busyIntervals(alice, RANGE)).resolves.toBeNull();
		await expect(calendar.busyIntervals(bob, RANGE)).resolves.toBeNull();
	});
});
