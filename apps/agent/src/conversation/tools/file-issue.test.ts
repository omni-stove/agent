import { describe, expect, it } from "vitest";
import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
} from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { RepoName, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { fileIssueTool } from "./file-issue";

const repo: RepoName = "omni-stove/stock-signals";
const threadUrl = "https://example.slack.com/archives/C1/p1700000000000100";
const title = "ボリバン通知を各銘柄のスレッドに投稿する";
const body =
	"## 背景\n\n通知が専用チャンネルに流れて追いにくい\n\n## やりたいこと\n\n各銘柄のスレッドに投稿する\n";

function setup(input: { channelRepo?: RepoName | null } = {}) {
	const fake = fakeGitHubOperations();
	const tool = fileIssueTool({
		github: fake.github,
		users: fakeUsers(),
		repo: input.channelRepo === undefined ? repo : input.channelRepo,
		threadUrl,
	});
	const context = (user = alice, locale: Locale = "ja") =>
		({ threadId: "slack:C1:1", user, locale }) as unknown as ToolContext;
	const created = () =>
		fake.calls
			.filter((call) => call.method === "createIssue")
			.map(
				(call) =>
					call.input as {
						repo: RepoName;
						title: string;
						body: string;
						labels: readonly string[];
					},
			);
	return { ...fake, tool, context, created };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	return (error as ToolError).message;
}

describe("file_issue", () => {
	it("タイトルと本文を必須の入力とする tool として登録できる", () => {
		const { tool } = setup();
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "file_issue",
			input_schema: {
				required: ["title", "body"],
				additionalProperties: false,
			},
		});
	});

	it("チャンネルの repo にラベル無しで起票し、本文の末尾にスレッドのリンクと login を足す", async () => {
		const { tool, context, created } = setup();
		const output = await tool.run({ title, body }, context());
		const [issue] = created();
		expect(created()).toHaveLength(1);
		expect(issue?.repo).toBe(repo);
		expect(issue?.title).toBe(title);
		expect(issue?.labels).toEqual([]);
		expect(issue?.body.startsWith(body.trimEnd())).toBe(true);
		expect(
			issue?.body
				.trimEnd()
				.endsWith(`- スレッド: ${threadUrl}\n- 依頼者: alice-gh`),
		).toBe(true);
		expect(issue?.body).not.toContain("@alice-gh");
		expect(output).toEqual({
			reply: `${repo}#1 を起票しました（計画も実装も始めていません）: https://github.com/x/y/1`,
			issue_number: 1,
			issue_url: "https://github.com/x/y/1",
		});
	});

	it("英語のスレッドでは返事も本文の末尾も英語で書く", async () => {
		const { tool, context, created } = setup();
		const output = await tool.run(
			{ title: "Post alerts to each stock's thread", body: "Background" },
			context(alice, "en"),
		);
		expect(created()[0]?.body).toBe(
			`Background\n\n## Where this came from\n\n- Thread: ${threadUrl}\n- Requested by: alice-gh\n`,
		);
		expect(output.reply).toBe(
			`Filed ${repo}#1 (no planning or implementation has started): https://github.com/x/y/1`,
		);
	});

	it("GitHub が失敗したら、その理由を ToolError で返す", async () => {
		const { tool, context, github } = setup();
		const reason = "Issue の作成に失敗しました（権限がありません）";
		github.createIssue = async () => {
			throw new GitHubError(
				"Issue の作成",
				reason,
				403,
				"POST /repos/omni-stove/stock-signals/issues: 403",
			);
		};
		expect(await refusal(tool.run({ title, body }, context()))).toBe(reason);
	});

	it("GitHub 以外の失敗は ToolError にせずそのまま投げる", async () => {
		const { tool, context, github } = setup();
		const failure = new Error("boom");
		github.createIssue = async () => {
			throw failure;
		};
		await expect(tool.run({ title, body }, context())).rejects.toBe(failure);
	});

	it("チャンネルが repo に紐付いていなければ断る", async () => {
		const { tool, context, created } = setup({ channelRepo: null });
		const message = await refusal(tool.run({ title, body }, context()));
		expect(message).toContain("紐付いていない");
		expect(created()).toEqual([]);
	});

	it("タイトルか本文が空なら、長すぎるタイトルなら断る", async () => {
		const { tool, context, created } = setup();
		await refusal(tool.run({ title: "  ", body }, context()));
		await refusal(tool.run({ title, body: "\n" }, context()));
		await refusal(tool.run({ title: "あ".repeat(257), body }, context()));
		expect(created()).toEqual([]);
	});

	it("登録していない人は使えない", async () => {
		const { tool, context, created } = setup();
		await refusal(tool.run({ title, body }, context(mallory)));
		expect(created()).toEqual([]);
	});
});
