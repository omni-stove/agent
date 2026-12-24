import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../../channels/resolver";
import { fakeD1 } from "../../d1.test-helper";
import { GMAIL_READONLY_SCOPE } from "../../google/gmail";
import {
	GMAIL_COMPOSE_SCOPE,
	GmailDraftsError,
} from "../../google/gmail-drafts";
import { MailboxError } from "../../mail-replies/errors";
import { D1MailAccounts } from "../../mail-replies/mailboxes";
import type {
	MailJob,
	MailProvider,
	MailReplyStartOutcome,
	MailSearchResult,
	MailThread,
	NewMailJob,
	SavedMailDraft,
} from "../../mail-replies/types";
import type {
	ChatUser,
	RegisteredUser,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { toolErrorMessage } from "../errors";
import {
	type AnswerMailOutput,
	type ConnectMailOutput,
	type DisconnectMailOutput,
	type DraftMailReplyOutput,
	type FindMailOutput,
	type MailAnswerDeps,
	type MailboxChoiceOutput,
	type MailInput,
	type MailToolDeps,
	mailTool,
} from "./mail";

const REPO = "acme/app" as RepoName;
const CHANNEL: ChatChannel = { platform: "slack", channelId: "C1" };

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const stranger: ChatUser = { platform: "slack", userId: "U0NOBODY" };

const GMAIL = `openid email ${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`;
const OUTLOOK = "User.Read Mail.ReadWrite offline_access";

const MICROSOFT_LINK = "https://agent.example.com/oauth/microsoft/start";
const IMAP_LINK = "https://agent.example.com/imap/form";

const SENDER = "田中 太郎 <tanaka@example.com>";
const BODY = "社外秘：見積額は 1,234,000 円です。";
const RECEIVED = Date.parse("2026-12-08T01:00:00Z");

const found: MailSearchResult[] = [
	{
		id: "m2",
		threadId: "t2",
		subject: "見積の件",
		from: SENDER,
		receivedAt: RECEIVED,
		body: BODY,
		bodyTruncated: false,
	},
];

const thread: MailThread = {
	id: "t2",
	messages: [
		{
			id: "m2",
			from: SENDER,
			to: "alice@example.com",
			cc: "",
			subject: "見積の件",
			receivedAt: RECEIVED,
			fromMe: false,
			body: BODY,
			bodyTruncated: false,
		},
	],
};

const saved: SavedMailDraft = {
	id: "d1",
	url: "https://outlook.office.com/mail/drafts/id/d1",
};

const registered: RegisteredUser = {
	...alice,
	githubLogin: "alice-gh",
	registeredBy: alice,
	createdAt: 0,
};

const users = {
	find: async (user: ChatUser) =>
		user.userId === alice.userId ? registered : null,
} as unknown as UserRegistry;

const started = async (input: NewMailJob): Promise<MailReplyStartOutcome> => ({
	status: "started",
	job: { ...input, id: 1, status: "received" } as unknown as MailJob,
});

let sqlite: DatabaseSync;
let accounts: D1MailAccounts;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	accounts = new D1MailAccounts(d1.db);
	sqlite
		.prepare(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', ?, 'alice-gh', 0)",
		)
		.run(alice.userId);
});

/** Records Alice's Microsoft link with `scopes`, as the Outlook connection would. */
function linkOutlook(scopes = OUTLOOK) {
	sqlite
		.prepare(
			`INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token,
				access_expires_at, scopes, created_at, updated_at)
			VALUES ('slack', ?, 'alice@example.onmicrosoft.com', 'tenant', 'refresh', 'access', 0, ?, 0, 0)`,
		)
		.run(alice.userId, scopes);
}

/** Records Alice's IMAP mailbox, as the IMAP form would. */
function registerImap() {
	sqlite
		.prepare(
			`INSERT INTO imap_accounts (platform, user_id, host, port, username, password, created_at, updated_at)
			VALUES ('slack', ?, 'imap.example.com', 993, 'alice', 'sealed', 0, 0)`,
		)
		.run(alice.userId);
}

function count(table: "microsoft_links" | "imap_accounts") {
	return sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n;
}

