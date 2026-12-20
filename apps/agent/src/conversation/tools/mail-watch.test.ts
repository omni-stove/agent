import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../../channels/resolver";
import { fakeD1 } from "../../d1.test-helper";
import { GMAIL_READONLY_SCOPE } from "../../google/gmail";
import {
	GMAIL_COMPOSE_SCOPE,
	GmailDraftsError,
} from "../../google/gmail-drafts";
import { confidentialChannelCheckFor } from "../../mail-replies/channels";
import { D1MailAccounts } from "../../mail-replies/mailboxes";
import { D1MailReplyStore } from "../../mail-replies/store";
import type { FoundMailMessages, MailProvider } from "../../mail-replies/types";
import type {
	ChatUser,
	Env,
	RegisteredUser,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { toolErrorMessage } from "../errors";
import {
	COUNTED_DAYS,
	MAX_WATCHES_PER_PERSON,
	type MailWatchInput,
	type MailWatchOutput,
	type MailWatchToolDeps,
	mailWatchTool,
} from "./mail-watch";

const NOW = Date.UTC(2026, 11, 16, 1, 0);
const REPO = "acme/app" as RepoName;
const CHANNEL: ChatChannel = { platform: "slack", channelId: "C1" };
const PRIVATE_CHANNEL = "G0PRIVATE";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const admin: ChatUser = { platform: "slack", userId: "U0ADMIN" };
const stranger: ChatUser = { platform: "slack", userId: "U0NOBODY" };

const LOGINS: Record<string, string> = {
	[alice.userId]: "alice-gh",
	[bob.userId]: "bob-gh",
	[admin.userId]: "admin-gh",
};

const BOTH = `openid email ${GMAIL_READONLY_SCOPE} ${GMAIL_COMPOSE_SCOPE}`;

const PRIVATE_INFO = {
	id: PRIVATE_CHANNEL,
	is_channel: false,
	is_group: true,
	is_private: true,
	is_member: true,
	is_archived: false,
	is_ext_shared: false,
};

const OUTLOOK_SCOPES = "User.Read Mail.ReadWrite offline_access";

let sqlite: DatabaseSync;
let db: D1Database;
let store: D1MailReplyStore;
let slackChannel: Record<string, unknown>;

const users = {
	find: async (user: ChatUser): Promise<RegisteredUser | null> => {
		const githubLogin = LOGINS[user.userId];
		return githubLogin === undefined
			? null
			: { ...user, githubLogin, registeredBy: user, createdAt: 0 };
	},
} as unknown as UserRegistry;

const admins = async (user: ChatUser) => user.userId === admin.userId;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	db = d1.db;
	store = new D1MailReplyStore(d1.db, () => NOW);
	for (const [userId, githubLogin] of Object.entries(LOGINS)) {
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', ?, ?, 0)",
			)
			.run(userId, githubLogin);
	}
	slackChannel = PRIVATE_INFO;
});

/**
 * `mail_watch` over D1 and fakes: every Google link can read and draft, Gmail finds two emails (`newMessages`), and
 * Slack answers with `slackChannel`.
 */
