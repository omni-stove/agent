import { describe, expect, it, vi } from "vitest";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	bookingSearchQuery,
	GMAIL_MESSAGES_URL,
	GMAIL_READONLY_SCOPE,
	GoogleGmail,
	GoogleGmailError,
	googleGmailFor,
} from "./gmail";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const CALENDAR = "https://www.googleapis.com/auth/calendar.freebusy";
const AFTER = Date.parse("2026-12-01T09:00:00+09:00");
const QUERY = {
	from: "noreply@reserve.example.com",
	after: AFTER,
	keywords: ["R-123456", "鮨 さとう"],
};

interface Call {
	url: URL;
	method: string;
	authorization: string | null;
}

/**
 * A Gmail API that answers `messages.list` with `list` and `messages.get` with `get`, recording the requests.
 * Alice has linked a Google account with `scopes` and the token `ya29.alice`; Bob has not.
 */
function fakeGmail(
	answers: {
		list: (call: Call) => Response | object;
		get?: (call: Call) => Response | object;
	},
	scopes = `openid email ${CALENDAR} ${GMAIL_READONLY_SCOPE}`,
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
			const answer =
				call.url.pathname === new URL(GMAIL_MESSAGES_URL).pathname
					? answers.list
					: answers.get;
			if (answer === undefined) {
				throw new Error(`unexpected request: ${call.url}`);
			}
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
	return { calls, links, gmail: new GoogleGmail({ links, fetch: fetcher }) };
}

