import type Anthropic from "@anthropic-ai/sdk";
import type { CardElement } from "chat";
import { describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import type { MessagesClient } from "../conversation/conversation";
import { ToolError } from "../conversation/errors";
import { listPullRequestsTool } from "../conversation/tools/list-pull-requests";
import { refixRequest } from "../decisions/github-asks";
import { readBotComment } from "../github-events/bot-comments";
import type { QuestionActionEvent } from "../questions/actions";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	mallory,
} from "../questions/thread.test-helper";
import { ToolRegistry } from "../tools";
import type {
	ChannelResolver,
	MergedPullRequest,
	OpenPullRequest,
	PullRequestsPost,
	RepoName,
	ToolContext,
} from "../types";
import { NOT_REGISTERED_REASON } from "../users/access";
import { handleRefixAction } from "./actions";
import {
	mergedPullRequestsCard,
	parseRefixAction,
	pullRequestsCard,
	stalledPullRequestCard,
} from "./card";
import { postMergedPullRequests, postOpenPullRequests } from "./digest";
import { refixPullRequest } from "./refix";
import { notifyStalledPullRequest } from "./stalled";
import { byUrgency, canRefix, conditionOf } from "./status";

const repo: RepoName = "omni-stove/agent";
const channel: ChatChannel = { platform: "slack", channelId: "C1" };
const channels: ChannelResolver = {
	resolve: (c) => (c.channelId === "C1" ? repo : null),
};

/** A PR that is open, mergeable, passing CI and waiting for review; override what a test is about. */
function pull(overrides: Partial<OpenPullRequest> = {}): OpenPullRequest {
	const number = overrides.number ?? 12;
	return {
		repo,
		number,
		title: `PR ${number}`,
		url: `https://github.com/${repo}/pull/${number}`,
		author: "omni-stove-agent[bot]",
		assignees: [],
		reviewers: [],
		draft: false,
		crossRepository: false,
		mergeable: "mergeable",
		reviewDecision: "review_required",
		checks: "success",
		headCommittedAt: 1_000,
		stalled: null,
		fixRequested: false,
		updatedAt: 1_000,
		...overrides,
	};
}

interface CardButton {
	id: string;
	label: string;
	value?: string;
}

function walk(node: unknown, visit: (node: Record<string, unknown>) => void) {
	if (typeof node !== "object" || node === null) {
		return;
	}
	const record = node as Record<string, unknown>;
	visit(record);
	if (Array.isArray(record.children)) {
		for (const child of record.children) {
			walk(child, visit);
		}
	}
}

function buttons(card: CardElement): CardButton[] {
	const found: CardButton[] = [];
	walk(card, (node) => {
		if (node.type === "button") {
			found.push(node as unknown as CardButton);
		}
	});
	return found;
}

function texts(card: CardElement): string {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "text" && typeof node.content === "string") {
			found.push(node.content);
		}
	});
	return found.join("\n");
}

describe("conditionOf", () => {
	it("CI Gate のコメントは head のコミット以降に書かれたものだけを数える", () => {
		const stalled = { stall: "fix_gave_up" as const, at: 2_000 };
		expect(conditionOf(pull({ stalled }))).toBe("fix_gave_up");
		expect(conditionOf(pull({ stalled, headCommittedAt: 3_000 }))).toBe(
			"review_waiting",
		);
	});

	it("GitHub がコンフリクトと言う PR は CI Gate のコメントが無くても止まっているとみなす", () => {
		const conflicting = pull({ mergeable: "conflicting" });
		expect(conditionOf(conflicting)).toBe("conflict");
		expect(canRefix(conflicting)).toBe(true);
	});

	it("修正の依頼が実行中なら、コンフリクトや CI Gate の停止コメントが残っていても修正中とみなす", () => {
		const refixing = pull({
			mergeable: "conflicting",
			stalled: { stall: "conflict", at: 2_000 },
			fixRequested: true,
		});
		expect(conditionOf(refixing)).toBe("refixing");
		expect(canRefix(refixing)).toBe(false);
		const finished = { ...refixing, fixRequested: false };
		expect(conditionOf(finished)).toBe("conflict");
		expect(canRefix(finished)).toBe(true);
	});

	it("fork のブランチの PR には「修正をやり直す」を出さない", () => {
		expect(
			canRefix(pull({ mergeable: "conflicting", crossRepository: true })),
		).toBe(false);
	});

	it("止まっている PR を先に、同じ状態の中では GitHub の順のまま並べる", () => {
		const sorted = byUrgency([
			pull({ number: 1, reviewDecision: "approved" }),
			pull({ number: 2, checks: "pending" }),
			pull({ number: 3, mergeable: "conflicting" }),
			pull({ number: 4, checks: "pending" }),
		]);
		expect(sorted.map((p) => p.number)).toEqual([3, 2, 4, 1]);
	});
});

