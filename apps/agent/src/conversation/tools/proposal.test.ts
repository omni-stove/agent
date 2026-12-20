import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import { GitHubError } from "../../github/errors";
import { DESIGN_DECISIONS_PATH } from "../../non-goals/design-decisions";
import { D1ProposalStore } from "../../proposals/store";
import {
	alice,
	bob,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
} from "../../questions/thread.test-helper";
import type { ChatUser, RepoName, ToolContext } from "../../types";
import { userWords } from "../../users/messages";
import { ToolError } from "../errors";
import {
	type AnswerProposalOutput,
	type ListProposalsOutput,
	type ProposalInput,
	proposalTool,
	rejectionComment,
} from "./proposal";

const REPO: RepoName = "omni-stove/agent";
const NOW = Date.UTC(2026, 11, 14, 23, 0);
const LINE = "**通知をまとめない。** 1件ずつ見たいという顧客の声が多い";
const EXISTING = [
	"# 設計で採らなかった案",
	"",
	"## 通知",
	"",
	"- **通知を既読にしない。** 既読は人が付ける",
	"",
].join("\n");

let sqlite: DatabaseSync;
let store: D1ProposalStore;
let fake: ReturnType<typeof fakeGitHubOperations>;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	store = new D1ProposalStore(d1.db, () => NOW);
	fake = fakeGitHubOperations();
	fake.files.set(`${REPO}:${DESIGN_DECISIONS_PATH}`, EXISTING);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
});

function insertProposal(values: {
	issue: number;
	status?: string;
	createdAt?: number;
	repo?: string;
}) {
	const status = values.status ?? "proposed";
	sqlite
		.prepare(
			"INSERT INTO proposals (repo, issue_number, platform, channel_id, thread_id, status, created_at, decided_at, decided_by) VALUES (?, ?, 'slack', 'C1', ?, ?, ?, ?, ?)",
		)
		.run(
			values.repo ?? REPO,
			values.issue,
			`slack:C1:1700000000.00000${values.issue}`,
			status,
			values.createdAt ?? NOW,
			status === "proposed" ? null : NOW - 1000,
			status === "proposed" || status === "expired" ? null : "bob-gh",
		);
	fake.issues.set(`${values.repo ?? REPO}#${values.issue}`, {
		state: "open",
		closeReason: null,
		labels: ["proposal"],
		title: `提案 ${values.issue}`,
	});
}

function rowOf(issue: number) {
	return sqlite
		.prepare(
			"SELECT status, decided_at, decided_by FROM proposals WHERE repo = ? AND issue_number = ?",
		)
		.get(REPO, issue);
}

function context(user: ChatUser = alice): ToolContext {
	return {
		timeZone: "Asia/Tokyo",
		threadId: "slack:C1:1700000000.000001",
		user,
		locale: "ja",
		files: [],
	} as unknown as ToolContext;
}

function run(input: ProposalInput, user: ChatUser = alice) {
	const tool = proposalTool({
		store,
		github: fake.github,
		users: fakeUsers(),
		repo: REPO,
	});
	return tool.run(input, context(user));
}

function writes() {
	return fake.calls.filter((call) =>
		[
			"addLabels",
			"commentOnIssue",
			"closeIssue",
			"createBranch",
			"commitFile",
			"createPullRequest",
		].includes(call.method),
	);
}