const context = (locale: "ja" | "en" = "ja", user: ChatUser = alice) =>
	({
		threadId: "slack:C1:1.0",
		user,
		userName: "Alice",
		locale,
		timeZone: "Asia/Tokyo",
	}) as unknown as ToolContext;

/**
 * `mail` over D1's Outlook and IMAP links and fakes: Alice's Google link has the scopes `gmail` (no link when `null`),
 * every mailbox finds {@link found}, reads {@link thread} and saves {@link saved}, and every provider's link is made.
 */
function setup(
	options: {
		gmail?: string | null;
		answer?: Partial<MailAnswerDeps>;
		connect?: Partial<MailToolDeps["connect"]>;
	} = {},
) {
	const gmailScopes = options.gmail === undefined ? GMAIL : options.gmail;
	const find = vi.fn(async () => found);
	const saveReplyDraft = vi.fn(async () => saved);
	const readThread = vi.fn(async () => thread);
	const mailboxes = vi.fn((_provider: MailProvider) => ({
		find,
		saveReplyDraft,
		readThread,
	}));
	const google = {
		find: vi.fn(async (user: ChatUser) => {
			if (user.userId !== alice.userId || gmailScopes === null) {
				return null;
			}
			return { googleEmail: "alice@example.com", scopes: gmailScopes };
		}),
	};
	const connect = {
		outlook: vi.fn(async () => MICROSOFT_LINK),
		imap: vi.fn(async () => IMAP_LINK),
		...options.connect,
	};
	const answer = {
		starter: { start: vi.fn(started) },
		jobs: { openJobFor: vi.fn(async (): Promise<MailJob | null> => null) },
		repo: REPO,
		channel: CHANNEL,
		...options.answer,
	};
	const tool = mailTool({
		mailboxes,
		links: { google, accounts },
		connect,
		users,
		answer,
	});
	return {
		tool,
		mailboxes,
		find,
		saveReplyDraft,
		readThread,
		connect,
		answer,
		run: (input: MailInput, given: ToolContext = context()) =>
			tool.run(input, given),
	};
}

/** Runs `run` and returns the refusal as the thread is told it. */
async function refusal(run: Promise<unknown>) {
	return toolErrorMessage(await run.then(() => null).catch((e) => e), "ja");
}