describe("readBotComment", () => {
	it("CI Gate のマーカーの読み取りは切り出す前と変わらない", () => {
		expect(
			readBotComment({
				body: "<!-- agent-fix-conflict -->\nコンフリクトを解消できませんでした",
				onPullRequest: true,
				id: 5,
				url: "https://github.com/omni-stove/agent/pull/7#issuecomment-5",
			}),
		).toMatchObject({ kind: "stalled", stall: "conflict" });
	});
});

describe("pullRequestsCard", () => {
	it("止まっている PR を先に並べ、push できるものにだけボタンを出す", () => {
		const post: PullRequestsPost = {
			kind: "pull_requests",
			repo,
			pulls: [
				pull({ number: 1 }),
				pull({ number: 2, mergeable: "conflicting" }),
				pull({ number: 3, mergeable: "conflicting", crossRepository: true }),
			],
			totalCount: 25,
		};
		const card = pullRequestsCard(post);
		const shown = texts(card);
		expect(shown.indexOf("#2 ")).toBeLessThan(shown.indexOf("#1 "));
		expect(shown).toContain("ほか 22 件");
		const found = buttons(card);
		expect(found.map((b) => b.label)).toEqual(["#2 の修正をやり直す"]);
		expect(parseRefixAction(found[0]?.id ?? "", found[0]?.value)).toEqual({
			repo,
			pull: 2,
		});
	});

	it("open な PR が無ければそう書く", () => {
		const card = pullRequestsCard({
			kind: "pull_requests",
			repo,
			pulls: [],
			totalCount: 0,
		});
		expect(texts(card)).toContain("open な PR はありません");
		expect(buttons(card)).toEqual([]);
	});

	it("壊れた値や他のボタンは読まない", () => {
		expect(parseRefixAction("pulls:refix:2", "{")).toBeNull();
		expect(
			parseRefixAction("pulls:refix:2", JSON.stringify({ repo, pull: 0 })),
		).toBeNull();
		expect(
			parseRefixAction("decision:1", JSON.stringify({ repo, pull: 2 })),
		).toBeNull();
	});
});

describe("list_pull_requests", () => {
	it("tool として登録でき、状態を添えた一覧をモデルに返し、カードを posts で出す", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [
			pull({ number: 1 }),
			pull({ number: 2, mergeable: "conflicting" }),
		]);
		const tool = listPullRequestsTool({ github, users: fakeUsers(), repo });
		new ToolRegistry().register(tool);
		const output = await tool.run({}, { user: alice } as ToolContext);
		expect(output.total_count).toBe(2);
		expect(output.pulls.map((p) => [p.number, p.refixable])).toEqual([
			[2, true],
			[1, false],
		]);
		expect(output.pulls[0]?.condition).toContain("コンフリクト");
		expect(output.posts).toEqual([
			{
				kind: "pull_requests",
				repo,
				pulls: repoPulls.get(repo),
				totalCount: 2,
			},
		]);
	});

	it("未登録のユーザーには PR を読まずに断る", async () => {
		const { github, repoPulls, calls } = fakeGitHubOperations();
		repoPulls.set(repo, [pull({ number: 1 })]);
		const tool = listPullRequestsTool({ github, users: fakeUsers(), repo });
		const listing = tool.run({}, { user: mallory } as ToolContext);
		await expect(listing).rejects.toThrow(ToolError);
		await expect(listing).rejects.toThrow(NOT_REGISTERED_REASON);
		expect(calls).toEqual([]);
	});
});

