import { describe, expect, it } from "vitest";
import type { Locale } from "../../i18n/locale";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
} from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type {
	IssueKind,
	IssueThreadLink,
	RepoName,
	RunRecord,
	ToolContext,
} from "../../types";
import { ToolError } from "../errors";
import { AMEND_HEADING, amendIssueTool } from "./amend-issue";

const repo: RepoName = "omni-stove/stock-signals";
const issueUrl = `https://github.com/${repo}/issues/136`;
const body = "親: #132\n\n## やること\n\n1. 専用チャンネルに投稿する\n";
const correction =
	"ボリバン通知は独立した投稿ではなく、各銘柄のスレッドに投稿される";

/** #136 filed as `kind` of parent #132 in another thread, with the given labels. */
function setup(
	input: {
		kind?: IssueKind;
		labels?: string[];
		state?: "open" | "closed";
		active?: RunRecord[];
		channelRepo?: RepoName | null;
	} = {},
) {
	const fake = fakeGitHubOperations();
	fake.issues.set(`${repo}#136`, {
		state: input.state ?? "open",
		closeReason: input.state === "closed" ? "completed" : null,
		labels: input.labels ?? ["manual"],
		body,
	});
	const link: IssueThreadLink = {
		repo,
		issueNumber: 136,
		threadId: "slack:C1:other",
		parentIssueNumber: 132,
		kind: input.kind ?? "manual",
	};
	const tool = amendIssueTool({
		github: fake.github,
		users: fakeUsers(),
		links: {
			async find(query) {
				return query.repo.toLowerCase() === repo && query.issueNumber === 136
					? link
					: null;
			},
		},
		runs: {
			async activeOn() {
				return input.active ?? [];
			},
		},
		repo: input.channelRepo === undefined ? repo : input.channelRepo,
	});
	const context = (user = alice, locale: Locale = "ja") =>
		({ threadId: "slack:C1:new", user, locale }) as unknown as ToolContext;
	const writes = () =>
		fake.calls.filter((call) => call.method === "updateIssueBody");
	return { ...fake, tool, context, writes };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	return (error as ToolError).message;
}

describe("amend_issue", () => {
	it("repo・番号・訂正を必須の入力とする tool として登録できる", () => {
		const { tool } = setup();
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "amend_issue",
			input_schema: {
				required: ["repo", "issue_number", "correction"],
				additionalProperties: false,
			},
		});
	});

	it("別のスレッドの依頼の manual Issue でも、本文の末尾に訂正の節を足す", async () => {
		const { tool, context, issues } = setup();
		const output = await tool.run(
			{ repo, issue_number: 136, correction },
			context(),
		);
		const amended = issues.get(`${repo}#136`)?.body ?? "";
		expect(amended.startsWith(body.trimEnd())).toBe(true);
		expect(amended).toContain(`\n\n${AMEND_HEADING}\n`);
		expect(amended).toContain(correction);
		expect(amended).toContain("- 依頼者: alice-gh");
		expect(output).toEqual({
			reply: `${repo}#136 の本文に訂正を追記しました: ${issueUrl}`,
			issue_url: issueUrl,
		});
	});

	it("repo が null ならチャンネルの repo の Issue とする", async () => {
		const { tool, context, writes } = setup();
		await tool.run({ repo: null, issue_number: 136, correction }, context());
		expect(writes()).toHaveLength(1);
	});

	it("worker が一度動いた子 Issue なら、やり直しの頼み方も添える", async () => {
		const { tool, context } = setup({
			kind: "child",
			labels: ["implementation"],
		});
		const output = await tool.run(
			{ repo, issue_number: 136, correction },
			context(),
		);
		expect(output.reply).toContain("やり直しを頼んでください");
	});

	it("agent が起票していない Issue は断る", async () => {
		const { tool, context, writes } = setup();
		const message = await refusal(
			tool.run({ repo, issue_number: 999, correction }, context()),
		);
		expect(message).toContain("agent が起票した Issue ではない");
		expect(writes()).toEqual([]);
	});

	it("親 Issue は replan へ回す", async () => {
		const { tool, context, writes } = setup({ kind: "parent" });
		const message = await refusal(
			tool.run({ repo, issue_number: 136, correction }, context()),
		);
		expect(message).toContain("計画のやり直し");
		expect(writes()).toEqual([]);
	});

	it("閉じた Issue は断る", async () => {
		const { tool, context, writes } = setup({ state: "closed" });
		await refusal(tool.run({ repo, issue_number: 136, correction }, context()));
		expect(writes()).toEqual([]);
	});

	it("run が動いている Issue は断る", async () => {
		const { tool, context, writes } = setup({
			kind: "child",
			labels: ["implementation"],
			active: [
				{
					repo,
					issueNumber: 136,
					workflow: "issue-worker",
					status: "running",
					runId: "7",
				} as RunRecord,
			],
		});
		const message = await refusal(
			tool.run({ repo, issue_number: 136, correction }, context()),
		);
		expect(message).toContain("issue-worker");
		expect(writes()).toEqual([]);
	});

	it("worker の PR が開いている Issue は、やり直しへ回す", async () => {
		const { tool, context, openPulls, writes } = setup({
			kind: "child",
			labels: ["implementation"],
		});
		openPulls.set(`${repo}#136`, [{ repo, number: 140 }]);
		const message = await refusal(
			tool.run({ repo, issue_number: 136, correction }, context()),
		);
		expect(message).toContain("#140");
		expect(writes()).toEqual([]);
	});

	it("チャンネルに repo が無く、入力にも無ければ断る", async () => {
		const { tool, context } = setup({ channelRepo: null });
		const message = await refusal(
			tool.run({ repo: null, issue_number: 136, correction }, context()),
		);
		expect(message).toContain("リンクで指定");
	});

	it("英語のスレッドでは返事も断る理由も英語で書き、本文に足す節は日本語のまま", async () => {
		const ran = setup({ kind: "child", labels: ["implementation"] });
		const output = await ran.tool.run(
			{ repo, issue_number: 136, correction: "Post to each stock's thread" },
			ran.context(alice, "en"),
		);
		expect(output.reply).toBe(
			`Added the correction to the body of ${repo}#136: ${issueUrl}\nTo run the worker again, ask for a retry in that request's thread`,
		);
		expect(ran.issues.get(`${repo}#136`)?.body).toContain(
			"- 依頼者: alice-gh",
		);

		const { tool, context, openPulls } = setup({
			kind: "child",
			labels: ["implementation"],
		});
		openPulls.set(`${repo}#136`, [{ repo, number: 140 }]);
		expect(
			await refusal(
				tool.run({ repo, issue_number: 136, correction }, context(alice, "en")),
			),
		).toBe(
			`The worker has already opened a PR (#140) for ${repo}#136. To change it, ask for a retry with an instruction in that request's thread`,
		);
		expect(
			await refusal(
				tool.run({ repo, issue_number: 999, correction }, context(alice, "en")),
			),
		).toBe(
			`${repo}#999 was not filed by the agent, so it cannot be corrected`,
		);
	});

	it("登録していない人は使えない", async () => {
		const { tool, context, writes } = setup();
		await refusal(
			tool.run({ repo, issue_number: 136, correction }, context(mallory)),
		);
		expect(writes()).toEqual([]);
	});
});