const found = { messages: [{ id: "18c0ffee", threadId: "18c0ffee" }] };
const message = {
	id: "18c0ffee",
	threadId: "18c0ffee",
	snippet:
		"ご予約ありがとうございます。予約番号 R-123456 &amp; 鮨 さとう 12月5日(土) 19:00 2名様 &#39;カウンター&#39;",
	internalDate: String(Date.parse("2026-12-01T10:15:00+09:00")),
	payload: {
		headers: [{ name: "Subject", value: "【予約確定】鮨 さとう 12/5 19:00" }],
	},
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

describe("GoogleGmail.findBookingConfirmation", () => {
	it("送信元・日付・予約番号と店名で検索し、見つかったメールの件名・抜粋・受信日時を返す", async () => {
		const { gmail, calls } = fakeGmail({
			list: () => found,
			get: () => message,
		});

		await expect(gmail.findBookingConfirmation(alice, QUERY)).resolves.toEqual({
			messageId: "18c0ffee",
			subject: "【予約確定】鮨 さとう 12/5 19:00",
			excerpt:
				"ご予約ありがとうございます。予約番号 R-123456 & 鮨 さとう 12月5日(土) 19:00 2名様 'カウンター'",
			receivedAt: Date.parse("2026-12-01T10:15:00+09:00"),
		});

		expect(calls).toHaveLength(2);
		const [list, get] = calls;
		expect(list.method).toBe("GET");
		expect(list.authorization).toBe("Bearer ya29.alice");
		expect(`${list.url.origin}${list.url.pathname}`).toBe(GMAIL_MESSAGES_URL);
		expect(list.url.searchParams.get("q")).toBe(
			`from:noreply@reserve.example.com after:${AFTER / 1000} "R-123456" "鮨 さとう"`,
		);
		expect(list.url.searchParams.get("maxResults")).toBe("1");

		expect(get.authorization).toBe("Bearer ya29.alice");
		expect(`${get.url.origin}${get.url.pathname}`).toBe(
			`${GMAIL_MESSAGES_URL}/18c0ffee`,
		);
		expect(get.url.searchParams.get("format")).toBe("metadata");
		expect(get.url.searchParams.get("metadataHeaders")).toBe("Subject");
	});

	it("見つからなければ null で、メールを読みに行かない", async () => {
		const { gmail, calls } = fakeGmail({
			list: () => ({ resultSizeEstimate: 0 }),
		});
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toBeNull();
		expect(calls).toHaveLength(1);
	});

	it("件名の無いメールは件名を空にする", async () => {
		const { gmail } = fakeGmail({
			list: () => found,
			get: () => ({ ...message, payload: { headers: [] } }),
		});
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toMatchObject({ subject: "" });
	});

	it("紐付けていない人は null で、Google を呼ばない", async () => {
		const { gmail, calls, links } = fakeGmail({ list: () => found });
		await expect(gmail.findBookingConfirmation(bob, QUERY)).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("gmail.readonly の scope が無い人は null で、token も取らず Google を呼ばない", async () => {
		const { gmail, calls, links } = fakeGmail(
			{ list: () => found },
			`openid email ${CALENDAR}`,
		);
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toBeNull();
		expect(links.accessToken).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});

	it("検索できない gmail.metadata だけの人も null で、Google を呼ばない", async () => {
		const { gmail, calls } = fakeGmail(
			{ list: () => found },
			"openid https://www.googleapis.com/auth/gmail.metadata",
		);
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("gmail.modify のように広い scope でも検索できる", async () => {
		const { gmail } = fakeGmail(
			{ list: () => found, get: () => message },
			"openid https://www.googleapis.com/auth/gmail.modify",
		);
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toMatchObject({ messageId: "18c0ffee" });
	});

	it.each([
		["messages.list", { list: scopeInsufficient }],
		["messages.get", { list: () => found, get: scopeInsufficient }],
	])(
		"保存した scope にあっても、Google が %s で scope 不足と答えれば null",
		async (_, answers) => {
			const { gmail } = fakeGmail(answers);
			await expect(
				gmail.findBookingConfirmation(alice, QUERY),
			).resolves.toBeNull();
		},
	);

	it("token を取る間に紐付けが消えていれば null", async () => {
		const { gmail, calls, links } = fakeGmail({ list: () => found });
		links.accessToken.mockResolvedValueOnce(null);
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("token を更新できなければ、元の例外を cause にした GoogleGmailError", async () => {
		const { gmail, calls, links } = fakeGmail({ list: () => found });
		const lost = new ReferenceReadError("Google の連携が切れました");
		links.accessToken.mockRejectedValueOnce(lost);
		const error = await gmail
			.findBookingConfirmation(alice, QUERY)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(GoogleGmailError);
		expect((error as GoogleGmailError).cause).toBe(lost);
		expect(calls).toEqual([]);
	});

	it.each([
		["list が 5xx", { list: () => new Response("oops", { status: 503 }) }],
		[
			"list が 401",
			{
				list: () =>
					Response.json(
						{ error: { code: 401, status: "UNAUTHENTICATED" } },
						{ status: 401 },
					),
			},
		],
		[
			"Gmail API が無効",
			{
				list: () =>
					Response.json(
						{
							error: {
								code: 403,
								errors: [{ reason: "accessNotConfigured" }],
							},
						},
						{ status: 403 },
					),
			},
		],
		[
			"list がレート制限",
			{
				list: () =>
					Response.json(
						{ error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
						{ status: 429 },
					),
			},
		],
		[
			"list が JSON でない応答",
			{ list: () => new Response("<html></html>", { status: 200 }) },
		],
		[
			"get が 404",
			{
				list: () => found,
				get: () =>
					Response.json(
						{ error: { code: 404, status: "NOT_FOUND" } },
						{ status: 404 },
					),
			},
		],
		[
			"get が読めない受信日時",
			{ list: () => found, get: () => ({ ...message, internalDate: "soon" }) },
		],
		[
			"get が受信日時の無い応答",
			{ list: () => found, get: () => ({ id: "18c0ffee", snippet: "" }) },
		],
	])("%s は GoogleGmailError", async (_, answers) => {
		const { gmail } = fakeGmail(answers);
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).rejects.toBeInstanceOf(GoogleGmailError);
	});

	it("Google に接続できなければ GoogleGmailError", async () => {
		const gmail = new GoogleGmail({
			links: {
				find: async () => ({ scopes: GMAIL_READONLY_SCOPE }),
				accessToken: async () => "ya29.alice",
			},
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).rejects.toBeInstanceOf(GoogleGmailError);
	});
});

describe("bookingSearchQuery", () => {
	it("キーワードの引用符を除き、空白を詰め、空のキーワードは入れない", () => {
		expect(
			bookingSearchQuery({
				from: " reserve.example.com ",
				after: AFTER + 999,
				keywords: ['"R-1"', "  鮨\n さとう ", "", '""'],
			}),
		).toBe(`from:reserve.example.com after:${AFTER / 1000} "R-1" "鮨 さとう"`);
	});

	it.each([
		["空の送信元", { ...QUERY, from: ' "" ' }],
		["時刻でない after", { ...QUERY, after: Number.NaN }],
	])("%s は RangeError", (_, query) => {
		expect(() => bookingSearchQuery(query)).toThrow(RangeError);
	});
});

describe("googleGmailFor", () => {
	it("Google の secret が無ければ誰も紐付けていないので null", async () => {
		const gmail = googleGmailFor({} as Env, {
			fetch: (async () => {
				throw new Error("Google must not be called");
			}) as typeof fetch,
			locale: () => "ja",
		});
		await expect(
			gmail.findBookingConfirmation(alice, QUERY),
		).resolves.toBeNull();
	});
});