describe("postOpenPullRequests", () => {
	const other: RepoName = "omni-stove/shooter";

	it("紐付いたチャンネルごとに open な PR のカードを出し、PR が無い repo のチャンネルには出さない", async () => {
		const { github, repoPulls, calls } = fakeGitHubOperations();
		repoPulls.set(repo, [pull({ number: 1 })]);
		const posted: [ChatChannel, CardElement][] = [];
		const report = await postOpenPullRequests({
			github,
			users: fakeUsers(),
			channels: [
				{ platform: "slack", channelId: "C1", repo },
				{ platform: "slack", channelId: "C2", repo },
				{ platform: "slack", channelId: "C3", repo: other },
			],
			post: async (c, card) => {
				posted.push([c, card]);
			},
		});
		expect(report).toEqual({ posted: 2, empty: 1, failures: 0 });
		expect(posted.map(([c]) => c.channelId)).toEqual(["C1", "C2"]);
		expect(posted[0]?.[1]).toEqual(
			pullRequestsCard({
				kind: "pull_requests",
				repo,
				pulls: [pull({ number: 1 })],
				totalCount: 1,
				mentions: {},
			}),
		);
		expect(
			calls.filter((call) => call.method === "listOpenPullRequests"),
		).toHaveLength(2);
	});

	it("1つのチャンネルで投稿に失敗しても、残りのチャンネルには出す", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [pull({ number: 1 })]);
		repoPulls.set(other, [pull({ number: 2, repo: other })]);
		const posted: string[] = [];
		const report = await postOpenPullRequests({
			github,
			users: fakeUsers(),
			channels: [
				{ platform: "slack", channelId: "C1", repo },
				{ platform: "slack", channelId: "C3", repo: other },
			],
			post: async (c) => {
				if (c.channelId === "C1") {
					throw new Error("channel_not_found");
				}
				posted.push(c.channelId);
			},
		});
		expect(report).toEqual({ posted: 1, empty: 0, failures: 1 });
		expect(posted).toEqual(["C3"]);
	});

	it("PR ごとに担当とレビュー依頼中の人を、登録済みならメンションし、未登録なら @login で出す", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [
			pull({
				number: 1,
				assignees: ["Alice-GH"],
				reviewers: ["bob-gh", "carol"],
			}),
			pull({ number: 2 }),
		]);
		const posted: CardElement[] = [];
		await postOpenPullRequests({
			github,
			users: fakeUsers(),
			channels: [{ platform: "slack", channelId: "C1", repo }],
			post: async (_, card) => {
				posted.push(card);
			},
		});
		const text = JSON.stringify(posted[0]);
		expect(text).toContain("担当: <@U1>　レビュー: <@U2> @carol");
		expect(text).not.toMatch(/#2 PR 2[^"]*担当/);
	});

	it("登録済みユーザーを読めなくても、メンションなしでカードを出す", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [pull({ number: 1, assignees: ["alice-gh"] })]);
		const posted: CardElement[] = [];
		const report = await postOpenPullRequests({
			github,
			users: {
				findByGitHubLogins: async () => {
					throw new Error("D1_ERROR");
				},
			},
			channels: [{ platform: "slack", channelId: "C1", repo }],
			post: async (_, card) => {
				posted.push(card);
			},
		});
		expect(report.posted).toBe(1);
		expect(JSON.stringify(posted[0])).toContain("担当: @alice-gh");
	});
});

