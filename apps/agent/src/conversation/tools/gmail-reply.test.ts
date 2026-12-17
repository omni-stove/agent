import { describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../../channels/resolver";
import {
	type FoundGmailMessage,
	GmailDraftsError,
	type GmailDraftsFailure,
	type GmailReplyDraft,
	type GoogleGmailDrafts,
} from "../../google/gmail-drafts";
import type {
	MailJob,
	MailReplyStartOutcome,
	NewMailJob,
} from "../../mail-replies/types";
import type {
	ChatUser,
	RegisteredUser,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	type AnswerGmailMessageOutput,
	type DraftGmailReplyOutput,
	type FindGmailMessagesOutput,
	type GmailAnswerDeps,
	type GmailInput,
	gmailTool,
	MAX_REPLY_LENGTH,
} from "./gmail-reply";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };

const context = (locale: "ja" | "en" = "ja") =>
	({ threadId: "slack:C1:1.0", user: alice, locale }) as unknown as ToolContext;

const BODY = "社外秘：見積額は 1,234,000 円です。";
const SENDER = "田中 太郎 <tanaka@example.com>";

const found: FoundGmailMessage[] = [
	{
		id: "m2",
		threadId: "t2",
		subject: "見積の件",
		from: SENDER,
		receivedAt: Date.parse("2026-12-08T01:00:00Z"),
		body: BODY,
		bodyTruncated: false,
	},
	{
		id: "m1",
		threadId: "t1",
		subject: "",
		from: "bob@example.com",
		receivedAt: Date.parse("2026-12-07T01:00:00Z"),
		body: "前の話",
		bodyTruncated: true,
	},
];

const drafted: GmailReplyDraft = {
	draftId: "r-1",
	messageId: "d1",
	subject: "Re: 見積の件",
	url: "https://mail.google.com/mail/?authuser=alice%40example.com#drafts?compose=d1",
};

const unused = async (): Promise<never> => {
	throw new Error("not called");
};

/** The tool `gmail` over `gmail`, with what the test does not give failing if it is called. */
function gmail(
	given: Partial<Pick<GoogleGmailDrafts, "search" | "draftReply">>,
) {
	return gmailTool({
		gmail: { search: unused, draftReply: unused, ...given },
	});
}

/** Runs `gmail` `find` with the given `search`. */
function finder(search: GoogleGmailDrafts["search"]) {
	const tool = gmail({ search });
	return {
		run: async (input: Omit<GmailInput, "operation">, at: ToolContext) =>
			(await tool.run(
				{ operation: "find", ...input },
				at,
			)) as FindGmailMessagesOutput,
	};
}

/** Runs `gmail` `draft_reply` with the given `draftReply`. */
function drafter(draftReply: GoogleGmailDrafts["draftReply"]) {
	const tool = gmail({ draftReply });
	return {
		run: async (input: Omit<GmailInput, "operation">, at: ToolContext) =>
			(await tool.run(
				{ operation: "draft_reply", ...input },
				at,
			)) as DraftGmailReplyOutput,
	};
}

describe("gmail: operation", () => {
	it("知らない operation は断り、Gmail を呼ばない", async () => {
		const search = vi.fn();
		const draftReply = vi.fn();
		const tool = gmail({ search, draftReply });

		const error = await tool
			.run(
				{ operation: "send", message_id: "m2", body: "x" } as never,
				context(),
			)
			.catch((e) => e);

		expect(error).toBeInstanceOf(ToolError);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				'operation は find・draft_reply のどちらかで指定してください: "send"',
			expected: true,
			final: false,
		});
		await expect(tool.run({} as never, context("en"))).rejects.toThrow(
			"Give the operation as find or draft_reply: undefined",
		);
		expect(search).not.toHaveBeenCalled();
		expect(draftReply).not.toHaveBeenCalled();
	});

	it("find も reply を返すので、読むだけのツールにはしない", () => {
		expect(gmail({}).readOnly).toBeUndefined();
	});
});

