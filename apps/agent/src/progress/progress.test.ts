import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import type { Locale } from "../i18n/locale";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import { PreviewStore, type PreviewTarget } from "../preview/store";
import type { QuestionActionEvent } from "../questions/actions";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	mallory,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { CiGateResult, IssueWorkerResult } from "../results/types";
import type {
	ChatUser,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
	RunWorkflow,
	ThreadGitHubEvent,
	WorkflowResultEnvelope,
	WorkflowRunConclusion,
} from "../types";
import { handleHandoverAction } from "./actions";
import { handoverCard, parseHandoverAction } from "./card";
import {
	ProgressDesk,
	type ProgressGitHubEvent,
	type ProgressPost,
	type ProgressPreviews,
	type ProgressSentry,
} from "./desk";
import { notStartedMessage, parentClosedMessage } from "./messages";
import { ProgressReports } from "./reports";
import { HandoverStore } from "./store";

const repo: RepoName = "omni-stove/agent";
const thread = "slack:C1:1.0";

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

/** A lookup over fixed links: parent #3 with the given children. */
function fakeLinks(links: IssueThreadLink[]): IssueThreadLookup {
	return {
		async link() {
			throw new Error("not used in these tests");
		},
		async find(input) {
			return (
				links.find(
					(entry) =>
						entry.repo.toLowerCase() === input.repo.toLowerCase() &&
						entry.issueNumber === input.issueNumber,
				) ?? null
			);
		},
		async children(input) {
			return links.filter(
				(entry) =>
					entry.kind !== "parent" &&
					entry.repo.toLowerCase() === input.repo.toLowerCase() &&
					entry.parentIssueNumber === input.parentIssueNumber,
			);
		},
	};
}

function link(issueNumber: number, kind: IssueThreadLink["kind"]) {
	return {
		repo,
		issueNumber,
		threadId: thread,
		parentIssueNumber: kind === "parent" ? issueNumber : 3,
		kind,
	} satisfies IssueThreadLink;
}

/**
 * Parent #3 with children #10 and #11 and the manual #12, all open on the fake GitHub. `extra` gives the desk
 * its previews and Sentry, and the thread's language (Japanese without one).
 */
function twoChildrenAndManual(
	extra: {
		previews?: ProgressPreviews;
		sentry?: ProgressSentry;
		locale?: Locale;
	} = {},
) {
	const { locale = "ja", ...rest } = extra;
	const fake = fakeGitHubOperations();
	for (const issue of [3, 10, 11, 12]) {
		fake.issues.set(`${repo}#${issue}`, {
			state: "open",
			closeReason: null,
			labels: [],
		});
	}
	const run = threadDatabase();
	let now = 1000;
	const store = new HandoverStore(run, () => now++);
	const metrics = fakeMetrics();
	const desk = new ProgressDesk({
		store,
		reports: new ProgressReports(run, () => now++),
		links: fakeLinks([
			link(10, "child"),
			link(11, "child"),
			link(12, "manual"),
		]),
		users: fakeUsers(),
		github: fake.github,
		events: metrics.eventLog,
		threadId: thread,
		locale: () => locale,
		...rest,
	});
	/** Closes `issue` on GitHub and delivers its `issues.closed`. */
	const close = (issue: number, deliveryId = `close-${issue}`) => {
		const held = fake.issues.get(`${repo}#${issue}`);
		if (held !== undefined) {
			held.state = "closed";
			held.closeReason = "completed";
		}
		return desk.receiveGitHubEvent(link(issue, "child"), {
			kind: "issue_closed",
			deliveryId,
			repo,
			issueNumber: issue,
			closeReason: "completed",
		});
	};
	return { ...fake, run, store, desk, close, metrics, events: metrics.events };
}

const runUrl = `https://github.com/${repo}/actions/runs/777`;

function workerResult(
	fields: Partial<Omit<IssueWorkerResult, "mode" | "label">> = {},
	jobResult: WorkflowResultEnvelope["job_result"] = "success",
): WorkflowResultEnvelope {
	return {
		kind: "issue-worker",
		repo,
		run_id: "777",
		run_url: runUrl,
		job_result: jobResult,
		result: {
			mode: "implementation",
			issue: 10,
			label: "implementation",
			...fields,
		},
	};
}

/** Child #10 and #11 and the parent #3 of {@link twoChildrenAndManual}. */
const child10 = link(10, "child");
const child11 = link(11, "child");
const parent3 = link(3, "parent");

/** What a desk returns for one Markdown message; `value` may be an asymmetric matcher. */
function text(value: unknown) {
	return [{ kind: "markdown", text: value }];
}

