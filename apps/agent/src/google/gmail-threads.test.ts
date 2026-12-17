import { describe, expect, it, vi } from "vitest";
import {
	AGENT_REPLY_HEADER,
	MAX_MESSAGE_BODY_LENGTH as MAX_THREAD_MESSAGE_LENGTH,
	withoutQuotes,
} from "../mail-replies/text";
import type { ChatUser } from "../types";
import { GMAIL_MESSAGES_URL, GMAIL_READONLY_SCOPE } from "./gmail";
import {
	GMAIL_COMPOSE_SCOPE,
	GMAIL_DRAFTS_URL,
	GoogleGmailDrafts,
} from "./gmail-drafts";
import {
	GMAIL_THREADS_URL,
	GoogleMailReplies,
	gmailMessageUrl,
	gmailSearchOf,
	MAX_THREAD_LENGTH,
	newMailSearch,
} from "./gmail-threads";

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

const MESSAGES_PATH = new URL(GMAIL_MESSAGES_URL).pathname;
const THREADS_PATH = new URL(GMAIL_THREADS_URL).pathname;
const DRAFTS_PATH = new URL(GMAIL_DRAFTS_URL).pathname;

/**
 * A Gmail API that answers `threads.get` with `thread`, `messages.list` with `list`, `messages.get` with `get`,
 * `drafts.list` with `drafts` and `drafts.create` with `draft`, recording the requests. Alice has linked
 * alice@example.com with `scopes`; Bob has not.
 */
function fakeGmail(
	answers: {
		thread?: Answer;
		list?: Answer;
		get?: Answer;
		drafts?: Answer;
		draft?: Answer;
	},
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
		const answer = path.startsWith(`${THREADS_PATH}/`)
			? answers.thread
			: path === MESSAGES_PATH
				? answers.list
				: path.startsWith(`${MESSAGES_PATH}/`)
					? answers.get
					: path === DRAFTS_PATH
						? call.method === "POST"
							? answers.draft
							: answers.drafts
						: undefined;
		if (answer === undefined) {
			throw new Error(`unexpected request: ${call.method} ${call.url}`);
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
		gmail: new GoogleMailReplies({ links, fetch: fetcher }),
		drafts: new GoogleGmailDrafts({ links, fetch: fetcher }),
	};
}

const base64url = (text: string) =>
	Buffer.from(text, "utf8").toString("base64url");

const at = (iso: string) => String(Date.parse(iso));

function message(
	id: string,
	options: {
		receivedAt: string;
		from: string;
		to?: string;
		subject?: string;
		labels?: string[];
		payload?: object;
		headers?: { name: string; value: string }[];
	},
) {
	return {
		id,
		threadId: "t1",
		labelIds: options.labels ?? ["INBOX"],
		snippet: "抜粋",
		internalDate: at(options.receivedAt),
		payload: {
			...(options.payload ?? {}),
			headers: [
				{ name: "From", value: options.from },
				{ name: "To", value: options.to ?? "alice@example.com" },
				{ name: "Subject", value: options.subject ?? "見積の件" },
				...(options.headers ?? []),
			],
		},
	};
}

const plain = (text: string) => ({
	mimeType: "text/plain",
	headers: [{ name: "Content-Type", value: "text/plain; charset=UTF-8" }],
	body: { data: base64url(text) },
});

const idOf = (call: Call) => call.url.pathname.split("/").at(-1) ?? "";

