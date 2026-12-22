import type Anthropic from "@anthropic-ai/sdk";
import type { CardElement } from "chat";
import { describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import type { MessagesClient } from "../conversation/conversation";
import { ToolError } from "../conversation/errors";
import { postedRejection } from "../conversation/posted-error.test-helper";
import {
	type FixPullRequestDeps,
	fixPullRequest,
} from "../conversation/request-actions/fix-pull-request";
import { listPullRequestsTool } from "../conversation/tools/list-pull-requests";
import { pullFixRequest, refixRequest } from "../decisions/github-asks";
import { readBotComment } from "../github-events/bot-comments";
import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import {
	alice,
	bob,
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
	RunRecord,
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
		headSha: "0123abc",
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
				pull({ number: 1, title: "A -> B", assignees: ["alice-gh"] }),
				pull({ number: 2, mergeable: "conflicting" }),
				pull({ number: 3, mergeable: "conflicting", crossRepository: true }),
			],
			totalCount: 25,
		};
		const card = pullRequestsCard(post, "ja");
		expect(card.title).toBeUndefined();
		expect(card.children.slice(0, 3)).toEqual([
			{ type: "link", label: "PR 2", url: pull({ number: 2 }).url },
			{ type: "link", label: "PR 3", url: pull({ number: 3 }).url },
			{ type: "link", label: "A -＞ B", url: pull({ number: 1 }).url },
		]);
		expect(texts(card)).toContain("ほか 22 件");
		const found = buttons(card);
		expect(found.map((b) => b.label)).toEqual(["修正をやり直す: PR 2"]);
		expect(parseRefixAction(found[0]?.id ?? "", found[0]?.value)).toEqual({
			repo,
			pull: 2,
		});
	});

	it("ボタンに入る PR のタイトルを Slack の上限に収める", () => {
		const card = pullRequestsCard(
			{
				kind: "pull_requests",
				repo,
				pulls: [pull({ title: "😀".repeat(100), mergeable: "conflicting" })],
				totalCount: 1,
			},
			"ja",
		);
		const label = buttons(card)[0]?.label ?? "";
		expect(label).toContain("…");
		expect(label.length).toBeLessThanOrEqual(75);
	});

	it("open な PR が無ければそう書く", () => {
		const card = pullRequestsCard(
			{
				kind: "pull_requests",
				repo,
				pulls: [],
				totalCount: 0,
			},
			"ja",
		);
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
		const output = await tool.run({}, {
			user: alice,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		} as ToolContext);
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
		const listing = tool.run({}, {
			user: mallory,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		} as ToolContext);
		await expect(listing).rejects.toThrow(ToolError);
		await expect(postedRejection(listing)).resolves.toBe(NOT_REGISTERED_REASON);
		expect(calls).toEqual([]);
	});
});