describe("mail: メールボックスの選び方", () => {
	it("使えるメールボックスが 1 つなら、mailbox を指定しなくてもそれで探す", async () => {
		const { mailboxes, find, run } = setup({ gmail: null });
		linkOutlook();

		const output = (await run({
			operation: "find",
			from: ["Tanaka@Example.com"],
			subject: "見積",
			text: " invoice ",
			days: 7,
		})) as FindMailOutput;

		expect(mailboxes).toHaveBeenCalledWith("outlook");
		expect(find).toHaveBeenCalledWith(alice, {
			criteria: { from: ["tanaka@example.com"], subject: "見積" },
			words: "invoice",
			days: 7,
		});
		expect(output).toEqual({
			reply: "メールが 1 件見つかりました\n1. 見積の件",
			mailbox: "outlook",
			messages: [
				{
					id: "m2",
					thread_id: "t2",
					subject: "見積の件",
					from: SENDER,
					date: "2026-12-08 10:00",
					body: BODY,
					body_truncated: false,
				},
			],
		});
	});

	it("2 つあって指定が無ければ、メールボックスを使わずにどれを使うか聞き返す", async () => {
		const { mailboxes, run } = setup();
		linkOutlook();

		const output = await run({ operation: "find", subject: "見積" });

		expect(output).toEqual({
			reply:
				"使えるメールボックスが 2 つあります（Gmail・Outlook）。どれを使うか教えてください",
			status: "choose_mailbox",
			mailboxes: ["gmail", "outlook"],
		});
		const en = (await run(
			{ operation: "draft_reply", message_id: "m2", body: "OK" },
			context("en"),
		)) as MailboxChoiceOutput;
		expect(en.reply).toBe(
			"You have 2 mailboxes you can use (Gmail, Outlook). Which one should I use?",
		);
		expect(mailboxes).not.toHaveBeenCalled();
	});

	it("2 つあっても mailbox を指定すれば、そのメールボックスを使う", async () => {
		const { mailboxes, saveReplyDraft, run } = setup();
		registerImap();

		const output = (await run({
			operation: "draft_reply",
			mailbox: "imap",
			message_id: " m2 ",
			body: "来週で大丈夫です。",
		})) as DraftMailReplyOutput;

		expect(mailboxes).toHaveBeenCalledWith("imap");
		expect(saveReplyDraft).toHaveBeenCalledWith(alice, {
			messageId: "m2",
			body: "来週で大丈夫です。",
		});
		expect(output).toEqual({
			reply: `返信をメールボックスの下書きフォルダに保存しました（まだ送っていません）。確かめてから送ってください\n${saved.url}`,
			mailbox: "imap",
			url: saved.url,
		});
	});

	it("1 つも無ければ、メールボックスを使わずに connect の案内を返す", async () => {
		const { mailboxes, run } = setup({ gmail: null });

		const output = await run({ operation: "find", subject: "見積" });

		expect(output).toEqual({
			reply: expect.stringContaining(
				"「Google と連携して」・「Outlook と連携して」・「IMAP のメールと連携して」",
			),
			status: "no_mailbox",
			mailboxes: [],
		});
		expect(mailboxes).not.toHaveBeenCalled();
	});

	it("Gmail を読めない Google の連携は、使えるメールボックスに数えない", async () => {
		const { run } = setup({ gmail: "openid email" });

		const output = await run({ operation: "find", subject: "見積" });

		expect(output).toMatchObject({ status: "no_mailbox" });
	});

	it("連携していないメールボックスを指定すると、その連携の案内と使えるものを返す", async () => {
		const { mailboxes, run } = setup();

		const output = await run({
			operation: "find",
			mailbox: "outlook",
			subject: "見積",
		});

		expect(output).toEqual({
			reply:
				"Outlook とはまだ連携していません。「Outlook と連携して」と頼んで連携してください（いま使えるのは Gmail です）",
			status: "not_linked",
			mailboxes: ["gmail"],
		});
		expect(mailboxes).not.toHaveBeenCalled();
	});

	it("知らない mailbox は直すよう返す", async () => {
		const { run } = setup();

		const refused = await refusal(
			run({ operation: "find", mailbox: "yahoo", subject: "見積" }),
		);

		expect(refused).toEqual({
			message:
				'mailbox は gmail・outlook・imap のどれかで指定してください: "yahoo"',
			expected: true,
			final: false,
		});
	});
});

describe("mail: find", () => {
	it("条件の無い検索、アドレスでない差出人、範囲外の日数は直すよう返す", async () => {
		const { find, run } = setup();

		const empty = await refusal(run({ operation: "find" }));
		const sender = await refusal(run({ operation: "find", from: ["田中"] }));
		const days = await refusal(run({ operation: "find", text: "x", days: 0 }));

		expect(empty).toMatchObject({
			message: expect.stringContaining("探す条件がありません"),
			final: false,
		});
		expect(sender).toMatchObject({
			message: expect.stringContaining("メールアドレスでもドメインでも"),
		});
		expect(days).toMatchObject({
			message: expect.stringContaining("days は 1 から"),
		});
		expect(find).not.toHaveBeenCalled();
	});

	it("メールボックスが断ったら、その接続先の理由で返す", async () => {
		const { find, run } = setup({ gmail: null });
		linkOutlook();
		find.mockRejectedValueOnce(new MailboxError("unauthorized", "401"));

		const refused = await refusal(run({ operation: "find", subject: "見積" }));

		expect(refused).toMatchObject({
			message: expect.stringContaining("Microsoft の認証が通りませんでした"),
			final: true,
		});
	});

	it("Gmail の失敗は、gmail ツールと同じ理由で返す", async () => {
		const { saveReplyDraft, run } = setup();
		saveReplyDraft.mockRejectedValueOnce(
			new GmailDraftsError("composeScopeMissing", "no compose"),
		);

		const refused = await refusal(
			run({ operation: "draft_reply", message_id: "m2", body: "OK" }),
		);

		expect(refused).toMatchObject({
			message: expect.stringContaining("Gmail に下書きを作る権限がありません"),
			final: true,
		});
	});
});