function ciGateResult(
	result: CiGateResult | null,
	jobResult: WorkflowResultEnvelope["job_result"] = "success",
): WorkflowResultEnvelope {
	return {
		kind: "ci-gate",
		repo,
		run_id: "888",
		run_url: `https://github.com/${repo}/actions/runs/888`,
		job_result: jobResult,
		result,
	};
}

function completed(
	conclusion: WorkflowRunConclusion,
	runAttempt = 1,
	workflow: RunWorkflow = "issue-worker",
): Extract<ThreadGitHubEvent, { kind: "run_finished" }> {
	return {
		kind: "run_finished",
		deliveryId: `completed-${runAttempt}`,
		repo,
		issueNumber: 10,
		workflow,
		runId: "777",
		runAttempt,
		runUrl,
		conclusion,
	};
}

const prLink = `[#10](https://github.com/${repo}/issues/10) の PR を作成: [#110](https://github.com/${repo}/pull/110)`;

function handoverOf(posts: ProgressPost[]) {
	const found = posts.filter((post) => post.kind === "handover");
	expect(found).toHaveLength(1);
	const [post] = found;
	if (post?.kind !== "handover") {
		throw new Error("no handover post");
	}
	return post.handover;
}

/** Presses 「完了にする」 on `card` as `user` through the Chat SDK handler, and records what it did. */
async function press(
	desk: ProgressDesk,
	card: CardElement,
	user: ChatUser,
	locale: Locale = "ja",
) {
	const [button] = buttons(card);
	if (button === undefined) {
		throw new Error("the card has no button");
	}
	const edits: CardElement[] = [];
	const ephemerals: string[] = [];
	const posts: string[] = [];
	const event: QuestionActionEvent = {
		actionId: button.id,
		value: button.value,
		user: { userId: user.userId },
		threadId: thread,
		messageId: "1.5",
		adapter: {
			name: "slack",
			async editMessage(_threadId, _messageId, message) {
				edits.push(message);
			},
		},
		thread: {
			async post(message) {
				posts.push(message);
			},
			async postEphemeral(_user, message) {
				ephemerals.push(message);
			},
		},
	};
	const handled = await handleHandoverAction(
		event,
		(payload, presser) => desk.press(payload, presser),
		locale,
	);
	return { handled, edits, ephemerals, posts };
}

