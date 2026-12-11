import { describe, expect, it, vi } from "vitest";
import { ReferenceReadError } from "../references/types";
import type { ChatUser } from "../types";
import { CALENDAR_EVENTS_SCOPE } from "./calendar-events";
import {
	CALENDAR_LIST_SCOPE,
	canEditCalendar,
	GOOGLE_CALENDAR_LIST_URL,
	GoogleCalendarList,
	GoogleCalendarListError,
	grantsCalendarList,
} from "./calendar-list";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

/** A `calendarList.list` answer, as Google gives it. */
const LIST = {
	kind: "calendar#calendarList",
	items: [
		{
			kind: "calendar#calendarListEntry",
			id: "team0123@group.calendar.google.com",
			summary: "チーム",
			timeZone: "Asia/Tokyo",
			accessRole: "writer",
			selected: true,
		},
		{
			kind: "calendar#calendarListEntry",
			id: "alice@example.com",
			summary: "alice@example.com",
			accessRole: "owner",
			primary: true,
			selected: true,
		},
		{
			kind: "calendar#calendarListEntry",
			id: "ja.japanese#holiday@group.v.calendar.google.com",
			summary: "日本の祝日",
			summaryOverride: "祝日",
			accessRole: "reader",
			selected: true,
		},
		{
			kind: "calendar#calendarListEntry",
			id: "boss@example.com",
			summary: "boss@example.com",
			accessRole: "freeBusyReader",
			selected: true,
		},
		{
			kind: "calendar#calendarListEntry",
			id: "unselected@group.calendar.google.com",
			summary: "表示していない",
			accessRole: "owner",
		},
		{
			id: "hidden@group.calendar.google.com",
			summary: "隠した",
			accessRole: "owner",
			selected: true,
			hidden: true,
		},
		{
			id: "deleted@group.calendar.google.com",
			summary: "消した",
			accessRole: "owner",
			selected: true,
			deleted: true,
		},
		{
			id: "odd@group.calendar.google.com",
			accessRole: "admin",
			selected: true,
		},
		{ summary: "id なし", accessRole: "owner", selected: true },
		{
			id: "untitled@group.calendar.google.com",
			accessRole: "reader",
			selected: true,
		},
	],
};

/**
 * A Calendar API whose `calendarList.list` answers with `answer`, recording the requested URLs. Alice has linked a
 * Google account with `scopes` and the token `ya29.alice`; Bob has not.
 */
function setup(
	answer: (url: URL) => Response | object,
	scopes = `openid email ${CALENDAR_EVENTS_SCOPE} ${CALENDAR_LIST_SCOPE}`,
) {
	const urls: URL[] = [];
	const authorizations: (string | null)[] = [];
	const links = {
		find: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? { scopes } : null,
		),
		accessToken: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
		),
	};
	const list = new GoogleCalendarList({
		links,
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			urls.push(url);
			authorizations.push(new Headers(init?.headers).get("Authorization"));
			const body = answer(url);
			return body instanceof Response ? body : Response.json(body);
		}) as typeof fetch,
	});
	return { list, links, urls, authorizations };
}

