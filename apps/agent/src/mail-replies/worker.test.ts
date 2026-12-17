import { describe, expect, it, vi } from "vitest";
import { GMAIL_MESSAGES_URL, GMAIL_READONLY_SCOPE } from "../google/gmail";
import {
	GMAIL_COMPOSE_SCOPE,
	GMAIL_DRAFTS_URL,
	GmailDraftsError,
} from "../google/gmail-drafts";
import { GMAIL_THREADS_URL, GmailMailbox } from "../google/gmail-threads";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser, Env } from "../types";
import { MailboxError } from "./errors";
import { mailboxesOver } from "./mailboxes";
import { AGENT_REPLY_HEADER } from "./text";
import { mailboxesFor } from "./worker";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const MESSAGES_PATH = new URL(GMAIL_MESSAGES_URL).pathname;
const THREADS_PATH = new URL(GMAIL_THREADS_URL).pathname;
const DRAFTS_PATH = new URL(GMAIL_DRAFTS_URL).pathname;

const at = (iso: string) => String(Date.parse(iso));

function message(
	id: string,
	options: {
		receivedAt: string;
		from: string;
		labels: string[];
		text?: string;
		headers?: { name: string; value: string }[];
	},
) {
	return {
		id,
		threadId: "t1",
		labelIds: options.labels,
		snippet: "抜粋",
		internalDate: at(options.receivedAt),
		payload: {
			mimeType: "text/plain",
			body: {
				data: Buffer.from(options.text ?? "本文", "utf8").toString("base64url"),
			},
			headers: [
				{ name: "From", value: options.from },
				{ name: "To", value: "alice@example.com" },
				{ name: "Subject", value: "CSV の出力について" },
				...(options.headers ?? []),
			],
		},
	};
}

/**
 * {@link GmailMailbox} over a Gmail API whose thread `t1` holds a customer's question `m1`, alice's reply `m2`, the
 * agent's draft `d-msg` replying to `m1` and `extra` messages, and whose search lists `m1`; alice has linked
 * alice@example.com, Bob has not. `searches` are the `q` of each search.
 */
function adapter(extra: object[] = []) {
	const paths: string[] = [];
	const searches: string[] = [];
	const customer = message("m1", {
		receivedAt: "2026-12-01T10:00:00+09:00",
		from: "鈴木 <suzuki@customer.example>",
		labels: ["INBOX"],
		text: "CSV で書き出せますか？",
	});
	const thread = {
		id: "t1",
		messages: [
			customer,
			message("m2", {
				receivedAt: "2026-12-01T11:00:00+09:00",
				from: "alice@example.com",
				labels: ["SENT"],
				text: "確認します。",
			}),
			message("d-msg", {
				receivedAt: "2026-12-01T12:00:00+09:00",
				from: "alice@example.com",
				labels: ["DRAFT"],
				headers: [{ name: AGENT_REPLY_HEADER, value: "m1" }],
			}),
			...extra,
		],
	};
	const fetcher = vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		paths.push(url.pathname);
		if (url.pathname.startsWith(`${THREADS_PATH}/`)) {
			return Response.json(thread);
		}
		if (url.pathname === MESSAGES_PATH) {
			searches.push(url.searchParams.get("q") ?? "");
			return Response.json({ messages: [{ id: "m1" }] });
		}
		if (url.pathname.startsWith(`${MESSAGES_PATH}/`)) {
			return Response.json(customer);
		}
		if (url.pathname === DRAFTS_PATH) {
			return Response.json({
				drafts: [{ id: "draft-1", message: { id: "d-msg" } }],
			});
		}
		throw new Error(`unexpected request: ${url}`);
	}) as unknown as typeof fetch;
	const links = {
		find: async (user: ChatUser) =>
			user.userId === alice.userId
				? {
						googleEmail: "alice@example.com",
						scopes: `${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`,
					}
				: null,
		accessToken: async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
	};
	return {
		gmail: new GmailMailbox({ links, fetch: fetcher }),
		paths,
		searches,
	};
}

