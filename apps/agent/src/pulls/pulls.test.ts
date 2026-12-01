import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import { listPullRequestsTool } from "../conversation/tools/list-pull-requests";
import { REFIX_COMMIT_MESSAGE } from "../decisions/github-asks";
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
	OpenPullRequest,
	PullRequestsPost,
	RepoName,
	ToolContext,
} from "../types";
import { handleRefixAction } from "./actions";
import { parseRefixAction, pullRequestsCard } from "./card";
import { refixPullRequest } from "./refix";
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
		draft: false,
		crossRepository: false,
		mergeable: "mergeable",
		reviewDecision: "review_required",
		checks: "success",
		headMessage: "通知設定を1画面にまとめる",
		headCommittedAt: 1_000,
		stalled: null,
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

	it("head がやり直しの空コミットなら、コンフリクトが残っていても修正中とみなす", () => {
		const refixing = pull({
			mergeable: "conflicting",
			headMessage: REFIX_COMMIT_MESSAGE,
			checks: "pending",
		});
		expect(conditionOf(refixing)).toBe("refixing");
		for (const checks of ["success", "failure"] as const) {
			const finished = { ...refixing, checks };
			expect(conditionOf(finished)).toBe("conflict");
			expect(canRefix(finished)).toBe(true);
		}
		expect(canRefix(refixing)).toBe(false);
		expect(
			conditionOf({
				...refixing,
				stalled: { stall: "conflict", at: 2_000 },
			}),
		).toBe("conflict");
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
		const tool = listPullRequestsTool({ github, repo });
		new ToolRegistry().register(tool);
		const output = await tool.run({}, {} as ToolContext);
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
});

describe("refixPullRequest", () => {
	function setup(pulls: OpenPullRequest[]) {
		const fake = fakeGitHubOperations();
		fake.repoPulls.set(repo, pulls);
		const deps = { github: fake.github, users: fakeUsers(), channels };
		return { ...fake, deps };
	}

	it("止まっている PR にやり直しの空コミットを push する", async () => {
		const { deps, calls } = setup([pull({ mergeable: "conflicting" })]);
		const outcome = await refixPullRequest(deps, {
			payload: { repo, pull: 12 },
			user: alice,
			channel,
		});
		expect(outcome.kind).toBe("started");
		expect(calls.at(-1)).toEqual({
			method: "pushEmptyCommit",
			input: { repo, pull: 12, message: REFIX_COMMIT_MESSAGE },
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
	])("%s は push せずに断る", async (_, override, kind) => {
		const { deps, calls } = setup([pull({ mergeable: "conflicting" })]);
		const outcome = await refixPullRequest(deps, {
			payload: { repo, pull: 12 },
			user: alice,
			channel,
			...override,
		});
		expect(outcome.kind).toBe(kind);
		expect(calls.map((c) => c.method)).not.toContain("pushEmptyCommit");
	});

	it("もう動き出した PR と、やり直し中の PR は断る", async () => {
		const { deps } = setup([
			pull({ number: 12 }),
			pull({
				number: 13,
				mergeable: "conflicting",
				headMessage: REFIX_COMMIT_MESSAGE,
				checks: "pending",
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

	it("GitHub が push を断ったら理由を返す", async () => {
		const { deps, github } = setup([pull({ mergeable: "conflicting" })]);
		github.pushEmptyCommit = async () => {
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