describe("gmail: find", () => {
	it("見つかった順に ID・件名・差出人・日付・本文をモデルに返し、スレッドへの文言は件名だけ", async () => {
		const search = vi.fn(async () => found);
		const tool = finder(search);

		const output = await tool.run({ query: " from:tanaka " }, context());

		expect(search).toHaveBeenCalledWith(alice, "from:tanaka");
		expect(output.messages).toEqual([
			{
				id: "m2",
				subject: "見積の件",
				from: SENDER,
				date: "2026-12-08 10:00",
				body: BODY,
				body_truncated: false,
			},
			{
				id: "m1",
				subject: "",
				from: "bob@example.com",
				date: "2026-12-07 10:00",
				body: "前の話",
				body_truncated: true,
			},
		]);
		expect(output.reply).toBe(
			"メールが 2 件見つかりました\n1. 見積の件\n2. （件名なし）",
		);
		expect(output.reply).not.toContain(BODY);
		expect(output.reply).not.toContain("tanaka@example.com");
		expect(output.reply).not.toContain("前の話");
	});

	it("見つからなければそう言う", async () => {
		const tool = finder(async () => []);

		const output = await tool.run({ query: "x" }, context("en"));

		expect(output).toEqual({
			reply: "No email matches the search",
			messages: [],
		});
	});

	it("空の検索式や検索式の無い find は Gmail を呼ばずに断る", async () => {
		const search = vi.fn();
		const tool = finder(search);

		await expect(tool.run({ query: "  " }, context())).rejects.toThrow(
			"Gmail の検索式が空です",
		);
		await expect(tool.run({}, context())).rejects.toThrow(
			"Gmail の検索式が空です",
		);
		expect(search).not.toHaveBeenCalled();
	});

	it("gmail.readonly の無い連携には、連携し直す案内をそのまま投稿させる", async () => {
		const tool = finder(async () => {
			throw new GmailDraftsError("readScopeMissing", "no scope");
		});

		const error = await tool.run({ query: "x" }, context()).catch((e) => e);

		expect(error).toBeInstanceOf(ToolError);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"Gmail を読む権限がありません。もう一度「Google と連携して」と頼み、Gmail の閲覧も許可してください",
			expected: true,
			final: true,
		});
	});

	it.each<[GmailDraftsFailure, string]>([
		[
			"notLinked",
			"Gmail を使うには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
		],
		[
			"unauthorized",
			"Google の認証が通りませんでした。もう一度「Google と連携して」と頼んで Google アカウントを紐付け直してください",
		],
		[
			"rateLimited",
			"Google の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
		],
		[
			"apiDisabled",
			"Google Cloud のプロジェクトで Gmail API が有効になっていません。管理者に Gmail API を有効にしてもらってください",
		],
		[
			"unreachable",
			"Google に接続できませんでした。しばらくしてからやり直してください",
		],
		[
			"failed",
			"Gmail でエラーが起きました。しばらくしてからやり直してください",
		],
	])("%s の理由は、そのまま投稿させる", async (kind, message) => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const tool = finder(async () => {
			throw new GmailDraftsError(kind, "refused");
		});

		const error = await tool.run({ query: "x" }, context()).catch((e) => e);

		expect(error).toBeInstanceOf(ToolError);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message,
			expected: true,
			final: true,
		});
		vi.restoreAllMocks();
	});
});