describe("ProgressDesk の result と workflow_run", () => {
	it("result と completed のどちらが先でも、PR のリンクは1回だけ出る", async () => {
		const resultFirst = twoChildrenAndManual().desk;
		const pr = workerResult({ pr: 110 });
		expect(resultFirst.receiveResult(child10, pr)).toEqual(text(prLink));
		expect(
			await resultFirst.receiveGitHubEvent(child10, completed("success")),
		).toEqual([]);
		expect(resultFirst.receiveResult(child10, pr)).toEqual([]);

		const completedFirst = twoChildrenAndManual().desk;
		expect(
			await completedFirst.receiveGitHubEvent(child10, completed("success")),
		).toEqual([]);
		expect(completedFirst.receiveResult(child10, pr)).toEqual(text(prLink));
		expect(
			await completedFirst.receiveGitHubEvent(child10, completed("success")),
		).toEqual([]);
	});

	it("失敗は result と completed のどちらが先でも1回だけ、理由と run のリンクを付けて出る", async () => {
		const failed = workerResult({}, "failure");
		const resultFirst = twoChildrenAndManual().desk;
		expect(resultFirst.receiveResult(child10, failed)).toEqual(
			text(
				[
					`[#10](https://github.com/${repo}/issues/10) の実装が停止（step が失敗）`,
					`[実行の記録](${runUrl})`,
				].join("\n"),
			),
		);
		expect(
			await resultFirst.receiveGitHubEvent(child10, completed("failure")),
		).toEqual([]);

		const completedFirst = twoChildrenAndManual().desk;
		expect(
			await completedFirst.receiveGitHubEvent(child10, completed("timed_out")),
		).toEqual(text(expect.stringContaining("が停止（時間切れ）")));
		expect(completedFirst.receiveResult(child10, failed)).toEqual([]);
		expect(
			await completedFirst.receiveGitHubEvent(child10, completed("timed_out")),
		).toEqual([]);
	});

	it("result が届かない失敗も completed から出し、planner の失敗も出す", async () => {
		const { desk } = twoChildrenAndManual();
		const posts = await desk.receiveGitHubEvent(parent3, {
			...completed("startup_failure", 1, "planner"),
			issueNumber: 3,
			runId: "555",
		});
		expect(posts).toEqual(
			text(
				expect.stringContaining(
					`[#3](https://github.com/${repo}/issues/3) の計画が停止（`,
				),
			),
		);
	});

	it("re-run で同じ run ID の後の attempt が失敗したら、もう一度出す", async () => {
		const { desk } = twoChildrenAndManual();
		const finished = (attempt: number) =>
			desk.receiveGitHubEvent(child10, completed("failure", attempt));
		expect(await finished(1)).toHaveLength(1);
		const failed = workerResult({}, "failure");
		expect(desk.receiveResult(child10, failed)).toEqual([]);
		expect(await finished(2)).toHaveLength(1);
		expect(await finished(1)).toEqual([]);
	});

	it("re-run で PR ができたら、前の attempt が失敗していても PR のリンクを出す", async () => {
		const { desk } = twoChildrenAndManual();
		await desk.receiveGitHubEvent(child10, completed("failure", 1));
		const pr = workerResult({ pr: 110 });
		expect(desk.receiveResult(child10, pr)).toEqual(text(prLink));
		const rerun = completed("success", 2);
		expect(await desk.receiveGitHubEvent(child10, rerun)).toEqual([]);
	});

	it("依頼した人が分かれば、PR・merge・失敗の知らせを依頼した人へのメンションで始める", async () => {
		const requested = () => {
			const { desk, run } = twoChildrenAndManual();
			run(
				"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES (?, 3, 'filed', 'slack', 'U9', 0, 0)",
				repo,
			);
			return desk;
		};
		expect(
			await requested().receiveGitHubEvent(child10, completed("failure")),
		).toEqual(text(expect.stringMatching(/^<@U9> .*が停止/)));
		const desk = requested();
		expect(desk.receiveResult(child10, workerResult({ pr: 110 }))).toEqual(
			text(`<@U9> ${prLink}`),
		);
		expect(
			await desk.receiveGitHubEvent(child10, {
				kind: "pull_request_merged",
				deliveryId: "merged-110",
				repo,
				issueNumber: 10,
				prNumber: 110,
				prUrl: `https://github.com/${repo}/pull/110`,
			}),
		).toEqual(text(expect.stringMatching(/^<@U9> .*を merge$/)));
	});

	it("PR の無い成功は何も出さず、needs_decision は completed の失敗ごと出さない", async () => {
		const { desk } = twoChildrenAndManual();
		expect(desk.receiveResult(child10, workerResult())).toEqual([]);
		const decision = workerResult({
			pr: 110,
			needs_decision: {
				reason: "どちらにしますか",
				options: [{ id: "a", label: "A", description: "" }],
			},
		});
		expect(desk.receiveResult(child10, decision)).toEqual([]);
		const failed = completed("failure");
		expect(await desk.receiveGitHubEvent(child10, failed)).toEqual([]);
	});

	it("CI Gate は failed だけを1回出し、merged と autofix_given_up は出さない", () => {
		const { desk } = twoChildrenAndManual();
		const merged = ciGateResult({ pr: 110, outcome: "merged" });
		expect(desk.receiveResult(child10, merged)).toEqual([]);
		const gaveUp = ciGateResult({ pr: 110, outcome: "autofix_given_up" });
		expect(desk.receiveResult(child10, gaveUp)).toEqual([]);

		const failed = twoChildrenAndManual().desk;
		const result = ciGateResult({ pr: 110, outcome: "failed" });
		expect(failed.receiveResult(child10, result)).toEqual(
			text(
				[
					`[#10](https://github.com/${repo}/issues/10) の CI Gate が停止（レビューか CI が不合格）`,
					`PR [#110](https://github.com/${repo}/pull/110) · [実行の記録](https://github.com/${repo}/actions/runs/888)`,
				].join("\n"),
			),
		);
		expect(failed.receiveResult(child11, result)).toEqual([]);
	});
});