describe("postMergedPullRequests", () => {
	const other: RepoName = "omni-stove/shooter";
	// 2026-12-01 8:00 JST to 2026-12-02 8:00 JST.
	const window = {
		period: "daily",
		since: Date.parse("2026-11-30T23:00:00Z"),
		until: Date.parse("2026-12-01T23:00:00Z"),
	} as const;

	function answering(text: string | null): MessagesClient & {
		asked: string[];
	} {
		const asked: string[] = [];
		return {
			asked,
			async create(request) {
				asked.push(String(request.messages[0]?.content));
				return {
					model: request.model,
					content: text === null ? [] : [{ type: "text", text }],
					usage: { input_tokens: 10, output_tokens: 3 },
				} as unknown as Anthropic.Messages.Message;
			},
		};
	}

	function merged(
		number: number,
		mergedAt: string,
		overrides: Partial<MergedPullRequest> = {},
	): MergedPullRequest {
		return {
			repo,
			number,
			title: `PR ${number}`,
			url: `https://github.com/${repo}/pull/${number}`,
			author: "alice-gh",
			mergedAt: Date.parse(mergedAt),
			...overrides,
		};
	}

	it("期間内に merge された PR の件数と要約と一覧のリンクを出し、1件も無い repo のチャンネルには出さない", async () => {
		const { github, repoMerged, calls } = fakeGitHubOperations();
		repoMerged.set(repo, [
			merged(3, "2026-12-01T05:00:00Z", { title: "通知設定をまとめる" }),
			merged(2, "2026-12-01T01:00:00Z"),
			merged(1, "2026-11-30T22:59:59Z"),
		]);
		repoMerged.set(other, [merged(9, "2026-11-29T00:00:00Z", { repo: other })]);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const messages = answering("• 通知の設定を1か所にまとめた\n");
		const posted: [ChatChannel, CardElement][] = [];
		const report = await postMergedPullRequests({
			github,
			messages,
			window,
			channels: [
				{ platform: "slack", channelId: "C1", repo },
				{ platform: "slack", channelId: "C2", repo },
				{ platform: "slack", channelId: "C3", repo: other },
			],
			post: async (c, card) => {
				posted.push([c, card]);
			},
		});
		expect(report).toEqual({ posted: 2, empty: 1, failures: 0 });
		expect(posted.map(([c]) => c.channelId)).toEqual(["C1", "C2"]);
		expect(messages.asked).toEqual(["- PR 2\n- 通知設定をまとめる"]);
		const card = posted[0]?.[1] as CardElement;
		expect(JSON.stringify(card)).toContain(
			`${repo} の前回からの merge（2 件）`,
		);
		expect(texts(card).split("\n")).toEqual([
			"12/1（火）8:00 〜 12/2（水）8:00",
			"• 通知の設定を1か所にまとめた",
			`一覧: https://github.com/${repo}/pulls?q=${encodeURIComponent("is:pr is:merged merged:2026-11-30T23:00:00Z..2026-12-01T22:59:59Z")}`,
		]);
		expect(
			calls.filter((call) => call.method === "listMergedPullRequests"),
		).toHaveLength(2);
	});

	it("要約が作れなくても件数とリンクは出す", async () => {
		const { github, repoMerged } = fakeGitHubOperations();
		repoMerged.set(repo, [merged(1, "2026-12-01T01:00:00Z")]);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const posted: CardElement[] = [];
		await postMergedPullRequests({
			github,
			messages: answering(null),
			window,
			channels: [{ platform: "slack", channelId: "C1", repo }],
			post: async (_, card) => {
				posted.push(card);
			},
		});
		expect(texts(posted[0] as CardElement)).toContain(
			"内容の要約は作れませんでした",
		);
	});

	it("1つのチャンネルで投稿に失敗しても、残りのチャンネルには出す", async () => {
		const { github, repoMerged } = fakeGitHubOperations();
		repoMerged.set(repo, [merged(1, "2026-12-01T01:00:00Z")]);
		repoMerged.set(other, [merged(2, "2026-12-01T01:00:00Z", { repo: other })]);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const posted: string[] = [];
		vi.spyOn(console, "log").mockImplementation(() => {});
		const report = await postMergedPullRequests({
			github,
			messages: answering("• 直した"),
			window,
			channels: [
				{ platform: "slack", channelId: "C1", repo },
				{ platform: "slack", channelId: "C3", repo: other },
			],
			post: async (c) => {
				if (c.channelId === "C1") {
					throw new Error("channel_not_found");
				}
				posted.push(c.channelId);
			},
		});
		expect(report).toEqual({ posted: 1, empty: 0, failures: 1 });
		expect(posted).toEqual(["C3"]);
	});

	it("週次は今週の merge と見出しを付ける", () => {
		const card = mergedPullRequestsCard({
			...window,
			period: "weekly",
			repo,
			totalCount: 45,
			gist: "• 直した",
		});
		expect(JSON.stringify(card)).toContain(`${repo} の今週の merge（45 件）`);
	});
});