describe("GmailMailbox", () => {
	it("スレッドを下書き抜きで古い順に返し、本人が送ったものに印を付ける", async () => {
		const { gmail } = adapter();
		const thread = await gmail.readThread(alice, "t1");
		expect(thread.id).toBe("t1");
		expect(
			thread.messages.map((each) => [each.id, each.fromMe, each.body]),
		).toEqual([
			["m1", false, "CSV で書き出せますか？"],
			["m2", true, "確認します。"],
		]);
		expect(thread.messages[0]).toMatchObject({
			from: "鈴木 <suzuki@customer.example>",
			subject: "CSV の出力について",
			bodyTruncated: false,
		});
	});

	it("新しいメールは条件を Gmail の検索文にして探す", async () => {
		const { gmail, searches } = adapter();
		const after = Date.parse("2026-12-01T00:00:00+09:00");

		const found = await gmail.newMessages(alice, {
			criteria: { to: ["support@example.com"], subject: "CSV" },
			after,
		});

		expect(found).toEqual({
			messages: [
				{
					id: "m1",
					threadId: "t1",
					receivedAt: Date.parse("2026-12-01T10:00:00+09:00"),
				},
			],
			more: false,
		});
		expect(searches[0]).toBe(
			`(to:(support@example.com) subject:"CSV") after:${after / 1000} -in:sent -in:drafts -in:spam -in:trash -in:chats`,
		);
		await expect(
			gmail.newMessages(alice, { criteria: {}, after }),
		).rejects.toBeInstanceOf(RangeError);
	});

	it("find は条件・語・日数を合わせて探し、件名・差出人・本文を返す", async () => {
		const { gmail, searches } = adapter();

		const found = await gmail.find(alice, {
			criteria: { from: ["customer.example"] },
			words: "CSV",
			days: 7,
		});

		expect(searches).toEqual(["from:(customer.example) CSV newer_than:7d"]);
		expect(found).toEqual([
			{
				id: "m1",
				threadId: "t1",
				subject: "CSV の出力について",
				from: "鈴木 <suzuki@customer.example>",
				receivedAt: Date.parse("2026-12-01T10:00:00+09:00"),
				body: "CSV で書き出せますか？",
				bodyTruncated: false,
			},
		]);
		await expect(
			gmail.find(alice, { criteria: {}, words: " ", days: null }),
		).rejects.toBeInstanceOf(RangeError);
		await expect(
			gmail.find(alice, { criteria: {}, words: "CSV", days: 0 }),
		).rejects.toBeInstanceOf(RangeError);
	});

	it("agent が保存した下書きは、そのメールへの返信のときだけ見つけたとする", async () => {
		const { gmail } = adapter();
		await expect(
			gmail.findReplyDraft(alice, { messageId: "m1" }),
		).resolves.toEqual({
			id: "draft-1",
			url: "https://mail.google.com/mail/?authuser=alice%40example.com#drafts?compose=d-msg",
		});
		await expect(
			gmail.findReplyDraft(alice, { messageId: "m2" }),
		).resolves.toBeNull();
	});

	it("メールのリンクは連携したアカウントで開き、連携の無い人には notLinked の MailboxError で断る", async () => {
		const { gmail, paths } = adapter();
		await expect(gmail.messageUrl(alice, "m1")).resolves.toBe(
			"https://mail.google.com/mail/?authuser=alice%40example.com#all/m1",
		);
		const refused = gmail.messageUrl(bob, "m1");
		await expect(refused).rejects.toBeInstanceOf(GmailDraftsError);
		await expect(refused).rejects.toBeInstanceOf(MailboxError);
		await expect(refused).rejects.toMatchObject({ kind: "notLinked" });
		expect(paths).toEqual([]);
	});
});

describe("mailboxesOver", () => {
	it("渡した接続先はそのメールボックスを返し、無い接続先は notLinked で断る", async () => {
		const { gmail } = adapter();
		const mailboxes = mailboxesOver({ gmail });

		expect(mailboxes("gmail")).toBe(gmail);
		const refused = mailboxes("imap").readThread(alice, "t1");
		await expect(refused).rejects.toBeInstanceOf(MailboxError);
		await expect(refused).rejects.toMatchObject({ kind: "notLinked" });
		await expect(
			mailboxes("outlook").messageUrl(alice, "m1"),
		).rejects.toMatchObject({ kind: "notLinked" });
	});
});

describe("mailboxesFor", () => {
	it("Microsoft の秘密が無いデプロイでは Outlook を、IMAP の接続が無ければ IMAP を、notLinked で断り外へ出ない", async () => {
		const { db } = fakeD1();
		const fetcher = vi.fn(async () => {
			throw new Error("nothing is fetched");
		}) as unknown as typeof fetch;
		const mailboxes = mailboxesFor({ DB: db } as unknown as Env, {
			fetch: fetcher,
		});

		await expect(
			mailboxes("outlook").readThread(alice, "AAMkAD"),
		).rejects.toMatchObject({ kind: "notLinked" });
		await expect(
			mailboxes("imap").readThread(alice, "PGFAZXhhbXBsZS5jb20-"),
		).rejects.toMatchObject({ kind: "notLinked" });
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("秘密がそろっていても、連携していない人の Outlook と IMAP は notLinked で断る", async () => {
		const { db } = fakeD1();
		const key = Buffer.alloc(32, 3).toString("base64");
		const env = {
			DB: db,
			MICROSOFT_MAIL_CLIENT_ID: "client",
			MICROSOFT_MAIL_CLIENT_SECRET: "secret",
			MICROSOFT_TOKEN_KEY: key,
			IMAP_TOKEN_KEY: key,
		} as unknown as Env;
		const connect = vi.fn(() => {
			throw new Error("nothing is connected");
		});
		const mailboxes = mailboxesFor(env, { imapConnect: connect });

		await expect(
			mailboxes("outlook").find(alice, {
				criteria: {},
				words: "CSV",
				days: null,
			}),
		).rejects.toMatchObject({ kind: "notLinked" });
		await expect(
			mailboxes("imap").find(alice, { criteria: {}, words: "CSV", days: null }),
		).rejects.toMatchObject({ kind: "notLinked" });
		expect(connect).not.toHaveBeenCalled();
	});

	it("MICROSOFT_TOKEN_KEY と IMAP_TOKEN_KEY が壊れていれば failed で断る", async () => {
		const { db } = fakeD1();
		const env = {
			DB: db,
			MICROSOFT_MAIL_CLIENT_ID: "client",
			MICROSOFT_MAIL_CLIENT_SECRET: "secret",
			MICROSOFT_TOKEN_KEY: "short",
			IMAP_TOKEN_KEY: "short",
		} as unknown as Env;
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const mailboxes = mailboxesFor(env, {
			imapConnect: () => {
				throw new Error("nothing is connected");
			},
		});

		await expect(
			mailboxes("outlook").messageUrl(alice, "AAMkAD"),
		).rejects.toMatchObject({ kind: "failed" });
		await expect(
			mailboxes("imap").readThread(alice, "PGFAZXhhbXBsZS5jb20-"),
		).rejects.toMatchObject({ kind: "failed" });
		errors.mockRestore();
	});
});
