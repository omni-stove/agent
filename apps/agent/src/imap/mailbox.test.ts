import { describe, expect, it } from "vitest";
import { MailboxError } from "../mail-replies/errors";
import { AGENT_REPLY_HEADER } from "../mail-replies/text";
import type { ChatUser } from "../types";
import {
	type FakeFolder,
	type FakeMessage,
	fakeImapServer,
} from "./fake-server.test-helper";
import {
	type ImapAccount,
	ImapMailbox,
	imapMessageId,
	imapMessageRef,
} from "./mailbox";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

const account: ImapAccount = {
	host: "imap.example.com",
	port: 993,
	username: "alice@example.com",
	password: "secret",
	draftsFolder: null,
};

const NOW = Date.UTC(2026, 11, 17, 3, 0, 0);

const idOf = (messageId: string) =>
	imapMessageId({ kind: "header", messageId });

const Q1 = idOf("<q1@customer.example>");
const Q2 = idOf("<q2@customer.example>");

/** The id of the message without `Message-ID` in the inbox of {@link mailboxServer}. */
const NO_ID = imapMessageId({
	kind: "uid",
	folder: "INBOX",
	uidValidity: 100,
	uid: 5,
});

/** A message of `headers` and `body`, CRLF line ends. */
function mail(
	uid: number,
	headers: Record<string, string>,
	body: string,
	options: { flags?: string[]; internalDate?: string } = {},
): FakeMessage {
	const head = Object.entries(headers)
		.map(([name, value]) => `${name}: ${value}`)
		.join("\r\n");
	return {
		uid,
		raw: `${head}\r\n\r\n${body.replace(/\r?\n/g, "\r\n")}`,
		flags: options.flags ?? [],
		internalDate: options.internalDate ?? "17-Dec-2026 11:00:00 +0900",
	};
}

/**
 * Encodes hiragana and `、。` as ISO-2022-JP (JIS X 0208 rows 1 and 4), the only characters the tests write in it.
 */
function jis(text: string): number[] {
	const bytes = [0x1b, 0x24, 0x42];
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (code >= 0x3041 && code <= 0x3093) {
			bytes.push(0x24, 0x21 + code - 0x3041);
		} else if (char === "、") {
			bytes.push(0x21, 0x22);
		} else if (char === "。") {
			bytes.push(0x21, 0x23);
		} else {
			throw new Error(`not written here: ${char}`);
		}
	}
	bytes.push(0x1b, 0x28, 0x42);
	return bytes;
}