describe("ProgressDesk の merge とラベル", () => {
	it("merge は PR ごとに1回だけ出し、完了の受け渡しは出さない", async () => {
		const { desk, events } = twoChildrenAndManual();
		const merged: ProgressGitHubEvent = {
			kind: "pull_request_merged",
			deliveryId: "merged-110",
			repo,
			issueNumber: 10,
			prNumber: 110,
			prUrl: `https://github.com/${repo}/pull/110`,
		};
		expect(await desk.receiveGitHubEvent(child10, merged)).toEqual(
			text(
				`[#10](https://github.com/${repo}/issues/10) の PR [#110](https://github.com/${repo}/pull/110) を merge`,
			),
		);
		expect(await desk.receiveGitHubEvent(child10, merged)).toEqual([]);
		expect(
			await desk.receiveGitHubEvent(child11, { ...merged, issueNumber: 11 }),
		).toEqual([]);
		expect(events).toEqual([
			{
				threadId: thread,
				repo,
				issueNumber: 3,
				kind: "implemented",
				detail: { issue: 10, pr: 110 },
			},
		]);
	});

	it("記録に失敗しても merge を出す", async () => {
		const { desk, metrics } = twoChildrenAndManual();
		metrics.failing = true;
		expect(
			await desk.receiveGitHubEvent(child10, {
				kind: "pull_request_merged",
				deliveryId: "merged-110",
				repo,
				issueNumber: 10,
				prNumber: 110,
				prUrl: `https://github.com/${repo}/pull/110`,
			}),
		).toHaveLength(1);
	});

	it("プレビューの準備ができた知らせには何も出さず、GitHub にも触れない", async () => {
		const { desk, calls } = twoChildrenAndManual();
		const ready: ThreadGitHubEvent = {
			kind: "preview_ready",
			deliveryId: "preview-110",
			repo,
			issueNumber: 10,
			prNumber: 110,
			prUrl: `https://github.com/${repo}/pull/110`,
			sha: "a".repeat(40),
			environmentUrl: "https://pr-110.preview.example.com",
		};
		expect(await desk.receiveGitHubEvent(child10, ready)).toEqual([]);
		expect(calls).toEqual([]);
	});
});