function setup(
	given: Partial<MailWatchToolDeps> & {
		newMessages?: () => Promise<FoundMailMessages>;
	} = {},
) {
	const slack = vi.fn(async () =>
		Response.json({ ok: true, channel: slackChannel }),
	) as unknown as typeof fetch;
	const newMessages = vi.fn(
		given.newMessages ??
			(async (): Promise<FoundMailMessages> => ({
				messages: [
					{ id: "m1", threadId: "t1", receivedAt: 0 },
					{ id: "m2", threadId: "t2", receivedAt: 0 },
				],
				more: false,
			})),
	);
	const mailboxes = vi.fn((_provider: MailProvider) => ({ newMessages }));
	const deps = {
		store,
		users,
		admins,
		links: {
			find: vi.fn(async (_user: ChatUser) => ({
				googleEmail: "alice@example.com",
				scopes: BOTH,
			})),
		},
		mailboxes,
		channel: CHANNEL,
		repo: REPO,
		isPublic: vi.fn(async () => true),
		isConfidential: confidentialChannelCheckFor(
			{ SLACK_BOT_TOKEN: "xoxb-test" } as Partial<Env>,
			{ fetch: slack },
		),
		now: () => NOW,
		...given,
	};
	const tool = mailWatchTool(deps);
	return {
		deps,
		newMessages,
		run: (input: MailWatchInput, user: ChatUser = alice) =>
			tool.run(input, {
				threadId: "slack:C1:1.0",
				user,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as unknown as ToolContext) as Promise<MailWatchOutput>,
	};
}

/** Records `user`'s Microsoft link with `scopes`, as the Outlook connection would. */
function linkOutlook(user: ChatUser, scopes: string) {
	sqlite
		.prepare(
			`INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token,
				access_expires_at, scopes, created_at, updated_at)
			VALUES (?, ?, 'alice@example.onmicrosoft.com', 'tenant', 'refresh', 'access', 0, ?, 0, 0)`,
		)
		.run(user.platform, user.userId, scopes);
}

/** Runs `run` and returns the refusal as the thread is told it. */
async function refusal(run: Promise<unknown>) {
	return toolErrorMessage(await run.then(() => null).catch((e) => e), "ja");
}

async function setConfidential() {
	await store.setConfidentialChannel({
		channel: { platform: "slack", channelId: PRIVATE_CHANNEL },
		updatedBy: "admin-gh",
	});
}

describe("mail_watch: set", () => {
	it("直近 7 日に当たった数を数えてから、頼んだ人の Gmail の見張りをこのチャンネルと repo に結び付け、全員に見えることを書く", async () => {
		await setConfidential();
		const { deps, newMessages, run } = setup();

		const output = await run({
			operation: "set",
			to: [" Support@Example.com "],
		});

		expect(deps.mailboxes).toHaveBeenCalledWith("gmail");
		expect(newMessages).toHaveBeenCalledWith(alice, {
			criteria: { to: ["support@example.com"] },
			after: NOW - COUNTED_DAYS * 24 * 60 * 60 * 1000,
		});
		const watches = await store.watchesOf(alice);
		expect(watches).toMatchObject([
			{
				owner: { ...alice, githubLogin: "alice-gh" },
				provider: "gmail",
				criteria: { to: ["support@example.com"] },
				channel: CHANNEL,
				repo: REPO,
				locale: "ja",
			},
		]);
		expect(output.matched_last_7_days).toBe(2);
		expect(output.reply).toContain("to:support@example.com");
		expect(output.reply).toContain("直近 7 日で 2 通");
		expect(output.reply).toContain("このチャンネルの全員に見えます");
		expect(output.watches).toEqual([
			expect.objectContaining({
				id: watches[0]?.id,
				provider: "gmail",
				criteria: { to: ["support@example.com"] },
				owner_user_id: alice.userId,
			}),
		]);
	});

	it("差出人・件名・自分のフォルダを組み合わせた条件も登録する", async () => {
		await setConfidential();
		const { newMessages, run } = setup();

		await run({
			operation: "set",
			from: ["@customer.example.jp", "tanaka@example.com"],
			subject: "見積",
			folder: "お客様",
		});

		expect(newMessages).toHaveBeenCalledWith(alice, {
			criteria: {
				from: ["customer.example.jp", "tanaka@example.com"],
				subject: "見積",
				folder: "お客様",
			},
			after: expect.any(Number),
		});
		expect(await store.watchesOf(alice)).toHaveLength(1);
	});

	it("機密のメールを出す非公開チャンネルが未登録なら、登録も Gmail の検索もせず、管理者に頼むよう返す", async () => {
		const { newMessages, run } = setup();

		const refused = await refusal(
			run({ operation: "set", to: ["support@example.com"] }),
		);

		expect(refused).toMatchObject({
			message: expect.stringContaining("set_private_channel"),
			final: true,
		});
		expect(newMessages).not.toHaveBeenCalled();
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it.each<MailWatchInput>([
		{ operation: "set", folder: "INBOX" },
		{ operation: "set", folder: "受信トレイ" },
		{ operation: "set", folder: "迷惑メール" },
		{ operation: "set", folder: "Sent Items" },
	])("受信箱のほとんどに当たる %j は断る", async (input) => {
		await setConfidential();
		const { newMessages, run } = setup();

		const refused = await refusal(run(input));

		expect(refused).toMatchObject({
			message: expect.stringContaining("受信箱のほとんど"),
			final: true,
		});
		expect(newMessages).not.toHaveBeenCalled();
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("空の条件と、アドレスでもドメインでもない宛先は、直すよう返す", async () => {
		await setConfidential();
		const { newMessages, run } = setup();

		expect(
			await refusal(run({ operation: "set", to: [" "], subject: " " })),
		).toMatchObject({
			message: expect.stringContaining("見張る条件がありません"),
			final: false,
		});
		expect(await refusal(run({ operation: "set", to: ["me"] }))).toMatchObject({
			message: expect.stringContaining(
				'"me" はメールアドレスでもドメインでもありません',
			),
			final: false,
		});
		expect(newMessages).not.toHaveBeenCalled();
	});

	it("公開チャンネルでない・repo が無い・Slack でないチャンネルでは断る", async () => {
		await setConfidential();
		const input: MailWatchInput = {
			operation: "set",
			to: ["support@example.com"],
		};

		const privateHere = setup({ isPublic: vi.fn(async () => false) });
		const unbound = setup({ repo: null });
		const discord = setup({
			channel: { platform: "discord", channelId: "123456" },
		});

		expect(await refusal(privateHere.run(input))).toMatchObject({
			message: expect.stringContaining("公開チャンネル"),
		});
		expect(await refusal(unbound.run(input))).toMatchObject({
			message: expect.stringContaining("repo が紐付いていない"),
		});
		expect(await refusal(discord.run(input))).toMatchObject({
			message: expect.stringContaining("Slack"),
		});
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("GitHub と連携していない人、Gmail の読み取りか下書きの許可が無い人は断る", async () => {
		await setConfidential();
		const input: MailWatchInput = {
			operation: "set",
			to: ["support@example.com"],
		};

		expect(await refusal(setup().run(input, stranger))).toMatchObject({
			message: expect.stringContaining("GitHub との連携が要ります"),
			final: true,
		});
		const readOnly = setup({
			links: {
				find: vi.fn(async () => ({
					googleEmail: "alice@example.com",
					scopes: `openid ${GMAIL_READONLY_SCOPE}`,
				})),
			},
		});
		expect(await refusal(readOnly.run(input))).toMatchObject({
			message: expect.stringContaining("下書きを作る権限がありません"),
		});
		expect(readOnly.newMessages).not.toHaveBeenCalled();
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("メールボックスを 1 つも連携していない人には、登録せずに連携の案内を返す", async () => {
		await setConfidential();
		const unlinked = setup({ links: { find: vi.fn(async () => null) } });

		const output = await unlinked.run({
			operation: "set",
			to: ["support@example.com"],
		});

		expect(output).toEqual({
			reply: expect.stringContaining("「Outlook と連携して」"),
			status: "no_mailbox",
			mailboxes: [],
		});
		expect(unlinked.newMessages).not.toHaveBeenCalled();
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("連携が Gmail だけなら、mailbox を指定しなくても Gmail を見張る", async () => {
		await setConfidential();
		const { deps, run } = setup({ accounts: new D1MailAccounts(db) });

		await run({ operation: "set", to: ["support@example.com"] });

		expect(deps.mailboxes).toHaveBeenCalledWith("gmail");
		expect(await store.watchesOf(alice)).toMatchObject([{ provider: "gmail" }]);
	});

	it("Gmail と Outlook を連携していて mailbox の指定が無ければ、登録せずにどちらを使うか聞き返す", async () => {
		await setConfidential();
		linkOutlook(alice, OUTLOOK_SCOPES);
		const { deps, run } = setup({ accounts: new D1MailAccounts(db) });

		const output = await run({
			operation: "set",
			to: ["support@example.com"],
		});

		expect(output).toEqual({
			reply:
				"使えるメールボックスが 2 つあります（Gmail・Outlook）。どれを使うか教えてください",
			status: "choose_mailbox",
			mailboxes: ["gmail", "outlook"],
		});
		expect(deps.mailboxes).not.toHaveBeenCalled();
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("mailbox に outlook を指定すると、Outlook を数えて見張りに provider を残す", async () => {
		await setConfidential();
		linkOutlook(alice, OUTLOOK_SCOPES);
		const { deps, newMessages, run } = setup({
			accounts: new D1MailAccounts(db),
		});

		const output = await run({
			operation: "set",
			mailbox: "outlook",
			to: ["support@example.com"],
		});

		expect(deps.mailboxes).toHaveBeenCalledWith("outlook");
		expect(newMessages).toHaveBeenCalledTimes(1);
		const watches = await store.watchesOf(alice);
		expect(watches).toMatchObject([
			{ provider: "outlook", criteria: { to: ["support@example.com"] } },
		]);
		expect(output.watches).toEqual([
			expect.objectContaining({ provider: "outlook" }),
		]);
		expect(output.reply).toContain("Outlook の見張りを登録しました");
		expect(output.reply).toContain("返信を Outlook の下書きに保存します");
	});

	it("Outlook の連携に下書きの権限が無ければ断り、連携していない接続先の指定には連携の案内を返す", async () => {
		await setConfidential();
		linkOutlook(alice, "User.Read Mail.Read offline_access");
		const { newMessages, run } = setup({ accounts: new D1MailAccounts(db) });
		const input: MailWatchInput = {
			operation: "set",
			to: ["support@example.com"],
		};

		const noCompose = await refusal(run({ ...input, mailbox: "outlook" }));
		expect(noCompose).toMatchObject({
			message: expect.stringContaining(
				"Outlook に下書きを作る権限がありません",
			),
			final: true,
		});
		expect(await run({ ...input, mailbox: "imap" })).toEqual({
			reply: expect.stringContaining("IMAP とはまだ連携していません"),
			status: "not_linked",
			mailboxes: ["gmail", "outlook"],
		});
		expect(await refusal(run({ ...input, mailbox: "yahoo" }))).toMatchObject({
			message: expect.stringContaining("mailbox は gmail・outlook・imap"),
			final: false,
		});
		expect(newMessages).not.toHaveBeenCalled();
		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("1 人あたりの上限を超える見張りと、同じ条件の 2 つ目は断る", async () => {
		await setConfidential();
		const { run } = setup();
		const set = (to: string[]) => run({ operation: "set", to });
		for (let index = 0; index < MAX_WATCHES_PER_PERSON; index += 1) {
			await set([`support${index}@example.com`, "example.jp"]);
		}

		expect(
			await refusal(set(["EXAMPLE.jp", "support0@example.com"])),
		).toMatchObject({
			message: expect.stringContaining("同じ条件"),
		});
		expect(await refusal(set(["sales@example.com"]))).toMatchObject({
			message: expect.stringContaining(`${MAX_WATCHES_PER_PERSON} 件まで`),
		});
		expect(await store.watchesOf(alice)).toHaveLength(MAX_WATCHES_PER_PERSON);
	});

	it("Gmail が断ったら登録しない", async () => {
		await setConfidential();
		const { run } = setup({
			newMessages: async () => {
				throw new GmailDraftsError("rateLimited", "429");
			},
		});

		const refused = await refusal(
			run({ operation: "set", to: ["support@example.com"] }),
		);

		expect(refused).toMatchObject({
			message: expect.stringContaining("上限"),
			final: true,
		});
		expect(await store.watchesOf(alice)).toEqual([]);
	});
});

describe("mail_watch: list", () => {
	it("このチャンネルの止まっていない見張りを、条件と登録した人つきで返す", async () => {
		const owner = { ...alice, githubLogin: "alice-gh" };
		const here = await store.addWatch({
			owner,
			provider: "gmail",
			criteria: { to: ["support@example.com"] },
			channel: CHANNEL,
			repo: REPO,
			locale: "ja",
		});
		await store.addWatch({
			owner,
			provider: "gmail",
			criteria: { to: ["sales@example.com"] },
			channel: { platform: "slack", channelId: "C2" },
			repo: REPO,
			locale: "ja",
		});
		const stopped = await store.addWatch({
			owner,
			provider: "gmail",
			criteria: { from: ["old@example.com"] },
			channel: CHANNEL,
			repo: REPO,
			locale: "ja",
		});
		await store.stopWatch(stopped.id, owner);

		const output = await setup().run({ operation: "list" }, bob);

		expect(output.watches?.map((watch) => watch.id)).toEqual([here.id]);
		expect(output.reply).toContain("to:support@example.com");
		expect(output.reply).toContain("U0ALICE");
		expect(output.reply).not.toContain("sales");
	});
});

describe("mail_watch: remove", () => {
	async function aliceWatch() {
		return store.addWatch({
			owner: { ...alice, githubLogin: "alice-gh" },
			provider: "gmail",
			criteria: { to: ["support@example.com"] },
			channel: CHANNEL,
			repo: REPO,
			locale: "ja",
		});
	}

	it("他人の見張りは止められない", async () => {
		const watch = await aliceWatch();

		expect(
			await refusal(
				setup().run({ operation: "remove", watch_id: watch.id }, bob),
			),
		).toMatchObject({
			message: expect.stringContaining("登録した人と agent の管理者だけ"),
			final: true,
		});
		expect((await store.findWatch(watch.id))?.stoppedAt).toBeNull();
	});

	it("登録した人と管理者は止められる", async () => {
		const own = await aliceWatch();
		const other = await aliceWatch();

		await setup().run({ operation: "remove", watch_id: own.id }, alice);
		await setup().run({ operation: "remove", watch_id: other.id }, admin);

		expect(await store.watchesOf(alice)).toEqual([]);
	});

	it("無い見張りと止まった見張りは見つからないと返す", async () => {
		const watch = await aliceWatch();
		await setup().run({ operation: "remove", watch_id: watch.id });

		expect(
			await refusal(setup().run({ operation: "remove", watch_id: watch.id })),
		).toMatchObject({ message: expect.stringContaining("見つからない") });
		expect(
			await refusal(setup().run({ operation: "remove", watch_id: 999 })),
		).toMatchObject({ message: expect.stringContaining("見つからない") });
	});
});

describe("mail_watch: set_private_channel", () => {
	it("管理者が、確かめられた非公開チャンネルを登録する", async () => {
		const output = await setup().run(
			{
				operation: "set_private_channel",
				channel_id: `<#${PRIVATE_CHANNEL}|secret>`,
			},
			admin,
		);

		expect(output.reply).toContain(`<#${PRIVATE_CHANNEL}>`);
		expect(await store.confidentialChannel("slack")).toMatchObject({
			channel: { platform: "slack", channelId: PRIVATE_CHANNEL },
			updatedBy: "admin-gh",
		});
	});

	it("管理者でない人は登録できない", async () => {
		expect(
			await refusal(
				setup().run(
					{ operation: "set_private_channel", channel_id: PRIVATE_CHANNEL },
					alice,
				),
			),
		).toMatchObject({
			message: expect.stringContaining("管理者だけ"),
			final: true,
		});
		expect(await store.confidentialChannel("slack")).toBeNull();
	});

	it.each([
		[
			"公開チャンネル",
			{
				...PRIVATE_INFO,
				is_channel: true,
				is_group: false,
				is_private: false,
			},
			"公開チャンネルには",
		],
		[
			"社外と共有したチャンネル",
			{ ...PRIVATE_INFO, is_ext_shared: true },
			"社外と共有している",
		],
		[
			"agent が入っていないチャンネル",
			{ ...PRIVATE_INFO, is_member: false },
			"agent がそのチャンネルに入っていません",
		],
		[
			"アーカイブされたチャンネル",
			{ ...PRIVATE_INFO, is_archived: true },
			"アーカイブ",
		],
	])("%s は断る", async (_, info, reason) => {
		slackChannel = info;

		expect(
			await refusal(
				setup().run(
					{ operation: "set_private_channel", channel_id: PRIVATE_CHANNEL },
					admin,
				),
			),
		).toMatchObject({ message: expect.stringContaining(reason), final: true });
		expect(await store.confidentialChannel("slack")).toBeNull();
	});

	it("チャンネルの名前だけでは、ID を指定し直すよう返す", async () => {
		expect(
			await refusal(
				setup().run(
					{ operation: "set_private_channel", channel_id: "#secret" },
					admin,
				),
			),
		).toMatchObject({
			message: expect.stringContaining("チャンネルを読み取れませんでした"),
			final: false,
		});
	});
});