describe("gmail: draft_reply", () => {
	it("下書きを作り、件名と下書きのリンクだけを返して、本文は出さない", async () => {
		const draftReply = vi.fn(async () => drafted);
		const tool = drafter(draftReply);
		const body =
			"田中様\n\nお見積りありがとうございます。1,234,000 円で承知しました。";

		const output = await tool.run({ message_id: " m2 ", body }, context());

		expect(draftReply).toHaveBeenCalledWith(alice, { messageId: "m2", body });
		expect(output).toEqual({
			reply: `返信を下書きに保存しました（まだ送っていません）。Gmail で確かめてから送ってください\n件名: Re: 見積の件\n${drafted.url}`,
			subject: "Re: 見積の件",
			url: drafted.url,
		});
		const shown = JSON.stringify(output);
		expect(shown).not.toContain("1,234,000");
		expect(shown).not.toContain("田中様");
	});

	it("gmail.compose の無い連携には、Gmail の下書きの作成を許可して連携し直すよう伝える", async () => {
		const tool = drafter(async () => {
			throw new GmailDraftsError("composeScopeMissing", "no scope");
		});

		const error = await tool
			.run({ message_id: "m2", body: "x" }, context())
			.catch((e) => e);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"Gmail に下書きを作る権限がありません。もう一度「Google と連携して」と頼み、Gmail の下書きの作成も許可してください",
			expected: true,
			final: true,
		});
		await expect(
			tool.run({ message_id: "m2", body: "x" }, context("en")),
		).rejects.toThrow(
			'There is no permission to create Gmail drafts. Ask to "connect Google" again and allow creating Gmail drafts too',
		);
	});

	it("返信するメールが無ければ、探し直させるためにモデルに返す", async () => {
		const tool = drafter(async () => {
			throw new GmailDraftsError("messageNotFound", "no message");
		});

		const error = await tool
			.run({ message_id: "m9", body: "x" }, context())
			.catch((e) => e);

		expect(toolErrorMessage(error, "ja")).toEqual({
			message:
				"返信するメールが見つかりませんでした。もう一度メールを探してからやり直してください",
			expected: true,
			final: false,
		});
	});

	it("空の本文、長すぎる本文、空の ID、足りない入力は Gmail を呼ばずに断る", async () => {
		const draftReply = vi.fn();
		const tool = drafter(draftReply);

		await expect(
			tool.run({ message_id: "m2", body: " \n " }, context()),
		).rejects.toThrow("返信の本文が空です");
		await expect(
			tool.run(
				{ message_id: "m2", body: "a".repeat(MAX_REPLY_LENGTH + 1) },
				context(),
			),
		).rejects.toThrow(
			`返信の本文は ${MAX_REPLY_LENGTH} 文字までにしてください`,
		);
		await expect(
			tool.run({ message_id: "", body: "x" }, context()),
		).rejects.toBeInstanceOf(ToolError);
		await expect(tool.run({ body: "x" }, context())).rejects.toThrow(
			"返信するメールが見つかりませんでした。もう一度メールを探してからやり直してください",
		);
		await expect(tool.run({ message_id: "m2" }, context())).rejects.toThrow(
			"返信の本文が空です",
		);
		expect(draftReply).not.toHaveBeenCalled();
	});

	it("GmailDraftsError でない失敗はそのまま投げる", async () => {
		const failure = new Error("D1 is down");
		const tool = drafter(async () => {
			throw failure;
		});

		await expect(
			tool.run({ message_id: "m2", body: "x" }, context()),
		).rejects.toBe(failure);
	});
});