describe("ProgressDesk の完了の受け渡し", () => {
	it("子2つと manual の依頼で、2つ目の子の issues.closed の後にだけ manual のリンクと「完了にする」が出る", async () => {
		const { close } = twoChildrenAndManual();

		expect(await close(10)).toEqual([]);

		const handover = handoverOf(await close(11));
		expect(handover).toMatchObject({
			repo,
			parentIssueNumber: 3,
			manualIssueNumber: 12,
			status: "offered",
		});
		const card = handoverCard(handover, thread, "ja");
		expect(texts(card)).toContain(`<https://github.com/${repo}/issues/12|#12>`);
		expect(buttons(card).map((button) => button.label)).toEqual(["完了にする"]);
	});

	it("does not hand the same completion over twice", async () => {
		const { close } = twoChildrenAndManual();
		await close(10);
		handoverOf(await close(11));

		expect(await close(11, "redelivered")).toEqual([]);
		expect(await close(10, "redelivered")).toEqual([]);
	});

	it("takes the closed child as closed even before GitHub shows it closed", async () => {
		const { desk, issues } = twoChildrenAndManual();
		const closed = issues.get(`${repo}#10`);
		if (closed !== undefined) {
			closed.state = "closed";
		}
		const posts = await desk.receiveGitHubEvent(link(11, "child"), {
			kind: "issue_closed",
			deliveryId: "close-11",
			repo,
			issueNumber: 11,
			closeReason: "completed",
		});
		expect(handoverOf(posts).manualIssueNumber).toBe(12);
	});

	it("says so when the children's states cannot be read, and hands over once they can", async () => {
		const { desk, issues } = twoChildrenAndManual();
		const stored = issues.get(`${repo}#10`);
		issues.delete(`${repo}#10`);
		expect(await desk.issueClosed(link(11, "child"))).toEqual([
			{
				kind: "markdown",
				text: expect.stringContaining(
					"子 Issue がすべて閉じたかを確かめられませんでした",
				),
			},
		]);

		if (stored !== undefined) {
			issues.set(`${repo}#10`, { ...stored, state: "closed" });
		}
		handoverOf(await desk.issueClosed(link(11, "child")));
	});

	it("refuses an unregistered presser, and closes the manual and then the parent issue for a registered one", async () => {
		const { close, desk, calls, issues, events } = twoChildrenAndManual();
		await close(10);
		const card = handoverCard(handoverOf(await close(11)), thread, "ja");

		const refused = await press(desk, card, mallory);
		expect(events).toEqual([]);
		expect(refused.handled).toBe(true);
		expect(refused.ephemerals).toEqual([
			"登録されていないため完了にできません。スレッドで agent に GitHub のユーザー名を伝えて連携してください",
		]);
		expect(refused.edits).toEqual([]);
		expect(calls.filter((call) => call.method === "closeIssue")).toEqual([]);
		expect(issues.get(`${repo}#12`)?.state).toBe("open");

		const done = await press(desk, card, alice);
		expect(
			calls
				.filter((call) => call.method === "closeIssue")
				.map((call) => call.input),
		).toEqual([
			{ repo, issue: 12, reason: "completed" },
			{ repo, issue: 3, reason: "completed" },
		]);
		expect(issues.get(`${repo}#12`)?.state).toBe("closed");
		expect(issues.get(`${repo}#3`)?.state).toBe("closed");
		const [edited] = done.edits;
		if (edited === undefined) {
			throw new Error("the card was not redrawn");
		}
		expect(buttons(edited)).toEqual([]);
		expect(texts(edited)).toContain("を閉じた（<@U1>）");
		expect(done.ephemerals).toEqual([]);

		const again = await press(desk, card, alice);
		expect(again.ephemerals).toEqual(["この依頼はもう完了しています"]);
		expect(calls.filter((call) => call.method === "closeIssue")).toHaveLength(
			2,
		);
		expect(events).toEqual([
			{
				threadId: thread,
				repo,
				issueNumber: 3,
				kind: "completed",
				detail: { via: "handover", manualIssue: 12 },
			},
		]);
	});

	it("記録に失敗しても完了にする", async () => {
		const { close, desk, metrics, store } = twoChildrenAndManual();
		await close(10);
		const handover = handoverOf(await close(11));
		metrics.failing = true;
		const done = await press(desk, handoverCard(handover, thread, "ja"), alice);
		expect(done.ephemerals).toEqual([]);
		expect(store.find(handover.id)?.status).toBe("completed");
	});

	it("keeps the button when closing fails, and skips the issue already closed on retry", async () => {
		const { close, desk, github, calls, store } = twoChildrenAndManual();
		await close(10);
		const handover = handoverOf(await close(11));
		const card = handoverCard(handover, thread, "ja");
		const closeIssue = github.closeIssue.bind(github);
		let failParent = true;
		github.closeIssue = async (input) => {
			if (input.issue === 3 && failParent) {
				failParent = false;
				calls.push({ method: "closeIssue", input });
				throw forbidden();
			}
			return closeIssue(input);
		};

		const failed = await press(desk, card, alice);
		expect(failed.posts).toEqual([
			`${forbidden().reason}。もう一度「完了にする」を押してください`,
		]);
		expect(failed.edits).toHaveLength(1);
		const [redrawn] = failed.edits;
		if (redrawn === undefined) {
			throw new Error("the card was not redrawn");
		}
		expect(buttons(redrawn).map((button) => button.label)).toEqual([
			"完了にする",
		]);
		expect(store.find(handover.id)).toMatchObject({
			status: "offered",
			completedBy: null,
		});

		const retried = await press(desk, card, alice);
		expect(retried.posts).toEqual([]);
		expect(
			calls
				.filter((call) => call.method === "closeIssue")
				.map((call) => (call.input as { issue: number }).issue),
		).toEqual([12, 3, 3]);
		expect(store.find(handover.id)?.status).toBe("completed");
	});

	it("rejects a card for a handover the thread does not have", async () => {
		const { desk } = twoChildrenAndManual();
		const stale = await desk.press({ handover: 99 }, alice);
		expect(stale).toEqual({
			kind: "rejected",
			reason: "この完了の受け渡しはこのスレッドにありません",
		});
	});

	it("completes a request without children once its parent issue is closed, with no button", async () => {
		const fake = fakeGitHubOperations();
		const run = threadDatabase();
		const metrics = fakeMetrics();
		const desk = new ProgressDesk({
			store: new HandoverStore(run),
			reports: new ProgressReports(run),
			links: fakeLinks([]),
			users: fakeUsers(),
			github: fake.github,
			events: metrics.eventLog,
			threadId: thread,
			locale: () => "ja",
		});
		const closed: ProgressGitHubEvent = {
			kind: "issue_closed",
			deliveryId: "close-3",
			repo,
			issueNumber: 3,
			closeReason: "completed",
		};
		const posts = await desk.receiveGitHubEvent(link(3, "parent"), closed);
		const handover = handoverOf(posts);
		expect(handover).toMatchObject({
			manualIssueNumber: null,
			status: "completed",
			completedBy: null,
		});
		const card = handoverCard(handover, thread, "ja");
		expect(buttons(card)).toEqual([]);
		expect(texts(card)).toContain("が閉じ、依頼完了");
		expect(texts(card)).not.toContain("<@");
		expect(
			texts(handoverCard({ ...handover, requestedBy: alice }, thread, "ja")),
		).toContain(`✅ <@${alice.userId}> 親 Issue`);
		expect(fake.calls).toEqual([]);

		expect(
			await desk.receiveGitHubEvent(link(3, "parent"), {
				...closed,
				deliveryId: "redelivered",
			}),
		).toEqual([]);
		expect(metrics.events).toEqual([
			{
				threadId: thread,
				repo,
				issueNumber: 3,
				kind: "completed",
				detail: { via: "parent_closed", manualIssue: null },
			},
		]);
	});

	it("does not complete a request whose parent issue was closed as not planned", async () => {
		const fake = fakeGitHubOperations();
		const run = threadDatabase();
		const store = new HandoverStore(run);
		const metrics = fakeMetrics();
		const desk = new ProgressDesk({
			store,
			reports: new ProgressReports(run),
			links: fakeLinks([]),
			users: fakeUsers(),
			github: fake.github,
			events: metrics.eventLog,
			threadId: thread,
			locale: () => "ja",
		});
		const posts = await desk.receiveGitHubEvent(link(3, "parent"), {
			kind: "issue_closed",
			deliveryId: "close-3",
			repo,
			issueNumber: 3,
			closeReason: "not_planned",
		});
		expect(posts).toEqual([]);
		expect(store.forParent(repo, 3)).toBeNull();
		expect(metrics.events).toEqual([]);
	});

	it("hands nothing over for a manual issue or a parent issue that has children", async () => {
		const { desk } = twoChildrenAndManual();
		expect(await desk.issueClosed(link(12, "manual"))).toEqual([]);
		expect(await desk.issueClosed(link(3, "parent"))).toEqual([]);
	});

	/** Closes the manual #12 on GitHub and delivers its `issues.closed`. */
	function closeManual(
		setup: ReturnType<typeof twoChildrenAndManual>,
		deliveryId = "close-12",
	) {
		const held = setup.issues.get(`${repo}#12`);
		if (held !== undefined) {
			held.state = "closed";
			held.closeReason = "completed";
		}
		return setup.desk.receiveGitHubEvent(link(12, "manual"), {
			kind: "issue_closed",
			deliveryId,
			repo,
			issueNumber: 12,
			closeReason: "completed",
		});
	}

	it("手作業の Issue が子 Issue より先に閉じても親を閉じず、最後の子が閉じたら親を閉じて完了にする", async () => {
		const setup = twoChildrenAndManual();
		const { calls, issues, store, events } = setup;

		expect(await closeManual(setup)).toEqual([]);
		expect(issues.get(`${repo}#3`)?.state).toBe("open");
		expect(store.forParent(repo, 3)).toBeNull();

		expect(await setup.close(10)).toEqual([]);
		expect(issues.get(`${repo}#3`)?.state).toBe("open");

		const handover = handoverOf(await setup.close(11));
		expect(handover).toMatchObject({
			manualIssueNumber: 12,
			status: "completed",
			completedBy: null,
		});
		expect(
			calls
				.filter((call) => call.method === "closeIssue")
				.map((call) => call.input),
		).toEqual([{ repo, issue: 3, reason: "completed" }]);
		expect(issues.get(`${repo}#3`)?.state).toBe("closed");
		const card = handoverCard(handover, thread, "ja");
		expect(buttons(card)).toEqual([]);
		expect(texts(card)).toContain("が閉じ、依頼完了");
		expect(events).toEqual([
			{
				threadId: thread,
				repo,
				issueNumber: 3,
				kind: "completed",
				detail: { via: "manual_closed", manualIssue: 12 },
			},
		]);
	});

	it("「完了にする」を出したあとに手作業の Issue が GitHub で閉じると、親を閉じてそのカードを押せない完了の表示にする", async () => {
		const setup = twoChildrenAndManual();
		const { calls, issues, store, events } = setup;
		await setup.close(10);
		const offered = handoverOf(await setup.close(11));
		expect(offered.status).toBe("offered");
		store.rememberCard(offered.id, "card-1");

		const posts = await closeManual(setup);
		const handover = handoverOf(posts);
		expect(handover).toMatchObject({
			id: offered.id,
			status: "completed",
			cardMessageId: "card-1",
			completedBy: null,
		});
		expect(buttons(handoverCard(handover, thread, "ja"))).toEqual([]);
		expect(texts(handoverCard(handover, thread, "ja"))).toContain(
			"が閉じ、依頼完了",
		);
		expect(issues.get(`${repo}#3`)?.state).toBe("closed");
		expect(events).toEqual([
			{
				threadId: thread,
				repo,
				issueNumber: 3,
				kind: "completed",
				detail: { via: "manual_closed", manualIssue: 12 },
			},
		]);

		expect(await closeManual(setup, "redelivered")).toEqual([]);
		expect(
			await setup.desk.receiveGitHubEvent(link(3, "parent"), {
				kind: "issue_closed",
				deliveryId: "close-3",
				repo,
				issueNumber: 3,
				closeReason: "completed",
			}),
		).toEqual([]);
		expect(calls.filter((call) => call.method === "closeIssue")).toHaveLength(
			1,
		);
		expect(await setup.desk.press({ handover: offered.id }, alice)).toEqual({
			kind: "closed",
			handover: expect.objectContaining({ status: "completed" }),
		});
	});
});

