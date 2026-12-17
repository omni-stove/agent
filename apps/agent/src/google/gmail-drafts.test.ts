import { describe, expect, it, vi } from "vitest";
import { replyHeaders, replyMime } from "../mail-replies/text";
import type { ChatUser } from "../types";
import { GMAIL_MESSAGES_URL, GMAIL_READONLY_SCOPE } from "./gmail";
import {
	GMAIL_COMPOSE_SCOPE,
	GMAIL_DRAFTS_URL,
	GmailDraftsError,
	GoogleGmailDrafts,
	MAX_BODY_LENGTH,
} from "./gmail-drafts";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const BOTH = `openid email ${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`;

interface Call {
	url: URL;
	method: string;
	authorization: string | null;
	body: string | null;
}

type Answer = (call: Call) => Response | object | Promise<Response | object>;

/**
 * A Gmail API that answers `messages.list` with `list`, `messages.get` with `get` and `drafts.create` with
 * `draft`, recording the requests. Alice has linked alice@example.com with `scopes` and the token `ya29.alice`;
 * Bob has not.
 */
function fakeGmail(
	answers: { list?: Answer; get?: Answer; draft?: Answer },
	scopes = BOTH,
) {
	const calls: Call[] = [];
	const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
		const call: Call = {
			url: new URL(String(input)),
			method: init?.method ?? "GET",
			authorization: new Headers(init?.headers).get("Authorization"),
			body: typeof init?.body === "string" ? init.body : null,
		};
		calls.push(call);
		const path = call.url.pathname;
		const answer =
			path === new URL(GMAIL_MESSAGES_URL).pathname
				? answers.list
				: path === new URL(GMAIL_DRAFTS_URL).pathname
					? answers.draft
					: answers.get;
		if (answer === undefined) {
			throw new Error(`unexpected request: ${call.url}`);
		}
		const body = await answer(call);
		return body instanceof Response ? body : Response.json(body);
	};
	const fetcher = vi.fn(respond) as unknown as typeof fetch;
	const links = {
		find: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId
				? { googleEmail: "alice@example.com", scopes }
				: null,
		),
		accessToken: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
		),
	};
	return {
		calls,
		links,
		gmail: new GoogleGmailDrafts({ links, fetch: fetcher }),
	};
}

const base64url = (text: string) =>
	Buffer.from(text, "utf8").toString("base64url");

function fullMessage(
	id: string,
	subject: string,
	receivedAt: string,
	payload: object,
) {
	return {
		id,
		threadId: `t-${id}`,
		snippet: "抜粋",
		internalDate: String(Date.parse(receivedAt)),
		payload: {
			headers: [
				{ name: "Subject", value: subject },
				{ name: "From", value: "田中 <tanaka@example.com>" },
			],
			...payload,
		},
	};
}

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

/** Returns the headers (unfolded) and the decoded body of a `raw` message. */
function readRaw(raw: string) {
	const text = Buffer.from(raw, "base64url").toString("utf8");
	const [head, body] = text.split("\r\n\r\n");
	const headers = new Map<string, string>();
	for (const line of head.replace(/\r\n[ \t]/g, " ").split("\r\n")) {
		const colon = line.indexOf(":");
		headers.set(
			line.slice(0, colon).toLowerCase(),
			line.slice(colon + 1).trim(),
		);
	}
	return {
		text,
		headers,
		body: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8"),
	};
}

/** Decodes RFC 2047 `B` words, dropping the whitespace between two adjacent ones as RFC 2047 says. */
function decodeWords(value: string): string {
	return value
		.replace(/\?=\s+=\?/g, "?==?")
		.replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, data: string) =>
			Buffer.from(data, "base64").toString("utf8"),
		);
}