describe("gmail: answer", () => {
	const REPO = "acme/app" as RepoName;
	const CHANNEL: ChatChannel = { platform: "slack", channelId: "C1" };
	const registered = {
		...alice,
		githubLogin: "alice-gh",
		registeredBy: alice,
	} as RegisteredUser;

	const started = async (
		input: NewMailJob,
	): Promise<MailReplyStartOutcome> => ({
		status: "started",
		job: { ...input, id: 1, status: "received" } as unknown as MailJob,
	});

	/** `gmail` with `answer`, over fakes that start everything and know Alice alone as registered. */
	function answering(given: Partial<GmailAnswerDeps> = {}) {
		const deps = {
			starter: { start: vi.fn(started) },
			jobs: { openJobFor: vi.fn(async (): Promise<MailJob | null> => null) },
			users: {
				find: vi.fn(async (user: ChatUser) =>
					user.userId === alice.userId ? registered : null,
				),
			} as unknown as UserRegistry,
			gmail: { threadToAnswer: vi.fn(async () => "t2") },
			repo: REPO,
			channel: CHANNEL,
			...given,
		};
		const tool = gmailTool({
			gmail: { search: unused, draftReply: unused },
			answer: deps,
		});
		return {
			deps,
			tool,
			run: async (
				input: Omit<GmailInput, "operation">,
				at: ToolContext = context(),
			) =>
				(await tool.run(
					{ operation: "answer", ...input },
					at,
				)) as AnswerGmailMessageOutput,
		};
	}

	it("始める口を渡さないときの schema と説明は、answer を足す前と同じ", () => {
		const tool = gmail({});
		expect(tool.inputSchema).toEqual({
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: ["find", "draft_reply"],
					description:
						"find: search the emails; draft_reply: save a reply to one as a draft.",
				},
				query: {
					type: "string",
					description:
						'For find: as typed in Gmail\'s search box, e.g. `from:tanaka@example.com subject:見積 newer_than:7d` or `"invoice 2026-12"`.',
				},
				message_id: {
					type: "string",
					description:
						"For draft_reply: the `id` of the email that find returned.",
				},
				body: {
					type: "string",
					description:
						"For draft_reply: the reply's plain text, with greeting and sign-off, without quoting the original.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		});
		expect(tool.description).toBe(
			[
				"Search the user's Gmail and save replies as drafts. Nothing is sent.",
				"find takes a Gmail search query and reads up to 10 matching emails, newest first.",
				"draft_reply saves a reply to one email as a Gmail draft in its thread, addressed to its sender; its `message_id` is the `id` that find returned.",
				"The thread may be public: post only `reply` there (the subjects, or the draft's subject and link), and never quote a sender, a body or the reply's text.",
			].join(" "),
		);
	});

	it("始める口を渡さないと、answer を知らない operation として断る", async () => {
		await expect(
			gmail({}).run({ operation: "answer", message_id: "m2" }, context()),
		).rejects.toThrow(
			'operation は find・draft_reply のどちらかで指定してください: "answer"',
		);
	});

	it("始める口を渡すと、schema に answer が出る", () => {
		const { tool } = answering();
		const properties = tool.inputSchema.properties as Record<
			string,
			{ enum?: string[] }
		>;
		expect(properties.operation?.enum).toEqual([
			"find",
			"draft_reply",
			"answer",
		]);
	});

	it("find が返したメールについて、頼んだ人・チャンネル・repo で流れを始め、調べていることを返す", async () => {
		const { deps, run } = answering();

		const output = await run({ message_id: " m2 " });

		expect(deps.gmail.threadToAnswer).toHaveBeenCalledWith(alice, "m2");
		expect(deps.starter.start).toHaveBeenCalledWith({
			watchId: null,
			requester: { ...alice, githubLogin: "alice-gh" },
			provider: "gmail",
			messageId: "m2",
			mailThreadId: "t2",
			repo: REPO,
			channel: CHANNEL,
			threadId: "slack:C1:1.0",
			locale: "ja",
		});
		expect(output).toEqual({
			status: "started",
			reply: expect.stringContaining("acme/app のコードを調べ"),
		});
	});

	it("同じメールが進んでいる間は 2 つ目を始めず、進んでいることを返す", async () => {
		const { deps, run } = answering({
			jobs: {
				openJobFor: vi.fn(
					async () => ({ id: 1, status: "investigating" }) as MailJob,
				),
			},
		});

		const output = await run({ message_id: "m2" });

		expect(output).toEqual({
			status: "in_progress",
			reply: "このメールへの返信はもう進めています。終わるまでお待ちください",
		});
		expect(deps.jobs.openJobFor).toHaveBeenCalledWith({
			requester: { ...alice, githubLogin: "alice-gh" },
			provider: "gmail",
			messageId: "m2",
		});
		expect(deps.starter.start).not.toHaveBeenCalled();
		expect(deps.gmail.threadToAnswer).not.toHaveBeenCalled();
	});

	it("GitHub と連携していない人は理由を返して断り、Gmail も流れも使わない", async () => {
		const { deps, run } = answering();

		const asBob = {
			...context(),
			user: { platform: "slack", userId: "U0BOB" },
		} as ToolContext;

		const error = await run({ message_id: "m2" }, asBob).catch((e) => e);

		expect(toolErrorMessage(error, "ja")).toMatchObject({
			message: expect.stringContaining("GitHub との連携が要ります"),
			final: true,
		});
		expect(deps.gmail.threadToAnswer).not.toHaveBeenCalled();
		expect(deps.starter.start).not.toHaveBeenCalled();
	});

	it("下書きを作れない Google 連携は、連携し直しを求めて断る", async () => {
		const { deps, run } = answering({
			gmail: {
				threadToAnswer: vi.fn(async (): Promise<string> => {
					throw new GmailDraftsError("composeScopeMissing", "no compose");
				}),
			},
		});

		await expect(run({ message_id: "m2" })).rejects.toThrow(
			"Gmail に下書きを作る権限がありません",
		);
		expect(deps.starter.start).not.toHaveBeenCalled();
	});

	it("message_id が無ければ、探し直すよう返す", async () => {
		const { deps, run } = answering();

		await expect(run({})).rejects.toThrow(
			"返信するメールが見つかりませんでした",
		);
		expect(deps.starter.start).not.toHaveBeenCalled();
	});
});