describe("request の change の PR の修正", () => {
	const instruction = "保存ボタンを右寄せにする";

	function setup(pulls: OpenPullRequest[], active: RunRecord[] = []) {
		const fake = fakeGitHubOperations();
		fake.repoPulls.set(repo, pulls);
		for (const p of pulls) {
			fake.pulls.set(`${repo}#${p.number}`, [{ repo, number: 7 }]);
		}
		const deps: FixPullRequestDeps = {
			github: fake.github,
			runs: {
				async activeOn(input) {
					return active.filter((run) => run.issueNumber === input.issueNumber);
				},
			},
			repo,
		};
		const fix = (target: string | null) =>
			fixPullRequest(deps, {
				repo: target,
				pullNumber: 12,
				instruction,
				login: "alice-gh",
				locale: "ja",
			});
		return { ...fake, fix };
	}

	it("指示と依頼者を添えて fix-request.yml に PR の修正を頼む", async () => {
		const { fix, calls } = setup([pull()]);
		const output = await fix(null);
		expect(output.name).toBe("PR #12");
		expect(calls.at(-1)).toEqual({
			method: "requestFix",
			input: {
				repo,
				pull: 12,
				request: pullFixRequest(instruction, "alice-gh"),
			},
		});
	});

	it.each([
		["閉じた PR", [], "もう閉じています"],
		["fork の PR", [pull({ crossRepository: true })], "fork"],
		[
			"修正中の PR",
			[pull({ fixRequested: true })],
			"もう修正をやり直しています",
		],
	])("%s は頼まずに断る", async (_, pulls, reason) => {
		const { fix, calls } = setup(pulls);
		const run = fix(null);
		await expect(run).rejects.toThrow(ToolError);
		await expect(postedRejection(run)).resolves.toMatch(reason);
		expect(calls.map((c) => c.method)).not.toContain("requestFix");
	});

	it("閉じる Issue で worker が実行中なら断る", async () => {
		const running = {
			repo,
			issueNumber: 7,
			workflow: "issue-worker",
			runId: "99",
			status: "running",
		} as RunRecord;
		const { fix, calls } = setup([pull()], [running]);
		const run = fix(null);
		await expect(run).rejects.toThrow("issue-worker が実行中");
		expect(calls.map((c) => c.method)).not.toContain("requestFix");
	});

	it("ほかの repo の PR は、GitHub を読まずに断る", async () => {
		const { fix, calls } = setup([pull()]);
		await expect(fix("acme/other")).rejects.toThrow("このチャンネルの repo");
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
			pullRequestsCard(
				{
					kind: "pull_requests",
					repo,
					pulls: [pull({ number: 1 })],
					totalCount: 1,
				},
				"ja",
			),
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
});

describe("postMergedPullRequests", () => {
	const other: RepoName = "omni-stove/shooter";
	const window = {
		period: "daily",
		since: Date.parse("2026-11-30T23:00:00Z"),
		until: Date.parse("2026-12-01T23:00:00Z"),
	} as const;

	function answering(
		text: string | null,
		stopReason: Anthropic.Messages.StopReason = "end_turn",
	): MessagesClient & {
		asked: string[];
		systems: string[];
		requests: Parameters<MessagesClient["create"]>[0][];
	} {
		const asked: string[] = [];
		const systems: string[] = [];
		const requests: Parameters<MessagesClient["create"]>[0][] = [];
		return {
			asked,
			systems,
			requests,
			async create(request) {
				requests.push(request);
				asked.push(String(request.messages[0]?.content));
				systems.push(String(request.system));
				return {
					model: request.model,
					content: text === null ? [] : [{ type: "text", text }],
					stop_reason: stopReason,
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
		expect(card.title).toBeUndefined();
		expect(texts(card).split("\n")).toEqual(["• 通知の設定を1か所にまとめた"]);
		expect(card.children[0]).toEqual({
			type: "link",
			label: "前回からの merge（2 件）",
			url: `https://github.com/${repo}/pulls?q=${encodeURIComponent("is:pr is:merged merged:2026-11-30T23:00:00Z..2026-12-01T22:59:59Z")}`,
		});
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

	async function gistOf(messages: MessagesClient): Promise<string> {
		const { github, repoMerged } = fakeGitHubOperations();
		repoMerged.set(repo, [merged(1, "2026-12-01T01:00:00Z")]);
		const posted: CardElement[] = [];
		await postMergedPullRequests({
			github,
			messages,
			window,
			channels: [{ platform: "slack", channelId: "C1", repo }],
			post: async (_, card) => {
				posted.push(card);
			},
		});
		return texts(posted[0] as CardElement);
	}

	it("max_tokens で切れた要約は書き終わっていない最後の行を落として出す", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const text = await gistOf(
			answering(
				"• 予約を承認してから確定できる\n• 英語のスレッドでは",
				"max_tokens",
			),
		);
		expect(text.split("\n")).toEqual(["• 予約を承認してから確定できる"]);
		expect(warn).toHaveBeenCalled();
	});

	it("4点以上返ってきても先頭の3点だけを出す", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const text = await gistOf(answering("• 一\n• 二\n• 三\n• 四\n• 五"));
		expect(text.split("\n")).toEqual(["• 一", "• 二", "• 三"]);
	});

	it("max_tokens で切れた1行しか無ければ要約は作れなかったと出す", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const text = await gistOf(answering("• 会話から宿・店・", "max_tokens"));
		expect(text).toContain("内容の要約は作れませんでした");
		expect(text).not.toContain("• 会話から");
	});

	it("実装の名前を出さず、最大3点に絞るよう指示する", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const messages = answering("• 直した");
		await gistOf(messages);
		const [system] = messages.systems;
		expect(system).toContain("at most 3 points");
		expect(system).toContain("every name the implementation uses");
		expect(system).toContain("environment variables");
	});

	it("思考が max_tokens を使い切らないよう、effort を下げて本文の分の余裕を持たせる", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const messages = answering("• 直した");
		await gistOf(messages);
		const [request] = messages.requests;
		expect(request?.output_config?.effort).toBe("low");
		expect(request?.max_tokens).toBeGreaterThanOrEqual(8192);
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

	it("週次は今週の merge の件数をリンクにし、期間も出す", () => {
		const card = mergedPullRequestsCard(
			{
				...window,
				period: "weekly",
				repo,
				totalCount: 45,
				gist: "• 直した",
			},
			"ja",
		);
		expect(card.children[0]).toMatchObject({ label: "今週の merge（45 件）" });
		expect(texts(card)).toContain("12/1（火）8:00 〜 12/2（水）8:00");
	});

	it("英語のチャンネルには英語のリンク・期間で出す", () => {
		const weekly = mergedPullRequestsCard(
			{ ...window, period: "weekly", repo, totalCount: 45, gist: null },
			"en",
		);
		expect(weekly.children[0]).toMatchObject({
			label: "45 pull requests merged this week",
		});
		expect(texts(weekly).split("\n")).toEqual([
			"Tue, Dec 1, 8:00 JST – Wed, Dec 2, 8:00 JST",
			"Could not summarize what changed",
		]);
		const daily = mergedPullRequestsCard(
			{ ...window, repo, totalCount: 1, gist: "• Fixed it" },
			"en",
		);
		expect(daily.children[0]).toMatchObject({
			label: "1 pull request merged since the last post",
		});
	});

	it("言語の違うチャンネルには、同じ repo でもそれぞれの言語で要約を作らせる", async () => {
		const { github, repoMerged, calls } = fakeGitHubOperations();
		repoMerged.set(repo, [merged(1, "2026-12-01T01:00:00Z")]);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const systems: string[] = [];
		const messages: MessagesClient = {
			async create(request) {
				systems.push(String(request.system));
				return {
					model: request.model,
					content: [{ type: "text", text: "• Fixed it" }],
					usage: { input_tokens: 10, output_tokens: 3 },
				} as unknown as Anthropic.Messages.Message;
			},
		};
		const posted: CardElement[] = [];
		await postMergedPullRequests({
			github,
			messages,
			window,
			channels: [
				{ platform: "slack", channelId: "C1", repo },
				{ platform: "slack", channelId: "C2", repo, locale: "en" },
				{ platform: "slack", channelId: "C3", repo, locale: "en" },
			],
			post: async (_, card) => {
				posted.push(card);
			},
		});
		expect(systems).toHaveLength(2);
		expect(systems[0]).toContain("in Japanese");
		expect(systems[1]).toContain("in English");
		expect(
			calls.filter((call) => call.method === "listMergedPullRequests"),
		).toHaveLength(1);
		expect(
			posted.map((card) => (card.children[0] as { label: string }).label),
		).toEqual([
			"前回からの merge（1 件）",
			"1 pull request merged since the last post",
			"1 pull request merged since the last post",
		]);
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

	it("repo に紐付いたチャンネルの直下に、チャットと紐付いた作者をメンションしてボタン付きのカードを出す", async () => {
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
		expect(texts(card)).toBe(
			`<@U1> 自動修正できず: <${conflicting.url}|${conflicting.title}>`,
		);
		expect(card.children).toHaveLength(2);
		expect(buttons(card).map((button) => button.label)).toEqual([
			"修正をやり直す",
		]);
	});

	it("登録済みユーザーを読めなくても、メンションなしでカードを出す", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [conflicting]);
		const posted: CardElement[] = [];
		await notifyStalledPullRequest(
			{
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
			},
			notice,
		);
		expect(texts(posted[0] as CardElement)).toBe(
			`自動修正できず: <${conflicting.url}|${conflicting.title}>`,
		);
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

	it.each<[string, Partial<OpenPullRequest>]>([
		["CI Gate のコメントが無い", { stalled: null }],
		[
			"CI Gate のコメントが head より前",
			{ stalled: { stall: "conflict", at: 500 } },
		],
	])(
		"%s PR でも、コンフリクトしていれば base とのコンフリクトとして出す",
		async (_, overrides) => {
			const { github, repoPulls } = fakeGitHubOperations();
			const merged = {
				...conflicting,
				mergeable: "conflicting" as const,
				...overrides,
			};
			repoPulls.set(repo, [merged]);
			const posted: CardElement[] = [];
			const outcome = await notifyStalledPullRequest(
				{
					github,
					users: fakeUsers(),
					channels: [{ platform: "slack", channelId: "C1", repo }],
					post: async (_, card) => {
						posted.push(card);
					},
				},
				{ ...notice, runId: "conflict-0123abc", runUrl: merged.url },
			);
			expect(outcome).toEqual({ kind: "posted", channels: 1, failures: 0 });
			expect(texts(posted[0] as CardElement)).toBe(
				`<@U1> base とコンフリクト: <${merged.url}|${merged.title}>`,
			);
			expect(buttons(posted[0] as CardElement).map((b) => b.label)).toEqual([
				"修正をやり直す",
			]);
		},
	);

	it("CI Gate のコメントが無く、コンフリクトもしていない PR には出さない", async () => {
		const { github, repoPulls } = fakeGitHubOperations();
		repoPulls.set(repo, [{ ...conflicting, stalled: null }]);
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
		expect(outcome).toEqual({ kind: "moving" });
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
	it("fork の PR にはボタンを出さず、紐付いた人がいなければ呼びかけだけにする", () => {
		const card = stalledPullRequestCard(
			pull({
				author: null,
				crossRepository: true,
				mergeable: "conflicting",
			}),
			{},
			"slack",
			"ja",
		);
		expect(texts(card)).toBe(
			`base とコンフリクト: <https://github.com/${repo}/pull/12|PR 12>`,
		);
		expect(buttons(card)).toEqual([]);
	});

	it("作者が紐付いていれば作者だけを呼ぶ", () => {
		const card = stalledPullRequestCard(
			pull({
				author: "bob-gh",
				reviewers: ["alice-gh"],
				mergeable: "conflicting",
			}),
			{ "alice-gh": [alice], "bob-gh": [bob] },
			"slack",
			"ja",
		);
		expect(texts(card)).toBe(
			`<@U2> base とコンフリクト: <https://github.com/${repo}/pull/12|PR 12>`,
		);
	});

	it("作者が紐付いていなければレビュアーと担当を呼び、同じ人なら1度だけ呼ぶ", () => {
		const card = stalledPullRequestCard(
			pull({
				author: "omni-stove-agent",
				reviewers: ["Alice-GH"],
				assignees: ["alice-gh", "carol"],
				mergeable: "conflicting",
			}),
			{ "alice-gh": [alice] },
			"slack",
			"ja",
		);
		expect(texts(card)).toBe(
			`<@U1> base とコンフリクト: <https://github.com/${repo}/pull/12|PR 12>`,
		);
	});

	it("Markdown のリンクを壊す括弧を題から外し、プラットフォームの記法で書く", () => {
		const card = stalledPullRequestCard(
			pull({ title: "[RTS] <戦場>", mergeable: "conflicting" }),
			{},
			"discord",
			"ja",
		);
		expect(texts(card)).toBe(
			`base とコンフリクト: [［RTS］ ＜戦場＞](https://github.com/${repo}/pull/12)`,
		);
	});

	it("英語のチャンネルには英語の呼びかけとボタンで出す", () => {
		const card = stalledPullRequestCard(
			pull({ reviewers: ["alice-gh"], mergeable: "conflicting" }),
			{ "alice-gh": [alice] },
			"slack",
			"en",
		);
		expect(texts(card)).toBe(
			`<@U1> Conflicts with its base: <https://github.com/${repo}/pull/12|PR 12>`,
		);
		expect(buttons(card).map((button) => button.label)).toEqual([
			"Redo the fix",
		]);
	});
});

describe("英語の pullRequestsCard", () => {
	it("省いた件数・ボタン・PR が無いことを英語で出す", () => {
		const card = pullRequestsCard(
			{
				kind: "pull_requests",
				repo,
				pulls: [pull({ number: 2, mergeable: "conflicting" })],
				totalCount: 3,
			},
			"en",
		);
		expect(texts(card)).toBe("2 more were left out as not recently updated");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"Redo the fix: PR 2",
		]);
		const one = pullRequestsCard(
			{ kind: "pull_requests", repo, pulls: [pull()], totalCount: 2 },
			"en",
		);
		expect(texts(one)).toBe("1 more was left out as not recently updated");
		const none = pullRequestsCard(
			{ kind: "pull_requests", repo, pulls: [], totalCount: 0 },
			"en",
		);
		expect(texts(none)).toBe(`${repo} has no open pull requests`);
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
		const outcome = await refixPullRequest(
			deps,
			{
				payload: { repo, pull: 12 },
				user: alice,
				channel,
			},
			"ja",
		);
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
		const outcome = await refixPullRequest(
			deps,
			{
				payload: { repo, pull: 12 },
				user: alice,
				channel,
				...override,
			},
			"ja",
		);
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
		const press = (n: number, locale: Locale = "ja") =>
			refixPullRequest(
				deps,
				{
					payload: { repo, pull: n },
					user: alice,
					channel,
				},
				locale,
			);
		await expect(press(12)).resolves.toMatchObject({
			kind: "rejected",
			reason: expect.stringContaining("止まっていません"),
		});
		await expect(press(13)).resolves.toMatchObject({
			kind: "rejected",
			reason: expect.stringContaining("もう修正をやり直しています"),
		});
		await expect(press(12, "en")).resolves.toEqual({
			kind: "rejected",
			reason: "PR #12 is not stuck now (👀 Waiting for review)",
		});
		await expect(press(13, "en")).resolves.toEqual({
			kind: "rejected",
			reason: "PR #13 is already redoing its fix. Wait until it finishes",
		});
	});

	it("英語のスレッドには、閉じた PR・fork・他の repo の PR を断る理由を英語で返す", async () => {
		const { deps } = setup([
			pull({ number: 14, mergeable: "conflicting", crossRepository: true }),
		]);
		const press = (payload: { repo: RepoName; pull: number }) =>
			refixPullRequest(deps, { payload, user: alice, channel }, "en");
		await expect(press({ repo, pull: 99 })).resolves.toEqual({
			kind: "rejected",
			reason: "PR #99 is already closed",
		});
		await expect(press({ repo, pull: 14 })).resolves.toEqual({
			kind: "rejected",
			reason: "PR #14 has its branch in a fork, which the agent cannot fix",
		});
		await expect(press({ repo: "acme/x", pull: 12 })).resolves.toEqual({
			kind: "rejected",
			reason: `acme/x#12 is not a pull request of this channel's repo (${repo}), so its fix cannot be redone`,
		});
	});

	it("GitHub が修正の依頼を断ったら理由を返す", async () => {
		const { deps, github } = setup([pull({ mergeable: "conflicting" })]);
		github.requestFix = async () => {
			throw forbidden();
		};
		await expect(
			refixPullRequest(
				deps,
				{
					payload: { repo, pull: 12 },
					user: alice,
					channel,
				},
				"ja",
			),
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
		const handled = await handleRefixAction(
			action,
			async () => ({ kind: "started", pull: pull() }),
			"ja",
		);
		expect(handled).toBe(true);
		expect(posted).toEqual([
			`🔄 PR #12 の修正をやり直します（<@${alice.userId}>）: https://github.com/${repo}/pull/12`,
		]);
	});

	it("断った理由は押した人にだけ見せる", async () => {
		const { action, posted, told } = event("pulls:refix:12", value);
		await handleRefixAction(
			action,
			async () => ({ kind: "rejected", reason: "PR #12 はもう閉じています" }),
			"ja",
		);
		expect(posted).toEqual([]);
		expect(told).toEqual(["PR #12 はもう閉じています"]);
	});

	it("他のカードのボタンは扱わない", async () => {
		const { action } = event("handover:complete", "{}");
		await expect(
			handleRefixAction(
				action,
				async () => {
					throw new Error("not called");
				},
				"ja",
			),
		).resolves.toBe(false);
	});

	it("英語のスレッドには、始めたこと・断られたこと・未登録を英語で書く", async () => {
		const started = event("pulls:refix:12", value);
		await handleRefixAction(
			started.action,
			async () => ({ kind: "started", pull: pull() }),
			"en",
		);
		expect(started.posted).toEqual([
			`🔄 Redoing the fix of PR #12 (<@${alice.userId}>): https://github.com/${repo}/pull/12`,
		]);

		const failed = event("pulls:refix:12", value);
		await handleRefixAction(
			failed.action,
			async () => ({ kind: "failed", reason: "GitHub refused it" }),
			"en",
		);
		expect(failed.posted).toEqual([
			"Could not redo the fix of PR #12: GitHub refused it",
		]);

		const unregistered = event("pulls:refix:12", value);
		await handleRefixAction(
			unregistered.action,
			async () => ({ kind: "unregistered" }),
			"en",
		);
		expect(unregistered.told).toEqual([
			"You are not registered, so you cannot redo the fix. Tell the agent your GitHub username in the thread to link it",
		]);
	});
});