async function refusal(promise: Promise<unknown>): Promise<ToolError> {
	const error = await promise.then(
		() => {
			throw new Error("expected the call to be refused");
		},
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(ToolError);
	return error as ToolError;
}

describe("proposal list", () => {
	it("チャンネルの repo の提案を新しい順に状態と一緒に返し、design-decisions.md を添える", async () => {
		insertProposal({ issue: 11, createdAt: NOW - 2000 });
		insertProposal({ issue: 12, status: "adopted", createdAt: NOW - 1000 });
		insertProposal({ issue: 13, repo: "omni-stove/other" });

		const output = (await run({ operation: "list" })) as ListProposalsOutput;

		expect(output).toEqual({
			repo: REPO,
			proposals: [
				{
					issue: 12,
					title: "提案 12",
					url: `https://github.com/${REPO}/issues/12`,
					status: "adopted",
					decided_by: "bob-gh",
					proposed_at: new Date(NOW - 1000).toISOString(),
				},
				{
					issue: 11,
					title: "提案 11",
					url: `https://github.com/${REPO}/issues/11`,
					status: "proposed",
					decided_by: null,
					proposed_at: new Date(NOW - 2000).toISOString(),
				},
			],
			design_decisions: EXISTING,
			design_decisions_truncated: false,
		});
		expect(writes()).toEqual([]);
	});

	it("Issue を読めない提案も題名なしで返す", async () => {
		insertProposal({ issue: 11 });
		fake.issues.delete(`${REPO}#11`);
		const output = (await run({ operation: "list" })) as ListProposalsOutput;
		expect(output.proposals).toEqual([
			expect.objectContaining({ issue: 11, title: null, url: null }),
		]);
	});
});

describe("proposal adopt", () => {
	it("ボタンと同じく planning ラベルを付け、呼んだ人の GitHub login で adopted にする", async () => {
		insertProposal({ issue: 11 });

		const output = (await run({
			operation: "adopt",
			issue: 11,
		})) as AnswerProposalOutput;

		expect(output.reply).toBe(
			`${REPO}#11 の提案を採用しました。計画を始めます`,
		);
		expect(writes()).toEqual([
			{
				method: "addLabels",
				input: { repo: REPO, issue: 11, labels: ["planning"] },
			},
		]);
		expect(rowOf(11)).toEqual({
			status: "adopted",
			decided_at: NOW,
			decided_by: "alice-gh",
		});
	});

	it("ラベルを GitHub に断られたら proposed に戻して理由を返す", async () => {
		insertProposal({ issue: 11 });
		fake.github.addLabels = async () => {
			throw new GitHubError(
				"ラベルの追加",
				"ラベルの追加に失敗しました: 権限がありません",
				403,
				"addLabels → 403",
			);
		};
		const error = await refusal(run({ operation: "adopt", issue: 11 }));
		expect(error.final).toBe(true);
		expect(error.message).toContain("採用できませんでした");
		expect(rowOf(11)).toEqual({
			status: "proposed",
			decided_at: null,
			decided_by: null,
		});
	});

	it("無い番号はモデルが直せるように repo を添えて断る", async () => {
		const error = await refusal(run({ operation: "adopt", issue: 99 }));
		expect(error.final).toBe(false);
		expect(error.message).toContain(`${REPO}#99`);
	});
});

describe("proposal reject", () => {
	it("non-goal を足す PR を出し、同じ 1 行を Issue にコメントして rejected にする", async () => {
		insertProposal({ issue: 11 });

		const output = (await run({
			operation: "reject",
			issue: 11,
			heading: "通知",
			line: `- ${LINE}`,
		})) as AnswerProposalOutput;

		const url = `https://github.com/${REPO}/pull/101`;
		expect(output).toEqual({
			reply: `${REPO}#11 の提案を不採用にしました。設計で採らなかった案に理由を 1 行足す PR を出しました: ${url}`,
			pull_request_url: url,
		});
		expect(rowOf(11)).toEqual({
			status: "rejected",
			decided_at: NOW,
			decided_by: "alice-gh",
		});
		expect(writes().map((call) => call.method)).toEqual([
			"createBranch",
			"commitFile",
			"createPullRequest",
			"commentOnIssue",
		]);
		const commit = fake.calls.find((call) => call.method === "commitFile");
		expect((commit?.input as { content: string } | undefined)?.content).toBe(
			[
				"# 設計で採らなかった案",
				"",
				"## 通知",
				"",
				"- **通知を既読にしない。** 既読は人が付ける",
				`- ${LINE}`,
				"",
			].join("\n"),
		);
		const pull = fake.calls.find((call) => call.method === "createPullRequest");
		expect((pull?.input as { body: string } | undefined)?.body).toContain(
			"Closes #11",
		);
		expect(fake.calls.at(-1)).toEqual({
			method: "commentOnIssue",
			input: { repo: REPO, issue: 11, body: rejectionComment(LINE, false) },
		});
		expect(rejectionComment(LINE, false).slice(0, 500)).toContain(LINE);
	});

	it("カードの不採用で理由を待っている提案は、押した人を残して rejected にする", async () => {
		insertProposal({ issue: 11, status: "rejecting" });
		await run({ operation: "reject", issue: 11, heading: "通知", line: LINE });
		expect(rowOf(11)).toEqual({
			status: "rejected",
			decided_at: NOW - 1000,
			decided_by: "bob-gh",
		});
	});

	it("同じ non-goal がすでにあれば PR を出さず、理由をコメントして閉じる", async () => {
		insertProposal({ issue: 11 });
		const existing = "**通知を既読にしない。** 既読は人が付ける";

		const output = (await run({
			operation: "reject",
			issue: 11,
			line: existing,
			already_recorded: true,
		})) as AnswerProposalOutput;

		expect(output.pull_request_url).toBeUndefined();
		expect(writes()).toEqual([
			{
				method: "closeIssue",
				input: { repo: REPO, issue: 11, reason: "not_planned" },
			},
			{
				method: "commentOnIssue",
				input: {
					repo: REPO,
					issue: 11,
					body: rejectionComment(existing, true),
				},
			},
		]);
		expect(rowOf(11)).toEqual({
			status: "rejected",
			decided_at: NOW,
			decided_by: "alice-gh",
		});
	});

	it("すでにある non-goal を閉じたあとコメントに失敗しても rejected のままにし、手でコメントするよう返す", async () => {
		insertProposal({ issue: 11 });
		fake.failComment.push(
			new GitHubError(
				"コメント",
				"コメントに失敗しました: 一時的なエラー",
				502,
				"commentOnIssue → 502",
			),
		);
		const output = (await run({
			operation: "reject",
			issue: 11,
			line: "**通知を既読にしない。** 既読は人が付ける",
			already_recorded: true,
		})) as AnswerProposalOutput;
		expect(output.reply).toContain("Issue に理由をコメントできませんでした");
		expect(rowOf(11)).toMatchObject({ status: "rejected" });
	});

	it("すでにある non-goal を閉じられなければ元の状態に戻し、コメントもしない", async () => {
		insertProposal({ issue: 11 });
		fake.github.closeIssue = async () => {
			throw new GitHubError(
				"Issue を閉じる",
				"Issue を閉じられませんでした: 一時的なエラー",
				502,
				"closeIssue → 502",
			);
		};
		await expect(
			run({
				operation: "reject",
				issue: 11,
				line: "**通知を既読にしない。** 既読は人が付ける",
				already_recorded: true,
			}),
		).rejects.toBeInstanceOf(GitHubError);
		expect(rowOf(11)).toMatchObject({ status: "proposed" });
		expect(
			fake.calls.filter((call) => call.method === "commentOnIssue"),
		).toEqual([]);
	});

	it("PR を出せなければ元の状態に戻し、コメントもしない", async () => {
		insertProposal({ issue: 11, status: "rejecting" });
		fake.github.createPullRequest = async () => {
			throw new GitHubError(
				"PR の作成",
				"PR の作成に失敗しました: 一時的なエラー",
				502,
				"createPullRequest → 502",
			);
		};
		await expect(
			run({ operation: "reject", issue: 11, heading: "通知", line: LINE }),
		).rejects.toBeInstanceOf(GitHubError);
		expect(rowOf(11)).toEqual({
			status: "rejecting",
			decided_at: NOW - 1000,
			decided_by: "bob-gh",
		});
		expect(
			fake.calls.filter((call) => call.method === "commentOnIssue"),
		).toEqual([]);
	});

	it("PR を出したあとコメントに失敗しても rejected のままにし、手でコメントするよう返す", async () => {
		insertProposal({ issue: 11 });
		fake.failComment.push(
			new GitHubError(
				"コメント",
				"コメントに失敗しました: 一時的なエラー",
				502,
				"commentOnIssue → 502",
			),
		);
		const output = (await run({
			operation: "reject",
			issue: 11,
			heading: "通知",
			line: LINE,
		})) as AnswerProposalOutput;
		expect(output.pull_request_url).toBe(`https://github.com/${REPO}/pull/101`);
		expect(output.reply).toContain("Issue に理由をコメントできませんでした");
		expect(rowOf(11)).toMatchObject({ status: "rejected" });
	});

	it.each([
		["line が無い", { heading: "通知" }],
		[
			"line が太字の文で始まらない",
			{ heading: "通知", line: "通知をまとめない" },
		],
		["line が 2 行", { heading: "通知", line: `${LINE}\n${LINE}` }],
		["見出しが無い", { line: LINE }],
		["見出しに ## が付いている", { heading: "## 通知", line: LINE }],
	])("%s入力はモデルに直させ、何も書かない", async (_name, fields) => {
		insertProposal({ issue: 11 });
		const error = await refusal(
			run({ operation: "reject", issue: 11, ...fields }),
		);
		expect(error.final).toBe(false);
		expect(writes()).toEqual([]);
		expect(rowOf(11)).toMatchObject({ status: "proposed" });
	});
});

describe("proposal の断り", () => {
	it.each([
		["list", { operation: "list" }],
		["adopt", { operation: "adopt", issue: 11 }],
		["reject", { operation: "reject", issue: 11, heading: "通知", line: LINE }],
	] as const)("GitHub と連携していない人の %s は断る", async (_name, input) => {
		insertProposal({ issue: 11 });
		const error = await refusal(run(input as ProposalInput, mallory));
		expect(error.final).toBe(true);
		expect(error.message).toBe(userWords("ja").notRegistered);
		expect(fake.calls).toEqual([]);
		expect(rowOf(11)).toMatchObject({ status: "proposed" });
	});

	it.each([
		["adopted", "この提案はすでに採用されています"],
		["rejected", "この提案はすでに不採用になっています"],
		["expired", "この提案は返事がなかったので閉じられています"],
	])("%s の提案の不採用は断り、何も書かない", async (status, message) => {
		insertProposal({ issue: 11, status });
		const error = await refusal(
			run({ operation: "reject", issue: 11, heading: "通知", line: LINE }, bob),
		);
		expect(error.final).toBe(true);
		expect(error.message).toBe(message);
		expect(writes()).toEqual([]);
		expect(rowOf(11)).toMatchObject({ status });
	});

	it.each([
		["adopted", "この提案はすでに採用されています"],
		["rejecting", "この提案はすでに不採用にされ、理由を待っています"],
		["rejected", "この提案はすでに不採用になっています"],
		["expired", "この提案は返事がなかったので閉じられています"],
	])("%s の提案の採用は断り、何も書かない", async (status, message) => {
		insertProposal({ issue: 11, status });
		const error = await refusal(run({ operation: "adopt", issue: 11 }));
		expect(error.final).toBe(true);
		expect(error.message).toBe(message);
		expect(writes()).toEqual([]);
		expect(rowOf(11)).toMatchObject({ status });
	});

	it("ほかの repo の提案には触れない", async () => {
		insertProposal({ issue: 11, repo: "omni-stove/other" });
		const error = await refusal(run({ operation: "adopt", issue: 11 }));
		expect(error.final).toBe(false);
		expect(writes()).toEqual([]);
	});

	it("知らない operation は断る", async () => {
		const error = await refusal(
			run({ operation: "close" } as unknown as ProposalInput),
		);
		expect(error.final).toBe(false);
	});
});