describe("GoogleGmailDrafts.search", () => {
	it("Gmail が並べた順（新しい順）に、件名・差出人・受信日時・本文を返す", async () => {
		const messages: Record<string, object> = {
			m3: fullMessage("m3", "見積の件", "2026-12-08T10:00:00+09:00", {
				mimeType: "multipart/alternative",
				parts: [
					{
						mimeType: "text/plain",
						headers: [
							{ name: "Content-Type", value: 'text/plain; charset="UTF-8"' },
						],
						body: {
							data: base64url("お世話になっております。\n見積をお送りします。"),
						},
					},
					{ mimeType: "text/html", body: { data: base64url("<p>html</p>") } },
				],
			}),
			m2: fullMessage("m2", "打ち合わせ", "2026-12-07T10:00:00+09:00", {
				mimeType: "text/html",
				body: {
					data: base64url(
						"<html><head><style>p{}</style></head><body><p>明日 &amp; 明後日</p><p>よろしく</p></body></html>",
					),
				},
			}),
			m1: fullMessage("m1", "添付のみ", "2026-12-06T10:00:00+09:00", {
				mimeType: "multipart/mixed",
				parts: [
					{
						mimeType: "text/plain",
						filename: "memo.txt",
						body: { data: base64url("添付の中身") },
					},
				],
			}),
		};
		const { gmail, calls } = fakeGmail({
			list: () => ({
				messages: [{ id: "m3" }, { id: "m2" }, { id: "gone" }, { id: "m1" }],
			}),
			// The first message answers last, so the order cannot come from the answers.
			get: async (call) => {
				const id = call.url.pathname.split("/").at(-1) ?? "";
				if (id === "gone") {
					return Response.json({ error: { code: 404 } }, { status: 404 });
				}
				if (id === "m3") {
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
				return messages[id];
			},
		});

		const found = await gmail.search(alice, "  from:tanaka@example.com  ");

		expect(found.map((message) => message.id)).toEqual(["m3", "m2", "m1"]);
		expect(found[0]).toEqual({
			id: "m3",
			threadId: "t-m3",
			subject: "見積の件",
			from: "田中 <tanaka@example.com>",
			receivedAt: Date.parse("2026-12-08T10:00:00+09:00"),
			body: "お世話になっております。\n見積をお送りします。",
			bodyTruncated: false,
		});
		expect(found[1].body).toBe("明日 & 明後日\nよろしく");
		expect(found[2].body).toBe("抜粋");

		const [list, ...gets] = calls;
		expect(list.authorization).toBe("Bearer ya29.alice");
		expect(list.url.searchParams.get("q")).toBe("from:tanaka@example.com");
		expect(list.url.searchParams.get("maxResults")).toBe("10");
		expect(gets.map((get) => get.url.searchParams.get("format"))).toEqual([
			"full",
			"full",
			"full",
			"full",
		]);
	});

	it("長い本文は切って、切ったことを返す", async () => {
		const { gmail } = fakeGmail({
			list: () => ({ messages: [{ id: "m1" }] }),
			get: () =>
				fullMessage("m1", "長文", "2026-12-08T10:00:00+09:00", {
					mimeType: "text/plain",
					body: { data: base64url("あ".repeat(MAX_BODY_LENGTH + 5)) },
				}),
		});

		const [message] = await gmail.search(alice, "subject:長文");

		expect(message.bodyTruncated).toBe(true);
		expect([...message.body]).toHaveLength(MAX_BODY_LENGTH + 1);
	});

	it("見つからなければ空", async () => {
		const { gmail } = fakeGmail({ list: () => ({ resultSizeEstimate: 0 }) });

		await expect(gmail.search(alice, "nothing")).resolves.toEqual([]);
	});

	it("連携していない人と gmail.readonly の無い連携は Google を呼ばずに断る", async () => {
		const unlinked = fakeGmail({});
		await expect(unlinked.gmail.search(bob, "x")).rejects.toMatchObject({
			kind: "notLinked",
		});

		const noRead = fakeGmail({}, `openid email ${GMAIL_COMPOSE_SCOPE}`);
		await expect(noRead.gmail.search(alice, "x")).rejects.toMatchObject({
			kind: "readScopeMissing",
		});
		expect(noRead.calls).toEqual([]);
		expect(noRead.links.accessToken).not.toHaveBeenCalled();
	});

	it("Google が scope 不足・上限・失敗を答えたら、それぞれの理由で断る", async () => {
		const scope = fakeGmail({ list: scopeInsufficient });
		await expect(scope.gmail.search(alice, "x")).rejects.toMatchObject({
			kind: "readScopeMissing",
		});

		const limited = fakeGmail({
			list: () => Response.json({}, { status: 429 }),
		});
		await expect(limited.gmail.search(alice, "x")).rejects.toMatchObject({
			kind: "rateLimited",
		});

		const broken = fakeGmail({
			list: () => new Response("oops", { status: 500 }),
		});
		await expect(broken.gmail.search(alice, "x")).rejects.toBeInstanceOf(
			GmailDraftsError,
		);
		await expect(broken.gmail.search(alice, "x")).rejects.toMatchObject({
			kind: "failed",
		});

		const down = fakeGmail({
			list: () => {
				throw new TypeError("network");
			},
		});
		await expect(down.gmail.search(alice, "x")).rejects.toMatchObject({
			kind: "unreachable",
		});
	});

	it("空の検索式は RangeError", async () => {
		const { gmail, calls } = fakeGmail({});
		await expect(gmail.search(alice, "  ")).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});
});

const original = {
	id: "18c0ffee",
	threadId: "18c0ff00",
	payload: {
		headers: [
			{ name: "Subject", value: "見積の件" },
			{ name: "From", value: "田中 太郎 <tanaka@example.com>" },
			{ name: "To", value: "alice@example.com" },
			{ name: "Message-ID", value: "<b@mail.example.com>" },
			{ name: "References", value: "<a@mail.example.com>" },
		],
	},
};

describe("GoogleGmailDrafts.draftReply", () => {
	it("元のメールのスレッドに、In-Reply-To と References を付けた返信を下書きにする", async () => {
		const { gmail, calls } = fakeGmail({
			get: () => original,
			draft: () => ({
				id: "r-123",
				message: { id: "18d00001", threadId: "18c0ff00" },
			}),
		});

		const draft = await gmail.draftReply(alice, {
			messageId: "18c0ffee",
			body: "田中様\n\nお見積りありがとうございます。\n検討いたします。",
		});

		expect(draft).toEqual({
			draftId: "r-123",
			messageId: "18d00001",
			subject: "Re: 見積の件",
			url: "https://mail.google.com/mail/?authuser=alice%40example.com#drafts?compose=18d00001",
		});

		const [get, create] = calls;
		expect(get.url.pathname).toBe(
			`${new URL(GMAIL_MESSAGES_URL).pathname}/18c0ffee`,
		);
		expect(get.url.searchParams.get("format")).toBe("metadata");
		expect(get.url.searchParams.getAll("metadataHeaders")).toEqual(
			expect.arrayContaining(["Message-ID", "References", "Reply-To", "From"]),
		);

		expect(create.method).toBe("POST");
		expect(create.authorization).toBe("Bearer ya29.alice");
		const sent = JSON.parse(create.body ?? "");
		expect(sent.message.threadId).toBe("18c0ff00");
		const raw = readRaw(sent.message.raw);
		expect(raw.headers.get("in-reply-to")).toBe("<b@mail.example.com>");
		expect(raw.headers.get("references")).toBe(
			"<a@mail.example.com> <b@mail.example.com>",
		);
		expect(decodeWords(raw.headers.get("subject") ?? "")).toBe("Re: 見積の件");
		expect(decodeWords(raw.headers.get("to") ?? "")).toBe(
			"田中 太郎 <tanaka@example.com>",
		);
		expect(raw.headers.get("content-type")).toBe("text/plain; charset=UTF-8");
		expect(raw.body).toBe(
			"田中様\r\n\r\nお見積りありがとうございます。\r\n検討いたします。",
		);
		expect(raw.text).not.toMatch(/[^\r\n -~]/);
		expect(raw.text.split("\r\n").every((line) => line.length <= 998)).toBe(
			true,
		);
	});

	it("gmail.compose の無い連携は、Google を呼ばずに連携し直しを求める理由で断る", async () => {
		const { gmail, calls, links } = fakeGmail(
			{},
			`openid email ${GMAIL_READONLY_SCOPE}`,
		);

		await expect(
			gmail.draftReply(alice, { messageId: "18c0ffee", body: "x" }),
		).rejects.toMatchObject({ kind: "composeScopeMissing" });
		expect(calls).toEqual([]);
		expect(links.accessToken).not.toHaveBeenCalled();
	});

	it("連携に gmail.compose があっても、Google が scope 不足と答えたら同じ理由で断る", async () => {
		const { gmail } = fakeGmail({
			get: () => original,
			draft: scopeInsufficient,
		});

		await expect(
			gmail.draftReply(alice, { messageId: "18c0ffee", body: "x" }),
		).rejects.toMatchObject({ kind: "composeScopeMissing" });
	});

	it("無いメールと形の違う ID は messageNotFound", async () => {
		const { gmail, calls } = fakeGmail({
			get: () => Response.json({ error: { code: 404 } }, { status: 404 }),
		});

		await expect(
			gmail.draftReply(alice, { messageId: "deadbeef", body: "x" }),
		).rejects.toMatchObject({ kind: "messageNotFound" });
		await expect(
			gmail.draftReply(alice, { messageId: "../drafts", body: "x" }),
		).rejects.toMatchObject({ kind: "messageNotFound" });
		expect(calls).toHaveLength(1);
	});

	it("連携していない人は notLinked", async () => {
		const { gmail } = fakeGmail({});

		await expect(
			gmail.draftReply(bob, { messageId: "18c0ffee", body: "x" }),
		).rejects.toMatchObject({ kind: "notLinked" });
	});
});

describe("GoogleGmailDrafts.threadToAnswer", () => {
	it("メールのスレッド ID を、本文を読まずに返す", async () => {
		const { gmail, calls } = fakeGmail({
			get: () => ({ id: "18c0ffee", threadId: "t-1" }),
		});

		await expect(gmail.threadToAnswer(alice, "18c0ffee")).resolves.toBe("t-1");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url.pathname).toBe(
			`${new URL(GMAIL_MESSAGES_URL).pathname}/18c0ffee`,
		);
		expect(calls[0]?.url.searchParams.get("format")).toBe("minimal");
		expect(calls[0]?.authorization).toBe("Bearer ya29.alice");
	});

	it("下書きを作れない連携は、Google を呼ばずに断る", async () => {
		const { gmail, calls } = fakeGmail(
			{},
			`openid email ${GMAIL_READONLY_SCOPE}`,
		);

		await expect(gmail.threadToAnswer(alice, "18c0ffee")).rejects.toMatchObject(
			{ kind: "composeScopeMissing" },
		);
		expect(calls).toEqual([]);
	});

	it("無いメール・形の違う ID・連携していない人を、それぞれの理由で断る", async () => {
		const { gmail, calls } = fakeGmail({
			get: () => Response.json({ error: { code: 404 } }, { status: 404 }),
		});

		await expect(gmail.threadToAnswer(alice, "deadbeef")).rejects.toMatchObject(
			{ kind: "messageNotFound" },
		);
		await expect(
			gmail.threadToAnswer(alice, "../drafts"),
		).rejects.toMatchObject({ kind: "messageNotFound" });
		await expect(gmail.threadToAnswer(bob, "18c0ffee")).rejects.toMatchObject({
			kind: "notLinked",
		});
		expect(calls).toHaveLength(1);
	});
});