describe("notifyStalledPullRequest", () => {
	const notice = {
		repo,
		prNumber: 12,
		stall: "conflict" as const,
		runId: "66",
		runUrl: "https://github.com/omni-stove/agent/actions/runs/66",
	};
	const conflicting = pull({
		author: "alice-gh",
		assignees: ["carol"],
		reviewers: ["bob-gh"],
		stalled: { stall: "conflict", at: 2_000 },
	});

	it("repo に紐付いたチャンネルの直下に、作者と担当をメンションしてボタン付きのカードを出す", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [conflicting]);
		const posted: [ChatChannel, CardElement][] = [];
		const outcome = await notifyStalledPullRequest(
			{
				github,
				users: fakeUsers(),
				channels: [
					{ platform: "slack", channelId: "C1", repo: "Omni-Stove/Agent" },
					{ platform: "slack", channelId: "C3", repo: "omni-stove/shooter" },
				],
				post: async (c, card) => {
					posted.push([c, card]);
				},
			},
			notice,
		);
		expect(outcome).toEqual({ kind: "posted", channels: 1, failures: 0 });
		expect(posted.map(([c]) => c.channelId)).toEqual(["C1"]);
		const card = posted[0]?.[1] as CardElement;
		expect(texts(card)).toContain(
			"<@U1> @carol 自動修正では直せませんでした。手で直してください。",
		);
		expect(texts(card)).toContain("🔴 コンフリクトで止まっている");
		expect(texts(card)).toContain("レビュー: <@U2>");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"#12 の修正をやり直す",
		]);
	});

	it("紐付いたチャンネルが無ければ PR を読まずに何も出さない", async () => {
		const { github, calls } = fakeGitHubOperations();
		const outcome = await notifyStalledPullRequest(
			{
				github,
				users: fakeUsers(),
				channels: [
					{ platform: "slack", channelId: "C3", repo: "omni-stove/shooter" },
				],
				post: async () => {
					throw new Error("must not post");
				},
			},
			notice,
		);
		expect(outcome).toEqual({ kind: "unbound" });
		expect(calls).toEqual([]);
	});

	it.each<[string, OpenPullRequest[], string]>([
		["閉じた PR", [], "closed"],
		[
			"その後 push されて動いている PR",
			[{ ...conflicting, headCommittedAt: 3_000, mergeable: "mergeable" }],
			"moving",
		],
	])("%s には出さない", async (_, pulls, kind) => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, pulls);
		const outcome = await notifyStalledPullRequest(
			{
				github,
				users: fakeUsers(),
				channels: [{ platform: "slack", channelId: "C1", repo }],
				post: async () => {
					throw new Error("must not post");
				},
			},
			notice,
		);
		expect(outcome).toEqual({ kind });
	});

	it("一部のチャンネルで失敗しても残りに出し、すべて失敗したときだけ投げる", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [conflicting]);
		const deps = {
			github,
			users: fakeUsers(),
			channels: [
				{ platform: "slack" as const, channelId: "C1", repo },
				{ platform: "slack" as const, channelId: "C2", repo },
			],
		};
		expect(
			await notifyStalledPullRequest(
				{
					...deps,
					post: async (c) => {
						if (c.channelId === "C1") {
							throw new Error("channel_not_found");
						}
					},
				},
				notice,
			),
		).toEqual({ kind: "posted", channels: 1, failures: 1 });
		await expect(
			notifyStalledPullRequest(
				{
					...deps,
					post: async () => {
						throw new Error("invalid_auth");
					},
				},
				notice,
			),
		).rejects.toThrow("invalid_auth");
	});
});

describe("stalledPullRequestCard", () => {
	it("fork の PR にはボタンを出さず、作者も担当もいなければ呼びかけだけにする", () => {
		const card = stalledPullRequestCard(
			pull({
				author: null,
				crossRepository: true,
				mergeable: "conflicting",
			}),
			{},
		);
		expect(texts(card)).toContain(
			"自動修正では直せませんでした。手で直してください。",
		);
		expect(buttons(card)).toEqual([]);
	});

	it("作者と担当が同じ人なら1度だけ呼ぶ", () => {
		const card = stalledPullRequestCard(
			pull({
				author: "Alice-GH",
				assignees: ["alice-gh"],
				mergeable: "conflicting",
			}),
			{},
		);
		expect(texts(card)).toContain("@Alice-GH 自動修正では直せませんでした。");
	});
});