describe("ProgressDesk の preview", () => {
	const sha = "a".repeat(40);
	const environmentUrl = "https://pr-110.preview.example.com/";
	const ready = (deliveryId = "preview-1"): ProgressGitHubEvent => ({
		kind: "preview_ready",
		deliveryId,
		repo,
		issueNumber: 10,
		prNumber: 110,
		prUrl: `https://github.com/${repo}/pull/110`,
		sha,
		environmentUrl,
	});

	/** A desk whose previews record what was captured instead of starting a browser. */
	function withPreviews() {
		const captured: { target: PreviewTarget; prUrl: string }[] = [];
		const previews: ProgressPreviews = {
			store: new PreviewStore(threadDatabase()),
			async capture(target, prUrl) {
				captured.push({ target, prUrl });
				return { kind: "markdown", text: `preview ${target.sha}` };
			},
		};
		return { ...twoChildrenAndManual({ previews }), captured };
	}

	it("result の preview_paths の後に deployment が来たら、その画面を1度だけ撮る", async () => {
		const { desk, captured } = withPreviews();
		const result = workerResult({ pr: 110, preview_paths: ["/settings"] });

		expect(await desk.receivePreviewPaths(child10, result)).toEqual([]);
		expect(await desk.receiveGitHubEvent(child10, ready())).toEqual(
			text(`preview ${sha}`),
		);
		expect(await desk.receiveGitHubEvent(child11, ready("preview-2"))).toEqual(
			[],
		);
		expect(captured).toEqual([
			{
				target: {
					repo,
					prNumber: 110,
					sha,
					environmentUrl,
					paths: ["/settings"],
				},
				prUrl: `https://github.com/${repo}/pull/110`,
			},
		]);
	});

	it("deployment が先に来たら、result が届いたときに撮る。preview_paths が無ければ URL だけの対象になる", async () => {
		const { desk, captured } = withPreviews();

		expect(await desk.receiveGitHubEvent(child10, ready())).toEqual([]);
		expect(
			await desk.receivePreviewPaths(child10, workerResult({ pr: 110 })),
		).toEqual(text(`preview ${sha}`));
		expect(captured.map(({ target }) => target.paths)).toEqual([[]]);
	});

	it("PR の無い result、失敗した job、CI Gate の result では何も覚えない", async () => {
		const { desk, captured } = withPreviews();
		await desk.receiveGitHubEvent(child10, ready());

		expect(await desk.receivePreviewPaths(child10, workerResult())).toEqual([]);
		expect(
			await desk.receivePreviewPaths(
				child10,
				workerResult({ pr: 110 }, "failure"),
			),
		).toEqual([]);
		expect(
			await desk.receivePreviewPaths(
				child10,
				ciGateResult({ pr: 110, outcome: "merged" }),
			),
		).toEqual([]);
		expect(captured).toEqual([]);
	});

	it("previews が無ければ preview_ready では何も出さない", async () => {
		const { desk } = twoChildrenAndManual();
		expect(await desk.receiveGitHubEvent(child10, ready())).toEqual([]);
	});
});