describe("replyHeaders", () => {
	it("Reply-To があればそこへ、自分が送ったメールなら To へ返す", () => {
		expect(
			replyHeaders(
				[
					{ name: "From", value: "noreply@example.com" },
					{ name: "Reply-To", value: "support@example.com" },
					{ name: "Subject", value: "RE: 問い合わせ" },
				],
				"alice@example.com",
			),
		).toEqual({
			to: "support@example.com",
			subject: "RE: 問い合わせ",
			inReplyTo: null,
			references: [],
		});

		expect(
			replyHeaders(
				[
					{ name: "From", value: "Alice <ALICE@example.com>" },
					{ name: "To", value: "tanaka@example.com" },
				],
				"alice@example.com",
			).to,
		).toBe("tanaka@example.com");
	});

	it("改行を含むヘッダーは1行にし、Message-ID は <…> だけを拾う", () => {
		const headers = replyHeaders(
			[
				{ name: "From", value: "a@example.com\r\nBcc: evil@example.com" },
				{ name: "Message-ID", value: "<x@example.com>\r\nBcc: evil" },
			],
			"alice@example.com",
		);
		const mime = replyMime(headers, "本文");

		expect(mime).not.toMatch(/^Bcc:/m);
		expect(headers.inReplyTo).toBe("<x@example.com>");
	});

	it("引用符の中のカンマで宛先を分けず、名前だけを符号化する", () => {
		const mime = replyMime(
			{
				to: '"田中, 太郎" <tanaka@example.com>, bob@example.com',
				subject: "Re: x",
				inReplyTo: null,
				references: [],
			},
			"x",
		);
		const to = readRaw(Buffer.from(mime).toString("base64url")).headers.get(
			"to",
		);

		expect(decodeWords(to ?? "")).toBe(
			"田中, 太郎 <tanaka@example.com>, bob@example.com",
		);
	});
});
