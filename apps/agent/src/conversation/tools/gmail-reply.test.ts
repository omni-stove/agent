import { describe, expect, it, vi } from "vitest";
import {
	type FoundGmailMessage,
	GmailDraftsError,
	type GmailDraftsFailure,
	type GmailReplyDraft,
} from "../../google/gmail-drafts";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	draftGmailReplyTool,
	findGmailMessagesTool,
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

describe("find_gmail_messages", () => {
	it("見つかった順に ID・件名・差出人・日付・本文をモデルに返し、スレッドへの文言は件名だけ", async () => {
		const search = vi.fn(async () => found);
		const tool = findGmailMessagesTool({ gmail: { search } });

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
		const tool = findGmailMessagesTool({
			gmail: { search: async () => [] },
		});

		const output = await tool.run({ query: "x" }, context("en"));

		expect(output).toEqual({
			reply: "No email matches the search",
			messages: [],
		});
	});

	it("空の検索式は Gmail を呼ばずに断る", async () => {
		const search = vi.fn();
		const tool = findGmailMessagesTool({ gmail: { search } });

		await expect(tool.run({ query: "  " }, context())).rejects.toThrow(
			"Gmail の検索式が空です",
		);
		expect(search).not.toHaveBeenCalled();
	});

	it("gmail.readonly の無い連携には、連携し直す案内をそのまま投稿させる", async () => {
		const tool = findGmailMessagesTool({
			gmail: {
				search: async () => {
					throw new GmailDraftsError("readScopeMissing", "no scope");
				},
			},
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
		const tool = findGmailMessagesTool({
			gmail: {
				search: async () => {
					throw new GmailDraftsError(kind, "refused");
				},
			},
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

describe("draft_gmail_reply", () => {
	it("下書きを作り、件名と下書きのリンクだけを返して、本文は出さない", async () => {
		const draftReply = vi.fn(async () => drafted);
		const tool = draftGmailReplyTool({ gmail: { draftReply } });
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
		const tool = draftGmailReplyTool({
			gmail: {
				draftReply: async () => {
					throw new GmailDraftsError("composeScopeMissing", "no scope");
				},
			},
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
		const tool = draftGmailReplyTool({
			gmail: {
				draftReply: async () => {
					throw new GmailDraftsError("messageNotFound", "no message");
				},
			},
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

	it("空の本文、長すぎる本文、空の ID は Gmail を呼ばずに断る", async () => {
		const draftReply = vi.fn();
		const tool = draftGmailReplyTool({ gmail: { draftReply } });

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
		expect(draftReply).not.toHaveBeenCalled();
	});

	it("GmailDraftsError でない失敗はそのまま投げる", async () => {
		const failure = new Error("D1 is down");
		const tool = draftGmailReplyTool({
			gmail: {
				draftReply: async () => {
					throw failure;
				},
			},
		});

		await expect(
			tool.run({ message_id: "m2", body: "x" }, context()),
		).rejects.toBe(failure);
	});
});