describe("ProgressDesk の完了前の Sentry の比較", () => {
	const project = { org: "acme", project: "web" };

	function withSentry(projectFor: ProgressSentry["projectFor"]) {
		const compared: { mergedAt: Date; now: Date }[] = [];
		const sentry: ProgressSentry = {
			projectFor,
			async compare(input) {
				compared.push({ mergedAt: input.mergedAt, now: input.now });
				return `Sentry ${input.project.org}/${input.project.project}`;
			},
			now: () => Date.parse("2026-12-02T00:00:00Z"),
		};
		return { ...twoChildrenAndManual({ sentry }), compared };
	}

	it("子 Issue を閉じた PR のうち最も早い merged_at から比べ、カードの直前に出す", async () => {
		const { close, mergedPulls, compared } = withSentry(async () => project);
		mergedPulls.set(`${repo}#10`, [
			{ repo, number: 110, mergedAt: Date.parse("2026-11-30T00:00:00Z") },
		]);
		mergedPulls.set(`${repo}#11`, [
			{ repo, number: 111, mergedAt: Date.parse("2026-11-29T12:00:00Z") },
			{ repo, number: 112, mergedAt: Date.parse("2026-12-01T00:00:00Z") },
		]);
		await close(10);

		const posts = await close(11);
		expect(posts[0]).toEqual({ kind: "markdown", text: "Sentry acme/web" });
		expect(posts[1]?.kind).toBe("handover");
		expect(compared).toEqual([
			{
				mergedAt: new Date("2026-11-29T12:00:00Z"),
				now: new Date("2026-12-02T00:00:00Z"),
			},
		]);
	});

	it("binding に sentry が無ければ、merge 済みの PR も読まずにカードだけを出す", async () => {
		const { close, calls, compared } = withSentry(async () => null);
		await close(10);

		const posts = await close(11);
		expect(posts.map((post) => post.kind)).toEqual(["handover"]);
		expect(compared).toEqual([]);
		expect(
			calls.filter((call) => call.method === "listMergedPullRequestsClosing"),
		).toEqual([]);
	});

	it("merge 済みの PR が見つからなければ比べない", async () => {
		const { close, compared } = withSentry(async () => project);
		await close(10);

		expect((await close(11)).map((post) => post.kind)).toEqual(["handover"]);
		expect(compared).toEqual([]);
	});
});

