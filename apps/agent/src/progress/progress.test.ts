import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import type { AgentNotify } from "../notify/types";
import type { QuestionActionEvent } from "../questions/actions";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	mallory,
	threadDatabase,
} from "../questions/thread.test-helper";
import type {
	ChatUser,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
} from "../types";
import { handleHandoverAction } from "./actions";
import { handoverCard, parseHandoverAction } from "./card";
import { ProgressDesk, type ProgressPost } from "./desk";
import { progressMessage } from "./messages";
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

/** Parent #3 with children #10 and #11 and the manual #12, all open on the fake GitHub. */
function twoChildrenAndManual() {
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
	const desk = new ProgressDesk({
		store,
		links: fakeLinks([
			link(10, "child"),
			link(11, "child"),
			link(12, "manual"),
		]),
		users: fakeUsers(),
		github: fake.github,
	});
	/** Closes `issue` on GitHub and notifies its PR's merge, as CI Gate does. */
	const merge = (issue: number) => {
		const held = fake.issues.get(`${repo}#${issue}`);
		if (held !== undefined) {
			held.state = "closed";
			held.closeReason = "completed";
		}
		return desk.receive(
			link(issue, "child"),
			notify({
				issue,
				pr: issue + 100,
				event: "run_finished",
				workflow: "ci-gate",
				conclusion: "merged",
			}),
		);
	};
	return { ...fake, run, store, desk, merge };
}

function notify(
	fields: Partial<AgentNotify> & Pick<AgentNotify, "event" | "workflow">,
): AgentNotify {
	return {
		repo,
		issue: 10,
		run_id: "777",
		run_url: `https://github.com/${repo}/actions/runs/777`,
		...fields,
	};
}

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
async function press(desk: ProgressDesk, card: CardElement, user: ChatUser) {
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
	const handled = await handleHandoverAction(event, (payload, presser) =>
		desk.press(payload, presser),
	);
	return { handled, edits, ephemerals, posts };
}

describe("progressMessage", () => {
	it("posts nothing when a run starts", () => {
		expect(
			progressMessage(
				notify({ event: "run_started", workflow: "issue-worker" }),
			),
		).toBeNull();
	});

	it("links the PR an issue-worker run opened", () => {
		expect(
			progressMessage(
				notify({
					event: "run_finished",
					workflow: "issue-worker",
					conclusion: "success",
					pr: 110,
				}),
			),
		).toBe(
			`[#10](https://github.com/${repo}/issues/10) の PR を作りました: [#110](https://github.com/${repo}/pull/110)`,
		);
	});

	it("gives the reason and the run's link when a run fails or is cancelled", () => {
		const failed = progressMessage(
			notify({
				event: "run_finished",
				workflow: "issue-worker",
				conclusion: "failure",
			}),
		);
		expect(failed).toContain("実装（issue-worker）が止まりました");
		expect(failed).toContain("理由: run が失敗で終わりました");
		expect(failed).toContain(
			`実行の記録: https://github.com/${repo}/actions/runs/777`,
		);
		const cancelled = progressMessage(
			notify({
				event: "run_finished",
				workflow: "ci-gate",
				conclusion: "cancelled",
				pr: 110,
			}),
		);
		expect(cancelled).toContain("CI Gate が止まりました");
		expect(cancelled).toContain("理由: run が取り消されました");
		expect(cancelled).toContain(
			`PR: [#110](https://github.com/${repo}/pull/110)`,
		);
	});

	it("says a merge was done", () => {
		expect(
			progressMessage(
				notify({
					event: "run_finished",
					workflow: "ci-gate",
					conclusion: "merged",
					pr: 110,
				}),
			),
		).toBe(
			`[#10](https://github.com/${repo}/issues/10) の PR [#110](https://github.com/${repo}/pull/110) を merge しました。`,
		);
	});

	it("names the issue that can now be worked on", () => {
		expect(
			progressMessage(
				notify({ event: "issues_unblocked", workflow: "unblock", issue: 11 }),
			),
		).toBe(
			`[#11](https://github.com/${repo}/issues/11) に着手できるようになりました。`,
		);
	});

	it("leaves a decision to its card, and a planner's success to its webhook", () => {
		expect(
			progressMessage(
				notify({
					event: "run_finished",
					workflow: "issue-worker",
					conclusion: "success",
					pr: 110,
					needs_decision: {
						reason: "どちらにしますか",
						options: [{ id: "a", label: "A", description: "" }],
						resume_label: "implementation",
					},
				}),
			),
		).toBeNull();
		expect(
			progressMessage(
				notify({
					event: "run_finished",
					workflow: "planner",
					conclusion: "success",
				}),
			),
		).toBeNull();
	});
});