describe("mail: answer", () => {
	const input: MailInput = {
		operation: "answer",
		message_id: "m2",
		thread_id: "t2",
	};

	it("選んだメールボックスのスレッドでメールを確かめ、その接続先で流れを始める", async () => {
		const { answer, readThread, run } = setup({ gmail: null });
		linkOutlook();

		const output = (await run(input)) as AnswerMailOutput;

		expect(readThread).toHaveBeenCalledWith(alice, "t2");
		expect(answer.starter.start).toHaveBeenCalledWith({
			watchId: null,
			requester: { ...alice, githubLogin: "alice-gh" },
			provider: "outlook",
			messageId: "m2",
			mailThreadId: "t2",
			repo: REPO,
			channel: CHANNEL,
			threadId: "slack:C1:1.0",
			locale: "ja",
		});
		expect(output).toEqual({
			status: "started",
			mailbox: "outlook",
			reply: expect.stringContaining("返信を Outlook の下書きに保存します"),
		});
	});

	it("同じメールが進んでいる間は 2 つ目を始めない", async () => {
		const openJobFor = vi.fn(
			async () => ({ id: 1, status: "investigating" }) as MailJob,
		);
		const { answer, readThread, run } = setup({
			answer: { jobs: { openJobFor } },
		});

		const output = (await run(input)) as AnswerMailOutput;

		expect(output.status).toBe("in_progress");
		expect(openJobFor).toHaveBeenCalledWith({
			requester: { ...alice, githubLogin: "alice-gh" },
			provider: "gmail",
			messageId: "m2",
		});
		expect(readThread).not.toHaveBeenCalled();
		expect(answer.starter.start).not.toHaveBeenCalled();
	});

	it("下書きを作れない連携では、スレッドを読まずに断る", async () => {
		const { answer, readThread, run } = setup({ gmail: null });
		linkOutlook("User.Read Mail.Read");

		const refused = await refusal(run(input));

		expect(refused).toMatchObject({
			message: expect.stringContaining(
				"Outlook に下書きを作る権限がありません",
			),
			final: true,
		});
		expect(readThread).not.toHaveBeenCalled();
		expect(answer.starter.start).not.toHaveBeenCalled();
	});

	it("スレッドに無いメール、thread_id の無い入力、GitHub と連携していない人は始めない", async () => {
		const { answer, run } = setup();

		const missing = await refusal(run({ ...input, message_id: "m9" }));
		const noThread = await refusal(run({ ...input, thread_id: undefined }));
		const unregistered = await refusal(run(input, context("ja", stranger)));

		expect(missing).toMatchObject({
			message: expect.stringContaining("返信するメールが見つかりませんでした"),
			final: false,
		});
		expect(noThread).toMatchObject({
			message: expect.stringContaining("thread_id"),
		});
		expect(unregistered).toMatchObject({
			message: expect.stringContaining("GitHub との連携が要ります"),
			final: true,
		});
		expect(answer.starter.start).not.toHaveBeenCalled();
	});

	it("始める口を渡さないと、answer を知らない operation として断る", async () => {
		const tool = mailTool({
			mailboxes: vi.fn(),
			links: { google: { find: vi.fn() }, accounts },
			connect: { outlook: vi.fn(), imap: vi.fn() },
			users,
		});
		const properties = tool.inputSchema.properties as Record<
			string,
			{ enum?: string[] }
		>;

		expect(properties.operation?.enum).toEqual([
			"find",
			"draft_reply",
			"connect",
			"disconnect",
		]);
		expect(properties.thread_id).toBeUndefined();
		await expect(tool.run(input, context())).rejects.toThrow(
			'operation は find・draft_reply・connect・disconnect のどれかで指定してください: "answer"',
		);
	});
});