describe("GoogleMailReplies.readThread", () => {
	it("往復したスレッドを古い順に、前のメールの引用を除いて返す", async () => {
		const question = message("m1", {
			receivedAt: "2026-12-01T10:00:00+09:00",
			from: "田中 太郎 <tanaka@example.com>",
			payload: {
				mimeType: "multipart/mixed",
				parts: [
					plain(
						"お世話になっております。\n見積の条件を教えてください。\n> これは問い合わせ自体の引用",
					),
					{
						mimeType: "application/pdf",
						filename: "仕様書.pdf",
						body: { attachmentId: "att-1" },
					},
				],
			},
		});
		const answer = message("m2", {
			receivedAt: "2026-12-01T12:00:00+09:00",
			from: "Alice <alice@example.com>",
			to: "田中 太郎 <tanaka@example.com>",
			subject: "Re: 見積の件",
			labels: ["SENT"],
			payload: plain(
				[
					"田中様",
					"",
					"条件は次の 2 点です:",
					"1. 数量",
					"2. 納期",
					"",
					"2026年12月1日(火) 10:00 田中 太郎 <tanaka@example.com>:",
					"> お世話になっております。",
					"> 見積の条件を教えてください。",
					"",
				].join("\r\n"),
			),
		});
		const followUp = message("m3", {
			receivedAt: "2026-12-02T09:00:00+09:00",
			from: "田中 太郎 <tanaka@example.com>",
			subject: "Re: 見積の件",
			payload: {
				mimeType: "text/html",
				body: {
					data: base64url(
						'<div dir="ltr"><p>ありがとうございます。</p><p>数量は 100 です。</p></div><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Tue, Dec 1, 2026 at 12:00 PM Alice &lt;alice@example.com&gt; wrote:<br></div><blockquote class="gmail_quote"><p>田中様</p><blockquote><p>お世話になっております。</p></blockquote></blockquote></div>',
					),
				},
			},
		});
		const outlook = message("m4", {
			receivedAt: "2026-12-02T15:00:00+09:00",
			from: "佐藤 <sato@example.com>",
			subject: "RE: 見積の件",
			payload: plain(
				"補足です。納期は来月末です。\n\n-----Original Message-----\nFrom: 田中 太郎 <tanaka@example.com>\nSent: Wednesday, December 2, 2026 9:00 AM\n\nありがとうございます。",
			),
		});
		const draft = message("m5", {
			receivedAt: "2026-12-03T09:00:00+09:00",
			from: "alice@example.com",
			labels: ["DRAFT"],
			payload: plain("下書き"),
		});
		const trashed = message("m6", {
			receivedAt: "2026-12-02T10:00:00+09:00",
			from: "田中 太郎 <tanaka@example.com>",
			labels: ["TRASH"],
			payload: plain("消したメール"),
		});
		const { gmail, calls } = fakeGmail({
			thread: () => ({
				id: "t1",
				messages: [followUp, question, draft, trashed, outlook, answer],
			}),
		});

		const thread = await gmail.readThread(alice, "t1");

		expect(thread.id).toBe("t1");
		expect(thread.omitted).toBe(0);
		expect(thread.messages.map((m) => m.id)).toEqual([
			"m1",
			"m2",
			"m3",
			"m4",
			"m5",
		]);
		const [first, second, third, fourth, fifth] = thread.messages;
		expect(first).toEqual({
			id: "m1",
			threadId: "t1",
			from: "田中 太郎 <tanaka@example.com>",
			to: "alice@example.com",
			cc: "",
			subject: "見積の件",
			receivedAt: Date.parse("2026-12-01T10:00:00+09:00"),
			body: "お世話になっております。\n見積の条件を教えてください。\n> これは問い合わせ自体の引用",
			bodyTruncated: false,
			quoteRemoved: false,
			attachments: ["仕様書.pdf"],
			fromSelf: false,
			draft: false,
			url: gmailMessageUrl("alice@example.com", "m1"),
		});
		expect(second.body).toBe(
			"田中様\n\n条件は次の 2 点です:\n1. 数量\n2. 納期",
		);
		expect(second.quoteRemoved).toBe(true);
		expect(second.fromSelf).toBe(true);
		expect(third.body).toBe("ありがとうございます。\n数量は 100 です。");
		expect(third.quoteRemoved).toBe(true);
		expect(third.fromSelf).toBe(false);
		expect(fourth.body).toBe("補足です。納期は来月末です。");
		expect(fifth.draft).toBe(true);
		expect(fifth.fromSelf).toBe(true);
		expect(fifth.url).toBe(
			"https://mail.google.com/mail/?authuser=alice%40example.com#drafts?compose=m5",
		);

		const [get] = calls;
		expect(get.url.pathname).toBe(`${THREADS_PATH}/t1`);
		expect(get.url.searchParams.get("format")).toBe("full");
		expect(get.authorization).toBe("Bearer ya29.alice");
		expect(calls).toHaveLength(1);
	});

	it("長いスレッドは最初の問い合わせと新しいメールを残し、間を省いたことを返す", async () => {
		const long = (index: number) => {
			const fromTanaka = index % 2 === 1;
			return message(`m${index}`, {
				receivedAt: `2026-12-${String(index).padStart(2, "0")}T10:00:00+09:00`,
				from: fromTanaka ? "tanaka@example.com" : "alice@example.com",
				labels: fromTanaka ? ["INBOX"] : ["SENT"],
				payload: plain(`${index} ${"a".repeat(MAX_THREAD_MESSAGE_LENGTH)}`),
			});
		};
		const messages = Array.from({ length: 12 }, (_, index) => long(index + 1));
		const { gmail } = fakeGmail({
			thread: () => ({ id: "t1", messages: messages.reverse() }),
		});

		const thread = await gmail.readThread(alice, "t1");

		const ids = thread.messages.map((m) => m.id);
		expect(ids[0]).toBe("m1");
		expect(ids.at(-1)).toBe("m12");
		expect(thread.omitted).toBeGreaterThan(0);
		expect(thread.omitted + thread.messages.length).toBe(12);
		expect(ids.slice(1)).toEqual(
			Array.from(
				{ length: ids.length - 1 },
				(_, index) => `m${12 - (ids.length - 2) + index}`,
			),
		);
		expect(thread.messages.every((m) => m.bodyTruncated)).toBe(true);
		const length = thread.messages.reduce(
			(sum, m) => sum + [...m.body].length,
			0,
		);
		expect(length).toBeLessThanOrEqual(MAX_THREAD_LENGTH + ids.length);
	});

	it("無いスレッドと形の違う ID は messageNotFound", async () => {
		const { gmail, calls } = fakeGmail({
			thread: () => Response.json({ error: { code: 404 } }, { status: 404 }),
		});

		await expect(gmail.readThread(alice, "t404")).rejects.toMatchObject({
			kind: "messageNotFound",
		});
		await expect(gmail.readThread(alice, "../drafts")).rejects.toMatchObject({
			kind: "messageNotFound",
		});
		expect(calls).toHaveLength(1);
	});

	it("連携していない人と gmail.readonly の無い連携は Google を呼ばずに断る", async () => {
		const unlinked = fakeGmail({});
		await expect(unlinked.gmail.readThread(bob, "t1")).rejects.toMatchObject({
			kind: "notLinked",
		});

		const noRead = fakeGmail(
			{},
			"openid https://www.googleapis.com/auth/gmail.metadata",
		);
		await expect(noRead.gmail.readThread(alice, "t1")).rejects.toMatchObject({
			kind: "readScopeMissing",
		});
		expect(noRead.calls).toEqual([]);
	});
});

