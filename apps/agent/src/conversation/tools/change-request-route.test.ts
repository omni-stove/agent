import { describe, expect, it } from "vitest";
import { pullsWords } from "../../pulls/messages";
import { ThreadStore } from "../../questions/store";
import {
	fakeGitHubOperations,
	insertRequest,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type {
	DecisionRecord,
	IssueKind,
	IssueThreadLink,
	OpenPullRequest,
	RepoName,
	RequestStatus,
} from "../../types";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import { changeRequestWords } from "./change-request-messages";
import {
	type ChangeRequestHandlers,
	type ChangeRequestRouteDeps,
	changeRequest,
	parseTarget,
} from "./change-request-route";
import { requestWords } from "./request-messages";

const repo: RepoName = "omni-stove/agent";
const threadId = "slack:C1:1.0";
const words = requestWords("ja");

function openPull(number: number): OpenPullRequest {
	return {
		repo,
		number,
		title: `PR ${number}`,
		url: `https://github.com/${repo}/pull/${number}`,
		author: "someone",
		assignees: [],
		reviewers: [],
		draft: false,
		crossRepository: false,
		mergeable: "mergeable",
		reviewDecision: "review_required",
		checks: "success",
		headSha: "0123abc",
		headCommittedAt: 0,
		stalled: null,
		fixRequested: false,
		updatedAt: 0,
	};
}

function stuckDecision(pr: number, issue: number): DecisionRecord {
	return {
		id: 7,
		requestId: 1,
		repo,
		issueNumber: issue,
		prNumber: pr,
		runId: "1",
		origin: "stuck-pr",
		reason: "CI Gate が直せず止まった",
		options: [],
		recommended: null,
		resumeLabel: "implementation",
		askedAt: 0,
		cardMessageId: "m1",
		remindersSent: 0,
		resume: "pending",
		commentUrl: null,
		answer: null,
	};
}

/**
 * A thread whose request (in `status`; none for `null`) has parent #42 on omni-stove/agent, which the agent
 * filed. `child` files a sub-issue of #42, `pull` opens a PR, optionally closing an issue.
 */
function setup(status: RequestStatus | null = "filed") {
	const run = threadDatabase();
	const store = new ThreadStore(
		run,
		() => 1000,
		() => "ja",
	);
	if (status !== null) {
		insertRequest(run, status);
	}
	const fake = fakeGitHubOperations();
	fake.issues.set(`${repo}#42`, {
		state: "open",
		closeReason: null,
		labels: [],
	});
	const links = new Map<string, IssueThreadLink>([
		[
			`${repo}#42`,
			{
				repo,
				issueNumber: 42,
				threadId,
				parentIssueNumber: 42,
				kind: "parent",
			},
		],
	]);
	const decisions: DecisionRecord[] = [];
	const deps: ChangeRequestRouteDeps = {
		store,
		github: fake.github,
		links: {
			async find(query) {
				return links.get(`${query.repo}#${query.issueNumber}`) ?? null;
			},
		},
		decisions: { open: () => decisions },
		repo,
	};
	const child = (
		number: number,
		input: {
			labels?: string[];
			state?: "open" | "closed";
			kind?: IssueKind;
		} = {},
	) => {
		const state = input.state ?? "open";
		fake.issues.set(`${repo}#${number}`, {
			state,
			closeReason: state === "closed" ? "completed" : null,
			labels: input.labels ?? [],
			title: `子 ${number}`,
		});
		fake.subIssues.set(`${repo}#42`, [
			...(fake.subIssues.get(`${repo}#42`) ?? []),
			{ repo, number },
		]);
		links.set(`${repo}#${number}`, {
			repo,
			issueNumber: number,
			threadId,
			parentIssueNumber: 42,
			kind: input.kind ?? "child",
		});
	};
	const pull = (number: number, closes: number | null = null) => {
		fake.repoPulls.set(repo, [
			...(fake.repoPulls.get(repo) ?? []),
			openPull(number),
		]);
		fake.pulls.set(
			`${repo}#${number}`,
			closes === null ? [] : [{ repo, number: closes }],
		);
		if (closes !== null) {
			fake.openPulls.set(`${repo}#${closes}`, [{ repo, number }]);
		}
	};
	return { ...fake, deps, decisions, links, child, pull };
}

/** Handlers that record which step was called, and with what. */
function spyHandlers() {
	const called: { step: string; with: unknown }[] = [];
	const handlers: ChangeRequestHandlers<string> = {
		async answerDecision(decision) {
			called.push({ step: "answerDecision", with: decision.id });
			return "answerDecision";
		},
		async fixPullRequest(pull, channelRepo) {
			called.push({ step: "fixPullRequest", with: { pull, channelRepo } });
			return "fixPullRequest";
		},
		async planAgain() {
			called.push({ step: "planAgain", with: null });
			return "planAgain";
		},
		async amend(issue) {
			called.push({ step: "amend", with: issue });
			return "amend";
		},
		async retry(issue) {
			called.push({ step: "retry", with: issue });
			return "retry";
		},
	};
	return { handlers, called };
}

async function routed(deps: ChangeRequestRouteDeps, target: string | null) {
	const { handlers, called } = spyHandlers();
	const outcome = await changeRequest(deps, handlers, {
		target,
		locale: "ja",
	});
	return { outcome, called };
}

/** Routes a change that is to be refused; `reason` is the refusal as posted to the thread as is. */
async function refusedWith(
	deps: ChangeRequestRouteDeps,
	target: string | null,
): Promise<{ reason: string | null; called: unknown[] }> {
	const { handlers, called } = spyHandlers();
	const error = await changeRequest(deps, handlers, {
		target,
		locale: "ja",
	}).catch((e: unknown) => e);
	expect(error).toBeInstanceOf(ToolError);
	return { reason: postedReason(error), called };
}

describe("parseTarget", () => {
	it.each([
		["12", { repo, number: 12 }],
		["#12", { repo, number: 12 }],
		["acme/app#12", { repo: "acme/app", number: 12 }],
		["https://github.com/acme/app/issues/12", { repo: "acme/app", number: 12 }],
		[
			"https://github.com/acme/app/pull/12/files#diff-1",
			{ repo: "acme/app", number: 12 },
		],
	])("%s を repo と番号として読む", (text, expected) => {
		expect(parseTarget(text, repo)).toEqual(expected);
	});

	it("番号の無い文や 0 は読めないとする", () => {
		expect(parseTarget("acme/app12", repo)).toBe("unknown");
		expect(parseTarget("ログイン画面", repo)).toBe("unknown");
		expect(parseTarget("#0", repo)).toBe("unknown");
	});

	it("repo の無い番号は、チャンネルに repo が無ければ repo 不明とする", () => {
		expect(parseTarget("#12", null)).toBe("no_repo");
		expect(parseTarget("acme/app#12", null)).toEqual({
			repo: "acme/app",
			number: 12,
		});
	});
});

describe("changeRequest の振り分け", () => {
	describe("PR が開いている", () => {
		it("判断の無い PR は PR 修正だけに渡す（agent が作った PR でなくてもよい）", async () => {
			const { deps, pull } = setup();
			pull(60);
			const { outcome, called } = await routed(deps, "#60");
			expect(outcome).toEqual({ status: "done", result: "fixPullRequest" });
			expect(called).toEqual([
				{
					step: "fixPullRequest",
					with: { pull: { repo, number: 60 }, channelRepo: repo },
				},
			]);
		});

		it("開いている stuck-pr の判断がある PR は、判断への回答だけに渡す", async () => {
			const { deps, pull, decisions } = setup();
			pull(60, 50);
			decisions.push(stuckDecision(60, 50));
			const { called } = await routed(deps, "#60");
			expect(called).toEqual([{ step: "answerDecision", with: 7 }]);
		});

		it("stuck-pr 以外の判断や、ほかの PR の判断は PR 修正に渡す", async () => {
			const { deps, pull, decisions } = setup();
			pull(60);
			decisions.push(
				{ ...stuckDecision(60, 50), id: 8, origin: "ci-gate" },
				{ ...stuckDecision(61, 50), id: 9 },
			);
			const { called } = await routed(deps, "#60");
			expect(called.map((c) => c.step)).toEqual(["fixPullRequest"]);
		});

		it("開いている PR がある子 Issue を指すと、worker の再実行ではなく PR 修正に渡す", async () => {
			const { deps, child, pull } = setup();
			child(50, { labels: ["implementation"] });
			pull(60, 50);
			const { called } = await routed(deps, "#50");
			expect(called).toEqual([
				{
					step: "fixPullRequest",
					with: { pull: { repo, number: 60 }, channelRepo: repo },
				},
			]);
		});

		it("子 Issue を閉じる PR に stuck-pr の判断があれば、判断への回答に渡す", async () => {
			const { deps, child, pull, decisions } = setup();
			child(50, { labels: ["implementation"] });
			pull(60, 50);
			decisions.push(stuckDecision(60, 50));
			const { called } = await routed(deps, "#50");
			expect(called).toEqual([{ step: "answerDecision", with: 7 }]);
		});

		it("判断のある PR が閉じていれば、何も呼ばずに断る", async () => {
			const { deps, decisions, pulls } = setup();
			pulls.set(`${repo}#60`, []);
			decisions.push(stuckDecision(60, 50));
			const { reason, called } = await refusedWith(deps, "#60");
			expect(reason).toBe(pullsWords("ja").closed("PR #60"));
			expect(called).toEqual([]);
		});

		it("repo の無いチャンネルでは、判断の無い PR を断る", async () => {
			const { deps, pull } = setup();
			pull(60);
			const { reason, called } = await refusedWith(
				{ ...deps, repo: null },
				`${repo}#60`,
			);
			expect(reason).toBe(
				changeRequestWords("ja").pullWithoutChannelRepo(`${repo}#60`),
			);
			expect(called).toEqual([]);
		});
	});

	describe("依頼の親 Issue", () => {
		it.each(["planning", "waiting"] as const)(
			"対象なしで依頼が %s なら、計画のやり直しだけに渡す",
			async (status) => {
				const { deps } = setup(status);
				const { called } = await routed(deps, null);
				expect(called).toEqual([{ step: "planAgain", with: null }]);
			},
		);

		it("親 Issue を指しても、計画のやり直しに渡す", async () => {
			const { deps } = setup("planning");
			const { called } = await routed(deps, "#42");
			expect(called).toEqual([{ step: "planAgain", with: null }]);
		});

		it("起票済みで子が manual だけなら、計画のやり直しに渡す", async () => {
			const { deps, child } = setup("filed");
			child(50, { labels: ["manual"], kind: "manual" });
			const { called } = await routed(deps, null);
			expect(called).toEqual([{ step: "planAgain", with: null }]);
		});

		it("起票済みで worker が動く子が1つだけなら、その子 Issue として振り分ける", async () => {
			const { deps, child } = setup("filed");
			child(50, { labels: ["implementation"] });
			child(51, { labels: ["manual"], kind: "manual" });
			const { called } = await routed(deps, null);
			expect(called).toEqual([{ step: "retry", with: { repo, number: 50 } }]);
		});

		it("対象なしで worker が動く子が複数あれば、何も呼ばずに候補を返す", async () => {
			const { deps, child } = setup("filed");
			child(50, { labels: ["implementation"] });
			child(51);
			child(52, { labels: ["manual"], kind: "manual" });
			const { outcome, called } = await routed(deps, null);
			expect(called).toEqual([]);
			expect(outcome).toEqual({
				status: "ask_target",
				candidates: [50, 51, 52].map((number) => ({
					name: `#${number}`,
					number,
					title: `子 ${number}`,
					state: "open",
					url: `https://github.com/${repo}/issues/${number}`,
				})),
			});
		});

		it("子の無い起票済みの依頼で、親に worker のラベルがあれば worker の再実行に渡す", async () => {
			const { deps, issues } = setup("filed");
			issues.set(`${repo}#42`, {
				state: "open",
				closeReason: null,
				labels: ["bug"],
			});
			const { called } = await routed(deps, null);
			expect(called).toEqual([{ step: "retry", with: { repo, number: 42 } }]);
		});

		it("親 Issue が閉じていれば、何も呼ばずに断る", async () => {
			const { deps, issues } = setup("filed");
			issues.set(`${repo}#42`, {
				state: "closed",
				closeReason: "completed",
				labels: [],
			});
			const { reason, called } = await refusedWith(deps, null);
			expect(reason).toBe(
				words.replanParentClosed(`https://github.com/${repo}/issues/42`),
			);
			expect(called).toEqual([]);
		});

		it("依頼が無ければ、何も呼ばずに断る", async () => {
			const { deps } = setup(null);
			const { reason, called } = await refusedWith(deps, null);
			expect(reason).toBe(words.nothingToReplan);
			expect(called).toEqual([]);
		});

		it("ほかの依頼の親 Issue は、何も呼ばずに断る", async () => {
			const { deps, issues, links } = setup("planning");
			issues.set(`${repo}#30`, {
				state: "open",
				closeReason: null,
				labels: [],
			});
			links.set(`${repo}#30`, {
				repo,
				issueNumber: 30,
				threadId: "slack:C1:other",
				parentIssueNumber: 30,
				kind: "parent",
			});
			const { reason, called } = await refusedWith(deps, "#30");
			expect(reason).toBe(words.amendParent(`${repo}#30`));
			expect(called).toEqual([]);
		});
	});

	describe("子 Issue", () => {
		it("worker のラベルがまだ無ければ（blocked 待ち）、訂正の追記だけに渡す", async () => {
			const { deps, child } = setup();
			child(50);
			const { called } = await routed(deps, "#50");
			expect(called).toEqual([{ step: "amend", with: { repo, number: 50 } }]);
		});

		it("worker のラベルがあって PR が無ければ、worker の再実行だけに渡す", async () => {
			const { deps, child } = setup();
			child(50, { labels: ["implementation"] });
			const { called } = await routed(
				deps,
				`https://github.com/${repo}/issues/50`,
			);
			expect(called).toEqual([{ step: "retry", with: { repo, number: 50 } }]);
		});

		it("閉じていれば、何も呼ばずに今の文言で断る", async () => {
			const { deps, child } = setup();
			child(50, { labels: ["implementation"], state: "closed" });
			child(51, { state: "closed" });
			const retried = await refusedWith(deps, "#50");
			expect(retried).toEqual({
				reason: words.retryClosed("#50"),
				called: [],
			});
			const amended = await refusedWith(deps, "#51");
			expect(amended).toEqual({
				reason: words.amendClosed(`${repo}#51`),
				called: [],
			});
		});

		it("agent が起票していない Issue は、何も呼ばずに断る", async () => {
			const { deps, issues } = setup();
			issues.set(`${repo}#70`, {
				state: "open",
				closeReason: null,
				labels: ["implementation"],
			});
			const { reason, called } = await refusedWith(deps, "#70");
			expect(reason).toBe(words.notFiledByAgent(`${repo}#70`));
			expect(called).toEqual([]);
		});
	});

	it("番号として読めない対象は、GitHub を読まずに断り、理由はモデルに返す", async () => {
		const { deps, calls } = setup();
		const { handlers, called } = spyHandlers();
		const error = await changeRequest(deps, handlers, {
			target: "ログイン画面",
			locale: "ja",
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ToolError);
		expect((error as ToolError).message).toBe(
			changeRequestWords("ja").unknownTarget("ログイン画面"),
		);
		expect(postedReason(error)).toBeNull();
		expect(called).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("repo の無いチャンネルで番号だけの対象は、理由をモデルに返す", async () => {
		const { deps } = setup();
		const { handlers } = spyHandlers();
		const error = await changeRequest({ ...deps, repo: null }, handlers, {
			target: "#60",
			locale: "ja",
		}).catch((e: unknown) => e);
		expect((error as ToolError).message).toBe(
			changeRequestWords("ja").unknownTargetRepo,
		);
		expect(postedReason(error)).toBeNull();
	});
});