describe("mail: connect", () => {
	it("接続先ごとの連携のリンクを、頼んだ人にだけ見せる", async () => {
		const { connect, mailboxes, run } = setup({ gmail: null });
		const cases = [
			["outlook", MICROSOFT_LINK, "Outlook と連携するには"],
			["imap", IMAP_LINK, "IMAP のメールボックスを登録するには"],
		] as const;

		for (const [provider, url, lead] of cases) {
			const output = (await run({
				operation: "connect",
				provider,
			})) as ConnectMailOutput;

			expect(connect[provider]).toHaveBeenCalledWith(
				{ ...alice, name: "Alice" },
				"ja",
			);
			expect(output.ephemeral).toContain(lead);
			expect(output.ephemeral).toContain(url);
			expect(output.reply).toBe("リンクをあなたにだけ送りました");
		}
		expect(mailboxes).not.toHaveBeenCalled();
	});

	it("GitHub と連携していない人にも、どの接続先のリンクも作る", async () => {
		const { connect, run } = setup();
		const asStranger = context("ja", stranger);

		for (const provider of ["outlook", "imap"] as const) {
			await run({ operation: "connect", provider }, asStranger);
			expect(connect[provider]).toHaveBeenCalledTimes(1);
		}
	});

	it("連携を設定していない接続先と、知らない接続先は断る", async () => {
		const { run } = setup({ connect: { outlook: vi.fn(async () => null) } });

		const unset = await refusal(
			run({ operation: "connect", provider: "outlook" }),
		);
		const unknown = await refusal(run({ operation: "connect", provider: "x" }));
		const missing = await refusal(run({ operation: "connect" }));

		expect(unset).toMatchObject({
			message: expect.stringContaining(
				"Outlook との連携はまだ設定されていません",
			),
			final: true,
		});
		expect(unknown).toMatchObject({
			message: expect.stringContaining("provider は outlook・imap"),
			final: false,
		});
		expect(missing).toMatchObject({
			message: expect.stringContaining("provider は outlook・imap"),
		});
	});

	it("gmail は知らない接続先として断る", async () => {
		const { connect, run } = setup();

		const gmail = await refusal(
			run({ operation: "connect", provider: "gmail" }),
		);

		expect(gmail).toMatchObject({
			message: expect.stringContaining(
				'provider は outlook・imap のどれかで指定してください: "gmail"',
			),
			final: false,
		});
		expect(connect.outlook).not.toHaveBeenCalled();
		expect(connect.imap).not.toHaveBeenCalled();
	});

	it("connect と disconnect の provider に gmail を出さない", () => {
		const { tool } = setup();
		const properties = tool.inputSchema.properties as Record<
			string,
			{ enum?: string[] }
		>;

		expect(properties.provider?.enum).toEqual(["outlook", "imap"]);
		expect(properties.mailbox?.enum).toEqual(["gmail", "outlook", "imap"]);
	});
});

describe("mail: disconnect", () => {
	it("Outlook と IMAP の連携を消し、無ければそう返す", async () => {
		const { run } = setup();
		linkOutlook();
		registerImap();

		const outlook = await run({ operation: "disconnect", provider: "outlook" });

		expect(outlook).toEqual({
			reply:
				"Outlook との連携を解除しました。保存していた Microsoft のトークンは消しました",
			status: "removed",
		});
		expect(count("microsoft_links")).toBe(0);
		expect(count("imap_accounts")).toBe(1);

		const imap = await run({ operation: "disconnect", provider: "imap" });

		expect(imap).toMatchObject({ status: "removed" });
		expect(count("imap_accounts")).toBe(0);

		const again = (await run({
			operation: "disconnect",
			provider: "outlook",
		})) as DisconnectMailOutput;

		expect(again).toEqual({
			reply: "Outlook とは連携していません",
			status: "not_linked",
		});
	});

	it("gmail は知らない接続先として断り、Google の連携には触れない", async () => {
		const { run } = setup();
		const remove = vi.spyOn(accounts, "remove");

		const gmail = await refusal(
			run({ operation: "disconnect", provider: "gmail" }),
		);

		expect(gmail).toMatchObject({
			message: expect.stringContaining(
				'provider は outlook・imap のどれかで指定してください: "gmail"',
			),
			final: false,
		});
		expect(remove).not.toHaveBeenCalled();
	});
});