describe("英語のスレッドの進捗", () => {
	const issue10 = `[#10](https://github.com/${repo}/issues/10)`;
	const pull110 = `[#110](https://github.com/${repo}/pull/110)`;

	it("PR・止まった run・merge を英語で出す", async () => {
		const { desk } = twoChildrenAndManual({ locale: "en" });
		expect(desk.receiveResult(child10, workerResult({ pr: 110 }))).toEqual(
			text(`Opened a pull request for ${issue10}: ${pull110}`),
		);
		expect(
			desk.receiveResult(child10, ciGateResult({ pr: 110, outcome: "failed" })),
		).toEqual(
			text(
				[
					`The CI Gate of ${issue10} stopped (the review or CI did not pass)`,
					`PR ${pull110} · [Run log](https://github.com/${repo}/actions/runs/888)`,
				].join("\n"),
			),
		);
		expect(
			await desk.receiveGitHubEvent(child10, {
				kind: "pull_request_merged",
				deliveryId: "merged-110",
				repo,
				issueNumber: 10,
				prNumber: 110,
				prUrl: `https://github.com/${repo}/pull/110`,
			}),
		).toEqual(text(`Merged pull request ${pull110} for ${issue10}`));
	});

	it("result の失敗を英語の理由と run のリンクで出す", () => {
		const { desk } = twoChildrenAndManual({ locale: "en" });
		expect(desk.receiveResult(child10, workerResult({}, "failure"))).toEqual(
			text(
				[
					`The implementation of ${issue10} stopped (a step failed)`,
					`[Run log](${runUrl})`,
				].join("\n"),
			),
		);
	});

	it("完了の受け渡しのカードと、押したときに伝えることを英語で出す", async () => {
		const { close, desk } = twoChildrenAndManual({ locale: "en" });
		await close(10);
		const card = handoverCard(handoverOf(await close(11)), thread, "en");
		expect(texts(card)).toBe(
			`All child issues but the manual one done. Manual work left: <https://github.com/${repo}/issues/12|#12>\nThen press "Mark as done"`,
		);
		expect(buttons(card).map((button) => button.label)).toEqual([
			"Mark as done",
		]);

		const refused = await press(desk, card, mallory, "en");
		expect(refused.ephemerals).toEqual([
			"You are not registered, so you cannot mark this as done. Tell the agent your GitHub username in the thread to link it",
		]);

		const done = await press(desk, card, alice, "en");
		const [edited] = done.edits;
		if (edited === undefined) {
			throw new Error("the card was not redrawn");
		}
		expect(texts(edited)).toBe(
			`✅ Closed <https://github.com/${repo}/issues/12|#12> and <https://github.com/${repo}/issues/3|#3> (<@U1>)`,
		);
		const again = await press(desk, card, alice, "en");
		expect(again.ephemerals).toEqual(["This request is already done"]);
		expect(await desk.press({ handover: 99 }, alice)).toEqual({
			kind: "rejected",
			reason: "This handover is not in this thread",
		});
	});

	it("起動しない workflow と閉じた manual Issue を英語で出す", () => {
		expect(
			notStartedMessage(
				{ repo, issue: 10, workflow: "planner", minutes: 15 },
				"en",
			),
		).toBe(
			`The planning (planner) for ${issue10} has not started 15 minutes after the label. Check that Actions is enabled and the workflow is in the repo (labeling again waits once more)`,
		);
		expect(parentClosedMessage(repo, 12, 3, "en")).toBe(
			`Manual issue [#12](https://github.com/${repo}/issues/12) closed, so parent issue [#3](https://github.com/${repo}/issues/3) was closed too`,
		);
	});
});

describe("parseHandoverAction", () => {
	it("reads only 「完了にする」 with a well-formed value", () => {
		expect(
			parseHandoverAction("handover:complete", JSON.stringify({ handover: 4 })),
		).toEqual({ handover: 4 });
		expect(
			parseHandoverAction("question:rest", JSON.stringify({ handover: 4 })),
		).toBeNull();
		expect(parseHandoverAction("handover:complete", "{")).toBeNull();
		expect(
			parseHandoverAction(
				"handover:complete",
				JSON.stringify({ handover: "4" }),
			),
		).toBeNull();
	});
});