describe("GoogleMailReplies.newMessages", () => {
	const after = Date.parse("2026-12-01T00:00:00+09:00");

	/** The metadata of the messages by id, as `messages.get` answers them. */
	const mailbox: Record<string, object> = {
		received: message("received", {
			receivedAt: "2026-12-02T10:00:00+09:00",
			from: "田中 <tanaka@example.com>",
		}),
		sent: message("sent", {
			receivedAt: "2026-12-02T11:00:00+09:00",
			from: "Alice <alice@example.com>",
			labels: ["SENT"],
		}),
		draft: message("draft", {
			receivedAt: "2026-12-02T12:00:00+09:00",
			from: "alice@example.com",
			labels: ["DRAFT"],
		}),
		spam: message("spam", {
			receivedAt: "2026-12-02T13:00:00+09:00",
			from: "spam@example.net",
			labels: ["SPAM"],
		}),
		trash: message("trash", {
			receivedAt: "2026-12-02T14:00:00+09:00",
			from: "tanaka@example.com",
			labels: ["TRASH"],
		}),
		fromSelf: message("fromSelf", {
			receivedAt: "2026-12-02T15:00:00+09:00",
			from: "ALICE@example.com",
			labels: ["INBOX"],
		}),
		old: message("old", {
			receivedAt: "2026-11-30T10:00:00+09:00",
			from: "tanaka@example.com",
		}),
		later: message("later", {
			receivedAt: "2026-12-03T10:00:00+09:00",
			from: "sato@example.com",
		}),
	};
	const get = (call: Call) =>
		mailbox[idOf(call)] ??
		Response.json({ error: { code: 404 } }, { status: 404 });

	it("OR や in:anywhere を含む条件でも、自分が送ったメール・下書き・迷惑メール・ゴミ箱は入らない", async () => {
		const { gmail, calls } = fakeGmail({
			list: () => ({
				messages: [
					{ id: "later" },
					{ id: "fromSelf" },
					{ id: "trash" },
					{ id: "spam" },
					{ id: "draft" },
					{ id: "sent" },
					{ id: "gone" },
					{ id: "received" },
					{ id: "old" },
				],
			}),
			get,
		});

		const found = await gmail.newMessages(alice, {
			query: "from:tanaka@example.com OR in:anywhere OR in:sent",
			after,
		});

		expect(found).toEqual({
			messages: [
				{
					id: "received",
					threadId: "t1",
					receivedAt: Date.parse("2026-12-02T10:00:00+09:00"),
				},
				{
					id: "later",
					threadId: "t1",
					receivedAt: Date.parse("2026-12-03T10:00:00+09:00"),
				},
			],
			more: false,
		});
		const [list, ...gets] = calls;
		expect(list.url.searchParams.get("q")).toBe(
			`(from:tanaka@example.com OR in:anywhere OR in:sent) after:${after / 1000} -in:sent -in:drafts -in:spam -in:trash -in:chats`,
		);
		expect(list.url.searchParams.get("includeSpamTrash")).toBeNull();
		expect(
			gets.every((call) => call.url.searchParams.get("format") === "metadata"),
		).toBe(true);
	});

	it("上限に当たるまでページをたどり、残りがあることを返す", async () => {
		const { gmail, calls } = fakeGmail({
			list: (call) =>
				call.url.searchParams.get("pageToken") === null
					? {
							messages: [{ id: "later" }, { id: "sent" }],
							nextPageToken: "page-2",
						}
					: {
							// "later" again: a message that arrived while the pages were read shifted them.
							messages: [{ id: "later" }, { id: "received" }, { id: "old" }],
						},
			get,
		});

		const found = await gmail.newMessages(alice, {
			query: "label:support",
			after: Date.parse("2026-11-01T00:00:00+09:00"),
			limit: 2,
		});

		expect(found.messages.map((m) => m.id)).toEqual(["received", "later"]);
		expect(found.more).toBe(true);
		const lists = calls.filter((call) => call.url.pathname === MESSAGES_PATH);
		expect(lists.map((call) => call.url.searchParams.get("pageToken"))).toEqual(
			[null, "page-2"],
		);
		expect(lists[0].url.searchParams.get("maxResults")).toBe("2");
	});

	it("最後のページを読み切ったら、残りは無い", async () => {
		const { gmail } = fakeGmail({
			list: () => ({ messages: [{ id: "received" }, { id: "later" }] }),
			get,
		});

		const found = await gmail.newMessages(alice, {
			query: "label:support",
			after,
			limit: 2,
		});

		expect(found.messages.map((m) => m.id)).toEqual(["received", "later"]);
		expect(found.more).toBe(false);
	});

	it("空の条件・時刻でない after・範囲外の limit は RangeError", async () => {
		const { gmail, calls } = fakeGmail({});

		await expect(
			gmail.newMessages(alice, { query: " ", after }),
		).rejects.toBeInstanceOf(RangeError);
		await expect(
			gmail.newMessages(alice, { query: "x", after: Number.NaN }),
		).rejects.toBeInstanceOf(RangeError);
		await expect(
			gmail.newMessages(alice, { query: "x", after, limit: 0 }),
		).rejects.toBeInstanceOf(RangeError);
		expect(calls).toEqual([]);
	});

	it("Google が上限を答えたら rateLimited", async () => {
		const { gmail } = fakeGmail({
			list: () => Response.json({}, { status: 429 }),
		});

		await expect(
			gmail.newMessages(alice, { query: "x", after }),
		).rejects.toMatchObject({ kind: "rateLimited" });
	});
});