describe("GoogleCalendarList.listCalendars", () => {
	it("表示中のカレンダーを、primary を先に、名前と権限付きで返す", async () => {
		const { list, urls, authorizations } = setup(() => LIST);
		await expect(list.listCalendars(alice)).resolves.toEqual([
			{
				id: "alice@example.com",
				name: "alice@example.com",
				accessRole: "owner",
				primary: true,
			},
			{
				id: "team0123@group.calendar.google.com",
				name: "チーム",
				accessRole: "writer",
				primary: false,
			},
			{
				id: "ja.japanese#holiday@group.v.calendar.google.com",
				name: "祝日",
				accessRole: "reader",
				primary: false,
			},
			{
				id: "boss@example.com",
				name: "boss@example.com",
				accessRole: "freeBusyReader",
				primary: false,
			},
			{
				id: "untitled@group.calendar.google.com",
				name: "untitled@group.calendar.google.com",
				accessRole: "reader",
				primary: false,
			},
		]);
		expect(urls).toHaveLength(1);
		expect(`${urls[0].origin}${urls[0].pathname}`).toBe(
			GOOGLE_CALENDAR_LIST_URL,
		);
		expect(urls[0].searchParams.get("maxResults")).toBe("250");
		expect(authorizations).toEqual(["Bearer ya29.alice"]);
	});

	it("primary は Google Calendar で隠していても返す", async () => {
		const { list } = setup(() => ({
			items: [{ ...LIST.items[1], selected: false }],
		}));
		const calendars = await list.listCalendars(alice);
		expect(calendars?.map((calendar) => calendar.id)).toEqual([
			"alice@example.com",
		]);
	});

	it("次のページがあれば pageToken で続けて読む", async () => {
		const { list, urls } = setup((url) =>
			url.searchParams.get("pageToken") === "p2"
				? { items: LIST.items.slice(1, 2) }
				: { items: LIST.items.slice(0, 1), nextPageToken: "p2" },
		);
		const calendars = await list.listCalendars(alice);
		expect(calendars?.map((calendar) => calendar.name)).toEqual([
			"alice@example.com",
			"チーム",
		]);
		expect(urls.map((url) => url.searchParams.get("pageToken"))).toEqual([
			null,
			"p2",
		]);
	});

	it("紐付けていない人は null で、Google を呼ばない", async () => {
		const { list, urls, links } = setup(() => LIST);
		await expect(list.listCalendars(bob)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(urls).toEqual([]);
	});

	it("一覧を読む scope の無い連携は null で、token も取らず Google を呼ばない", async () => {
		const { list, urls, links } = setup(
			() => LIST,
			`openid email ${CALENDAR_EVENTS_SCOPE}`,
		);
		await expect(list.listCalendars(alice)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(urls).toEqual([]);
	});

	it("保存した scope にあっても、Google が scope 不足と答えれば null", async () => {
		const { list } = setup(() =>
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
		await expect(list.listCalendars(alice)).resolves.toBeNull();
	});

	it("token を更新できなければ、元の例外を cause にした GoogleCalendarListError", async () => {
		const { list, links } = setup(() => LIST);
		const lost = new ReferenceReadError("Google の連携が切れました");
		links.accessToken.mockRejectedValueOnce(lost);
		const error = await list
			.listCalendars(alice)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleCalendarListError);
		expect((error as GoogleCalendarListError).cause).toBe(lost);
	});

	it.each<[string, () => Response | object]>([
		["5xx", () => new Response("oops", { status: 503 })],
		["JSON でない応答", () => new Response("<html></html>", { status: 200 })],
		["items が配列でない応答", () => ({ items: "none" })],
	])("%s は GoogleCalendarListError", async (_, answer) => {
		const { list } = setup(answer);
		await expect(list.listCalendars(alice)).rejects.toBeInstanceOf(
			GoogleCalendarListError,
		);
	});

	it("Google に接続できなければ GoogleCalendarListError", async () => {
		const list = new GoogleCalendarList({
			links: {
				find: async () => ({ scopes: CALENDAR_LIST_SCOPE }),
				accessToken: async () => "ya29.alice",
			},
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await expect(list.listCalendars(alice)).rejects.toBeInstanceOf(
			GoogleCalendarListError,
		);
	});
});

describe("grantsCalendarList", () => {
	it.each([
		[CALENDAR_LIST_SCOPE, true],
		["https://www.googleapis.com/auth/calendar.calendarlist", true],
		["https://www.googleapis.com/auth/calendar.readonly", true],
		["https://www.googleapis.com/auth/calendar", true],
		[CALENDAR_EVENTS_SCOPE, false],
	])("%s → %s", (scope, granted) => {
		expect(grantsCalendarList(`openid email ${scope}`)).toBe(granted);
	});
});

describe("canEditCalendar", () => {
	it.each([
		["owner", true],
		["writer", true],
		["reader", false],
		["freeBusyReader", false],
	] as const)("%s → %s", (role, editable) => {
		expect(canEditCalendar(role)).toBe(editable);
	});
});