describe("ProgressDesk", () => {
	it("hands the manual issue over only after the second of two children is merged", async () => {
		const { merge } = twoChildrenAndManual();

		const first = await merge(10);
		expect(first).toEqual([
			{
				kind: "markdown",
				text: `[#10](https://github.com/${repo}/issues/10) の PR [#110](https://github.com/${repo}/pull/110) を merge しました。`,
			},
		]);

		const second = await merge(11);
		expect(second[0]).toEqual({
			kind: "markdown",
			text: `[#11](https://github.com/${repo}/issues/11) の PR [#111](https://github.com/${repo}/pull/111) を merge しました。`,
		});
		const handover = handoverOf(second);
		expect(handover).toMatchObject({
			repo,
			parentIssueNumber: 3,
			manualIssueNumber: 12,
			status: "offered",
		});
		const card = handoverCard(handover);
		expect(texts(card)).toContain(`#12 https://github.com/${repo}/issues/12`);
		expect(buttons(card).map((button) => button.label)).toEqual(["完了にする"]);
	});

	it("does not hand the same completion over twice", async () => {
		const { merge, desk } = twoChildrenAndManual();
		await merge(10);
		handoverOf(await merge(11));

		expect(await merge(11)).toHaveLength(1);
		expect(await desk.issueClosed(link(10, "child"))).toEqual([]);
	});

	it("takes the merged child as closed even before GitHub shows it closed", async () => {
		const { desk, issues } = twoChildrenAndManual();
		const closed = issues.get(`${repo}#10`);
		if (closed !== undefined) {
			closed.state = "closed";
		}
		const posts = await desk.receive(
			link(11, "child"),
			notify({
				issue: 11,
				event: "run_finished",
				workflow: "ci-gate",
				conclusion: "merged",
			}),
		);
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
		const { merge, desk, calls, issues } = twoChildrenAndManual();
		await merge(10);
		const card = handoverCard(handoverOf(await merge(11)));

		const refused = await press(desk, card, mallory);
		expect(refused.handled).toBe(true);
		expect(refused.ephemerals).toEqual([
			"登録されていないため完了にできません。登録済みの人に、agent への登録を頼んでください",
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
		expect(texts(edited)).toContain("完了にしました（<@U1>）");
		expect(done.ephemerals).toEqual([]);

		const again = await press(desk, card, alice);
		expect(again.ephemerals).toEqual(["この依頼はもう完了しています"]);
		expect(calls.filter((call) => call.method === "closeIssue")).toHaveLength(
			2,
		);
	});

	it("keeps the button when closing fails, and skips the issue already closed on retry", async () => {
		const { merge, desk, github, calls, store } = twoChildrenAndManual();
		await merge(10);
		const handover = handoverOf(await merge(11));
		const card = handoverCard(handover);
		const close = github.closeIssue.bind(github);
		let failParent = true;
		github.closeIssue = async (input) => {
			if (input.issue === 3 && failParent) {
				failParent = false;
				calls.push({ method: "closeIssue", input });
				throw forbidden();
			}
			return close(input);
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

	it("completes a request without children once its parent issue is merged, with no button", async () => {
		const fake = fakeGitHubOperations();
		const desk = new ProgressDesk({
			store: new HandoverStore(threadDatabase()),
			links: fakeLinks([]),
			users: fakeUsers(),
			github: fake.github,
		});
		const posts = await desk.receive(
			link(3, "parent"),
			notify({
				issue: 3,
				pr: 103,
				event: "run_finished",
				workflow: "ci-gate",
				conclusion: "merged",
			}),
		);
		const handover = handoverOf(posts);
		expect(handover).toMatchObject({
			manualIssueNumber: null,
			status: "completed",
			completedBy: null,
		});
		const card = handoverCard(handover);
		expect(buttons(card)).toEqual([]);
		expect(texts(card)).toContain("この依頼は完了しました");
		expect(fake.calls).toEqual([]);
	});

	it("hands nothing over for a manual issue or a parent issue that has children", async () => {
		const { desk } = twoChildrenAndManual();
		expect(await desk.issueClosed(link(12, "manual"))).toEqual([]);
		expect(await desk.issueClosed(link(3, "parent"))).toEqual([]);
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