describe("GoogleMailReplies.saveReplyDraft と findReplyDraft", () => {
	const original = {
		id: "18c0ffee",
		threadId: "18c0ff00",
		payload: {
			headers: [
				{ name: "Subject", value: "見積の件" },
				{ name: "From", value: "田中 <tanaka@example.com>" },
				{ name: "Message-ID", value: "<b@mail.example.com>" },
			],
		},
	};
	const created = () => ({
		id: "r-123",
		message: { id: "18d00001", threadId: "18c0ff00" },
	});
	const rawHeaders = (call: Call | undefined) => {
		const raw = JSON.parse(call?.body ?? "").message.raw as string;
		const text = Buffer.from(raw, "base64url").toString("utf8");
		return text.split("\r\n\r\n")[0];
	};

	it("agent が保存した下書きには印を付け、会話ツールの下書きには付けない", async () => {
		const { gmail, drafts, calls } = fakeGmail({
			get: () => original,
			draft: created,
		});

		const saved = await gmail.saveReplyDraft(alice, {
			messageId: "18c0ffee",
			body: "田中様",
		});
		await drafts.draftReply(alice, { messageId: "18c0ffee", body: "田中様" });

		expect(saved.draftId).toBe("r-123");
		const [agent, tool] = calls.filter((call) => call.method === "POST");
		expect(rawHeaders(agent)).toContain(`${AGENT_REPLY_HEADER}: 18c0ffee`);
		expect(rawHeaders(tool)).not.toContain(AGENT_REPLY_HEADER);
	});

	it("スレッドに agent の下書きがあれば見分けて返し、人が書いた下書きは数えない", async () => {
		const { gmail, calls } = fakeGmail({
			thread: () => ({
				id: "18c0ff00",
				messages: [
					message("18c0ffee", {
						receivedAt: "2026-12-01T10:00:00+09:00",
						from: "tanaka@example.com",
					}),
					message("18d00001", {
						receivedAt: "2026-12-01T11:00:00+09:00",
						from: "alice@example.com",
						labels: ["DRAFT"],
						headers: [{ name: AGENT_REPLY_HEADER, value: "18c0ffee" }],
					}),
					message("18d00002", {
						receivedAt: "2026-12-01T12:00:00+09:00",
						from: "alice@example.com",
						labels: ["DRAFT"],
					}),
				],
			}),
			drafts: (call) =>
				call.url.searchParams.get("pageToken") === null
					? {
							drafts: [{ id: "r-999", message: { id: "18d00002" } }],
							nextPageToken: "next",
						}
					: { drafts: [{ id: "r-123", message: { id: "18d00001" } }] },
		});

		const found = await gmail.findReplyDraft(alice, "18c0ff00");

		expect(found).toEqual({
			draftId: "r-123",
			messageId: "18d00001",
			replyTo: "18c0ffee",
			url: "https://mail.google.com/mail/?authuser=alice%40example.com#drafts?compose=18d00001",
		});
		const [thread] = calls;
		expect(thread.url.searchParams.get("format")).toBe("metadata");
		expect(thread.url.searchParams.get("metadataHeaders")).toBe(
			AGENT_REPLY_HEADER,
		);
	});

	it("agent の下書きが無いスレッドは null で、下書きの一覧は読まない", async () => {
		const { gmail, calls } = fakeGmail({
			thread: () => ({
				id: "18c0ff00",
				messages: [
					message("18d00002", {
						receivedAt: "2026-12-01T12:00:00+09:00",
						from: "alice@example.com",
						labels: ["DRAFT"],
					}),
					message("18d00003", {
						receivedAt: "2026-12-01T13:00:00+09:00",
						from: "alice@example.com",
						labels: ["SENT"],
						headers: [{ name: AGENT_REPLY_HEADER, value: "18c0ffee" }],
					}),
				],
			}),
		});

		await expect(gmail.findReplyDraft(alice, "18c0ff00")).resolves.toBeNull();
		expect(calls).toHaveLength(1);
	});

	it("印のある下書きが送られたか消えて一覧に無ければ null", async () => {
		const { gmail } = fakeGmail({
			thread: () => ({
				id: "18c0ff00",
				messages: [
					message("18d00001", {
						receivedAt: "2026-12-01T11:00:00+09:00",
						from: "alice@example.com",
						labels: ["DRAFT"],
						headers: [{ name: AGENT_REPLY_HEADER, value: "18c0ffee" }],
					}),
				],
			}),
			drafts: () => ({}),
		});

		await expect(gmail.findReplyDraft(alice, "18c0ff00")).resolves.toBeNull();
	});
});