function base64(bytes: number[] | Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

/**
 * A server without SPECIAL-USE, whose folders are under `INBOX.`: a question (q1), Alice's reply to it in the sent
 * folder (r1), and a follow-up (q2) quoting the reply; an old message, Alice's own mail, and a message without
 * `Message-ID` in the inbox; and empty drafts.
 */
function mailboxServer(options: { password?: string; silent?: boolean } = {}) {
	const inbox: FakeFolder = {
		path: "INBOX",
		flags: [],
		uidValidity: 100,
		messages: [
			mail(
				1,
				{
					From: "Old <old@customer.example>",
					To: "alice@example.com",
					Subject: "old",
					"Message-ID": "<old@customer.example>",
				},
				"old",
				{ internalDate: "01-Dec-2026 09:00:00 +0900" },
			),
			mail(
				2,
				{
					From: "Tanaka <tanaka@customer.example>",
					To: "Alice <alice@example.com>",
					Subject: "Question about plans",
					"Message-ID": "<q1@customer.example>",
				},
				"Which plan includes SSO?",
				{ internalDate: "17-Dec-2026 09:00:00 +0900" },
			),
			mail(
				3,
				{
					From: "Tanaka <tanaka@customer.example>",
					To: "alice@example.com",
					Subject: "Re: Question about plans",
					"Message-ID": "<q2@customer.example>",
					"In-Reply-To": "<r1@example.com>",
					References: "<q1@customer.example> <r1@example.com>",
				},
				[
					"Thanks. And the price?",
					"",
					"On Wed, Dec 17, 2026 at 10:00 Alice <alice@example.com> wrote:",
					"> The Business plan.",
				].join("\n"),
				{ internalDate: "17-Dec-2026 11:00:00 +0900" },
			),
			mail(
				4,
				{
					From: "alice@example.com",
					To: "team@customer.example",
					Subject: "From me",
					"Message-ID": "<self@example.com>",
				},
				"mine",
				{ internalDate: "17-Dec-2026 11:30:00 +0900" },
			),
			mail(
				5,
				{
					From: "tanaka@customer.example",
					To: "alice@example.com",
					Subject: "No id",
				},
				"a message without Message-ID",
				{ internalDate: "17-Dec-2026 11:40:00 +0900" },
			),
		],
	};
	const sent: FakeFolder = {
		path: "INBOX.Sent",
		flags: [],
		uidValidity: 200,
		messages: [
			mail(
				1,
				{
					From: "Alice <alice@example.com>",
					To: "tanaka@customer.example",
					Subject: "Re: Question about plans",
					"Message-ID": "<r1@example.com>",
					"In-Reply-To": "<q1@customer.example>",
					References: "<q1@customer.example>",
				},
				"The Business plan.",
				{ internalDate: "17-Dec-2026 10:00:00 +0900" },
			),
		],
	};
	const drafts: FakeFolder = {
		path: "INBOX.Drafts",
		flags: [],
		uidValidity: 300,
		messages: [],
	};
	const server = fakeImapServer({
		capabilities: ["IMAP4rev1", "AUTH=PLAIN", "SASL-IR", "UIDPLUS"],
		delimiter: ".",
		folders: [inbox, sent, drafts],
		password: options.password,
		silent: options.silent,
	});
	const mailbox = new ImapMailbox({
		accounts: async (user) => (user.userId === alice.userId ? account : null),
		connect: server.connect,
		timeoutMs: 50,
		now: () => NOW,
	});
	return { server, mailbox, inbox, drafts };
}

function searched(commands: string[], pattern: RegExp): boolean {
	return commands.some((command) => pattern.test(command));
}

describe("imapMessageId", () => {
	it("Message-ID からもフォルダ・UIDVALIDITY・UID からも作れ、元に戻せる", () => {
		const header = {
			kind: "header",
			messageId: "<a+b/c@example.com>",
		} as const;
		expect(imapMessageId(header)).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(imapMessageRef(imapMessageId(header))).toEqual(header);
		const uid = {
			kind: "uid",
			folder: "受信/箱",
			uidValidity: 3,
			uid: 9,
		} as const;
		expect(imapMessageRef(imapMessageId(uid))).toEqual(uid);
		expect(imapMessageRef("not base64url!")).toBeNull();
		expect(imapMessageRef(btoa("plain text"))).toBeNull();
	});
});

describe("ImapMailbox", () => {
	it("References の最初の ID でスレッドを組み立て、受信トレイと送信済みから集める", async () => {
		const { mailbox } = mailboxServer();
		const thread = await mailbox.readThread(alice, Q1);
		expect(thread.id).toBe(Q1);
		expect(
			thread.messages.map(({ id, fromMe, body }) => ({ id, fromMe, body })),
		).toEqual([
			{ id: Q1, fromMe: false, body: "Which plan includes SSO?" },
			{
				id: idOf("<r1@example.com>"),
				fromMe: true,
				body: "The Business plan.",
			},
			{ id: Q2, fromMe: false, body: "Thanks. And the price?" },
		]);
		expect(thread.messages[0]).toMatchObject({
			from: '"Tanaka" <tanaka@customer.example>',
			to: '"Alice" <alice@example.com>',
			subject: "Question about plans",
			receivedAt: Date.UTC(2026, 11, 17, 0, 0, 0),
		});
	});

	it("Message-ID の無いメールは、フォルダと UID の ID でそれだけのスレッドになる", async () => {
		const { mailbox } = mailboxServer();
		const thread = await mailbox.readThread(alice, NO_ID);
		expect(thread.messages.map((message) => message.id)).toEqual([NO_ID]);

		const rebuilt = imapMessageId({
			kind: "uid",
			folder: "INBOX",
			uidValidity: 101,
			uid: 5,
		});
		await expect(mailbox.readThread(alice, rebuilt)).rejects.toMatchObject({
			kind: "messageNotFound",
		});
	});

	it("encoded-word の日本語の件名と ISO-2022-JP の本文を読む", async () => {
		const { mailbox, inbox } = mailboxServer();
		const name = base64(new TextEncoder().encode("佐藤"));
		const header = [
			`From: =?UTF-8?B?${name}?= <sato@customer.example>`,
			"To: alice@example.com",
			`Subject: =?ISO-2022-JP?B?${base64(jis("みつもりのおねがい"))}?=`,
			"Message-ID: <jp@customer.example>",
			"MIME-Version: 1.0",
			"Content-Type: text/plain; charset=ISO-2022-JP",
			"Content-Transfer-Encoding: 7bit",
			"",
			"",
		].join("\r\n");
		inbox.messages.push({
			uid: 6,
			raw: new Uint8Array([
				...new TextEncoder().encode(header),
				...jis("おせわになっております。"),
				0x0d,
				0x0a,
			]),
			flags: [],
			internalDate: "17-Dec-2026 11:50:00 +0900",
		});
		const found = await mailbox.find(alice, {
			criteria: { from: ["sato@customer.example"] },
			words: "",
			days: null,
		});
		expect(found).toEqual([
			{
				id: idOf("<jp@customer.example>"),
				threadId: idOf("<jp@customer.example>"),
				subject: "みつもりのおねがい",
				from: '"佐藤" <sato@customer.example>',
				receivedAt: Date.UTC(2026, 11, 17, 2, 50, 0),
				body: "おせわになっております。",
				bodyTruncated: false,
			},
		]);
	});

	it("newMessages は条件と受信日時で絞り、自分が出したものと下書きを除く", async () => {
		const { mailbox, inbox, server } = mailboxServer();
		inbox.messages.push(
			mail(
				7,
				{
					From: "tanaka@customer.example",
					To: "alice@example.com",
					Subject: "draft-like",
					"Message-ID": "<d@customer.example>",
				},
				"x",
				{ flags: ["\\Draft"] },
			),
		);
		const found = await mailbox.newMessages(alice, {
			criteria: { from: ["customer.example", "example.com"] },
			after: Date.UTC(2026, 11, 17, 0, 30, 0),
		});
		expect(found).toEqual({
			messages: [
				{
					id: Q2,
					threadId: Q1,
					receivedAt: Date.UTC(2026, 11, 17, 2, 0, 0),
				},
				{
					id: NO_ID,
					threadId: NO_ID,
					receivedAt: Date.UTC(2026, 11, 17, 2, 40, 0),
				},
			],
			more: false,
		});
		expect(
			searched(server.commands, /SINCE 16-Dec-2026 UNDELETED UNDRAFT OR/),
		).toBe(true);
		expect(searched(server.commands, /BODY\.PEEK\[HEADER\]/)).toBe(true);
	});

	it("newMessages は folder のフォルダを見て、下書きのフォルダや無いフォルダからは返さない", async () => {
		const { mailbox } = mailboxServer();
		const none = { messages: [], more: false };
		await expect(
			mailbox.newMessages(alice, { criteria: { folder: "Sent" }, after: 0 }),
		).resolves.toEqual(none);
		await expect(
			mailbox.newMessages(alice, { criteria: { folder: "下書き" }, after: 0 }),
		).resolves.toEqual(none);
		await expect(
			mailbox.newMessages(alice, {
				criteria: { folder: "サポート" },
				after: 0,
			}),
		).resolves.toEqual(none);
		await expect(
			mailbox.newMessages(alice, { criteria: {}, after: 0 }),
		).rejects.toThrow(RangeError);
	});

	it("find は TEXT・FROM・SUBJECT で探し、新しい順に返す", async () => {
		const { mailbox, server } = mailboxServer();
		const found = await mailbox.find(alice, {
			criteria: { subject: "plans" },
			words: "price",
			days: 7,
		});
		expect(found.map((message) => message.id)).toEqual([Q2]);
		expect(
			searched(
				server.commands,
				/SUBJECT "plans" TEXT "price" SINCE 9-Dec-2026/,
			),
		).toBe(true);
		await expect(
			mailbox.find(alice, { criteria: {}, words: " ", days: null }),
		).rejects.toThrow(RangeError);
	});

	it("APPEND した下書きを X-Agent-Reply-To で見つけ直す（SPECIAL-USE の無いサーバー）", async () => {
		const { mailbox, drafts } = mailboxServer();
		await expect(
			mailbox.findReplyDraft(alice, { messageId: Q2 }),
		).resolves.toBeNull();

		const saved = await mailbox.saveReplyDraft(alice, {
			messageId: Q2,
			body: "The price is on the pricing page.",
		});
		expect(saved.url).toBe(
			"imap://imap.example.com/INBOX.Drafts;UIDVALIDITY=300/;UID=1",
		);
		expect(imapMessageRef(saved.id)).toMatchObject({ kind: "header" });

		const [draft] = drafts.messages;
		expect(draft.flags).toEqual(["\\Seen", "\\Draft"]);
		const lines = String(draft.raw).split("\r\n");
		expect(lines).toEqual(
			expect.arrayContaining([
				"From: alice@example.com",
				`Date: ${new Date(NOW).toUTCString().replace("GMT", "+0000")}`,
				'To: "Tanaka" <tanaka@customer.example>',
				"Subject: Re: Question about plans",
				"In-Reply-To: <q2@customer.example>",
				[
					"References:",
					"<q1@customer.example>",
					"<r1@example.com>",
					"<q2@customer.example>",
				].join(" "),
				`${AGENT_REPLY_HEADER}: ${Q2}`,
			]),
		);

		await expect(
			mailbox.findReplyDraft(alice, { messageId: Q2 }),
		).resolves.toEqual(saved);
		await expect(
			mailbox.findReplyDraft(alice, { messageId: Q1 }),
		).resolves.toBeNull();

		const thread = await mailbox.readThread(alice, Q1);
		expect(thread.messages).toHaveLength(3);
	});

	it("返信先が無ければ messageNotFound、下書きを置けなければ failed にする", async () => {
		const { mailbox } = mailboxServer();
		await expect(
			mailbox.saveReplyDraft(alice, { messageId: idOf("<gone@x>"), body: "x" }),
		).rejects.toMatchObject({ kind: "messageNotFound" });

		const { server } = mailboxServer();
		const elsewhere = new ImapMailbox({
			accounts: async () => ({ ...account, draftsFolder: "Brouillons" }),
			connect: server.connect,
		});
		const error = await elsewhere
			.saveReplyDraft(alice, { messageId: Q1, body: "x" })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(MailboxError);
		expect(error).toMatchObject({ kind: "failed" });
	});

	it("認証の失敗は unauthorized、タイムアウトは unreachable にする", async () => {
		const refused = mailboxServer({ password: "changed" });
		await expect(refused.mailbox.readThread(alice, Q1)).rejects.toMatchObject({
			name: "MailboxError",
			kind: "unauthorized",
		});

		const silent = mailboxServer({ silent: true });
		await expect(silent.mailbox.readThread(alice, Q1)).rejects.toMatchObject({
			name: "MailboxError",
			kind: "unreachable",
		});
	});

	it("アカウントが無ければ、つながずに notLinked にする", async () => {
		const { mailbox, server } = mailboxServer();
		await expect(mailbox.readThread(bob, Q1)).rejects.toMatchObject({
			kind: "notLinked",
		});
		expect(server.connections).toBe(0);
	});

	it("1 回の処理で接続は 1 つにし、messageUrl は null を返す", async () => {
		const { mailbox, server } = mailboxServer();
		await mailbox.saveReplyDraft(alice, { messageId: Q2, body: "x" });
		expect(server.connections).toBe(1);
		await expect(mailbox.messageUrl()).resolves.toBeNull();
	});
});