describe("refixPullRequest", () => {
	function setup(pulls: OpenPullRequest[]) {
		const fake = fakeGitHubOperations();
		fake.repoPulls.set(repo, pulls);
		const deps = { github: fake.github, users: fakeUsers(), channels };
		return { ...fake, deps };
	}

	it("止まっている PR の修正を fix-request.yml に頼む", async () => {
		const { deps, calls } = setup([pull({ mergeable: "conflicting" })]);
		const outcome = await refixPullRequest(deps, {
			payload: { repo, pull: 12 },
			user: alice,
			channel,
		});
		expect(outcome.kind).toBe("started");
		expect(calls.at(-1)).toEqual({
			method: "requestFix",
			input: { repo, pull: 12, request: refixRequest(null) },
		});
	});

	it.each([
		["未登録の人", { user: mallory }, "unregistered"],
		[
			"他の repo の PR",
			{ payload: { repo: "acme/x" as RepoName, pull: 12 } },
			"rejected",
		],
		[
			"紐付いていないチャンネル",
			{ channel: { platform: "slack", channelId: "C9" } as ChatChannel },
			"rejected",
		],
		["閉じた PR", { payload: { repo, pull: 99 } }, "rejected"],
	])("%s は修正を頼まずに断る", async (_, override, kind) => {
		const { deps, calls } = setup([pull({ mergeable: "conflicting" })]);
		const outcome = await refixPullRequest(deps, {
			payload: { repo, pull: 12 },
			user: alice,
			channel,
			...override,
		});
		expect(outcome.kind).toBe(kind);
		expect(calls.map((c) => c.method)).not.toContain("requestFix");
	});

	it("もう動き出した PR と、やり直し中の PR は断る", async () => {
		const { deps } = setup([
			pull({ number: 12 }),
			pull({
				number: 13,
				mergeable: "conflicting",
				fixRequested: true,
			}),
		]);
		const press = (n: number) =>
			refixPullRequest(deps, {
				payload: { repo, pull: n },
				user: alice,
				channel,
			});
		await expect(press(12)).resolves.toMatchObject({
			kind: "rejected",
			reason: expect.stringContaining("止まっていません"),
		});
		await expect(press(13)).resolves.toMatchObject({
			kind: "rejected",
			reason: expect.stringContaining("もう修正をやり直しています"),
		});
	});

	it("GitHub が修正の依頼を断ったら理由を返す", async () => {
		const { deps, github } = setup([pull({ mergeable: "conflicting" })]);
		github.requestFix = async () => {
			throw forbidden();
		};
		await expect(
			refixPullRequest(deps, {
				payload: { repo, pull: 12 },
				user: alice,
				channel,
			}),
		).resolves.toMatchObject({
			kind: "failed",
			reason: expect.stringContaining("権限がありません"),
		});
	});
});

describe("handleRefixAction", () => {
	function event(actionId: string, value: string) {
		const posted: string[] = [];
		const told: string[] = [];
		const action: QuestionActionEvent = {
			actionId,
			value,
			user: { userId: alice.userId },
			threadId: "slack:C1:1.0",
			messageId: "m1",
			adapter: { name: "slack", editMessage: async () => undefined },
			thread: {
				post: async (message) => posted.push(message),
				postEphemeral: async (_, message) => told.push(message),
			},
		};
		return { action, posted, told };
	}
	const value = JSON.stringify({ repo, pull: 12 });

	it("始めたことを押した人の名前つきでスレッドに書く", async () => {
		const { action, posted } = event("pulls:refix:12", value);
		const handled = await handleRefixAction(action, async () => ({
			kind: "started",
			pull: pull(),
		}));
		expect(handled).toBe(true);
		expect(posted).toEqual([
			`🔄 PR #12 の修正をやり直します（<@${alice.userId}>）。CI と自動修正が走り直します: https://github.com/${repo}/pull/12`,
		]);
	});

	it("断った理由は押した人にだけ見せる", async () => {
		const { action, posted, told } = event("pulls:refix:12", value);
		await handleRefixAction(action, async () => ({
			kind: "rejected",
			reason: "PR #12 はもう閉じています",
		}));
		expect(posted).toEqual([]);
		expect(told).toEqual(["PR #12 はもう閉じています"]);
	});

	it("他のカードのボタンは扱わない", async () => {
		const { action } = event("handover:complete", "{}");
		await expect(
			handleRefixAction(action, async () => {
				throw new Error("not called");
			}),
		).resolves.toBe(false);
	});
});