describe("withoutQuotes", () => {
	it("引用の前の英語の帰属行が折り返されていても除く", () => {
		expect(
			withoutQuotes(
				"Thanks!\n\nOn Tue, Dec 1, 2026 at 10:00 AM Tanaka <\ntanaka@example.com> wrote:\n> Hello\n> there\n",
			),
		).toEqual({ text: "Thanks!", removed: true });
	});

	it("コロンで終わる本文の行は残す", () => {
		expect(withoutQuotes("次の 2 点です:\n- 数量\n- 納期")).toEqual({
			text: "次の 2 点です:\n- 数量\n- 納期",
			removed: false,
		});
	});

	it("Outlook の差出人・送信日時の見出しから後ろを除く", () => {
		expect(
			withoutQuotes(
				"承知しました。\n\n差出人: 田中 <tanaka@example.com>\n送信日時: 2026年12月1日 10:00\n宛先: alice@example.com\n\n元の本文",
			),
		).toEqual({ text: "承知しました。", removed: true });
	});
});

describe("newMailSearch", () => {
	it("条件を括弧に入れ、時刻を秒で付ける", () => {
		expect(newMailSearch("a OR b", 1_700_000_000_999)).toBe(
			"(a OR b) after:1700000000 -in:sent -in:drafts -in:spam -in:trash -in:chats",
		);
	});
});

describe("gmailSearchOf", () => {
	it("差出人・宛先・件名・ラベルを Gmail の検索文にする", () => {
		expect(
			gmailSearchOf({
				from: ["tanaka@example.com", "customer.example.jp"],
				to: ["support@example.com"],
				subject: '見積 "至急"',
				folder: "お客様/重要案件",
			}),
		).toBe(
			'from:(tanaka@example.com OR customer.example.jp) to:(support@example.com) subject:"見積  至急" label:"お客様-重要案件"',
		);
	});

	it("システムのフォルダは Gmail の in: にし、空の条件は空文字にする", () => {
		expect(gmailSearchOf({ to: ["support@example.com"], folder: "受信トレイ" })).toBe(
			"to:(support@example.com) in:inbox",
		);
		expect(gmailSearchOf({})).toBe("");
	});
});
