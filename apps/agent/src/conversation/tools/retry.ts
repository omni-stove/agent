import { WORKER_MODES } from "../../decisions/ci-gate";
import { GitHubError } from "../../github/errors";
import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	PullRequestRef,
	RepoName,
	RequestEventLog,
	RequestRecord,
	SubIssue,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { issueName, MANUAL_LABEL } from "./request-tree";

/** The input of `retry`, as the model sends it. */
export interface RetryInput {
	issue_number: number;
	instruction: string | null;
}

/** What `retry` returns to the model. */
export interface RetryOutput {
	/** The line to post to the thread. */
	reply: string;
	issue_url: string;
	/** The worker label taken off and put back on. */
	label: string;
	/** The comments that wrote the instruction down: on the issue first, then on its open PRs. */
	comment_urls: string[];
}

/** The heading of the comment that hands a retry's instruction to the worker. */
export const RETRY_HEADING = "## やり直しの指示";

/**
 * Builds the conversation tool `retry`, which starts issue-worker again on a child issue of the thread's request
 * (the parent issue when the request has no children) by taking its worker label off and putting it back on.
 *
 * An instruction, when given, is commented first on the issue and then on each open pull request that will close
 * it, where the worker reads it (`gh issue view` / `gh pr view`). The issue must be open, carry a worker label
 * (`bug` / `implementation` / `prototype` / `security`; an issue still waiting for its "blocked by" has none) and
 * have no planner or issue-worker run in flight; otherwise, and for an issue outside the thread's request, it is
 * refused before anything is written to GitHub. Only registered users may call it.
 *
 * The request is the thread's newest one that has a parent issue and is not cancelled. Register it in the turn's
 * `ToolRegistry`.
 *
 * A retry that put the label back on records a `retried` event for the request, with the issue, the label and
 * whether an instruction was given as `detail`.
 *
 * @param deps `store` is the thread's SQLite; `runs` the run ledger (D1's `runs`); `events` where the event is
 *   recorded.
 */
export function retryTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	runs: IssueRunLookup;
	users: UserRegistry;
	events: RequestEventLog;
}): ConversationTool<RetryInput, RetryOutput> {
	return {
		name: "retry",
		description: [
			"Start the issue worker again on one issue of this thread's request: a child issue, or the parent issue",
			"when the request has no children. Call it when the user asks to redo or re-run an issue (e.g.",
			"「#12 をやり直して」「権限を直したのでもう一度動かして」). Put what the user wants done differently in",
			"instruction, as a concise, self-contained statement in the user's language; it is commented on the issue",
			"and its open pull request for the worker to read. Set instruction to null when the user only asks to run",
			"it again. If you do not know which issue is meant, call read_tree first. After it succeeds, post `reply`",
			"as it is.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				issue_number: {
					type: "integer",
					description:
						"The number of the issue to retry, e.g. 12 for #12, as listed by read_tree.",
				},
				instruction: {
					type: ["string", "null"],
					description:
						"What the worker should do differently this time, or null to just run it again.",
				},
			},
			required: ["issue_number", "instruction"],
			additionalProperties: false,
		},
		async run(input, context) {
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const request = deps.store.latestRequestWithIssue();
			if (request === null || request.issueNumber === null) {
				throw new ToolError("このスレッドには起票した依頼がありません");
			}
			const target = await targetOf(deps.github, request, input.issue_number);
			const name = issueName(request.repo, target);
			const ref = { repo: target.repo, issue: target.number };
			const [issue, runs] = await Promise.all([
				deps.github.getIssue(ref),
				deps.runs.activeOn({ repo: target.repo, issueNumber: target.number }),
			]);
			if (issue.state === "closed") {
				throw new ToolError(
					`${name} は閉じているため、やり直せません。やり直すなら GitHub で Issue を開き直してから頼んでください`,
				);
			}
			const running = runs.find((run) => run.status === "running");
			if (running !== undefined) {
				throw new ToolError(
					`${name} では ${running.workflow} が実行中です（https://github.com/${running.repo}/actions/runs/${running.runId}）。終わってからやり直してください`,
				);
			}
			const expected = runs[0];
			if (expected !== undefined) {
				throw new ToolError(
					`${name} は ${expected.workflow} の起動を待っています。起動しないままなら、このスレッドで知らせます。その後でやり直してください`,
				);
			}
			const modes: readonly string[] = WORKER_MODES;
			const label = issue.labels.find((l) => modes.includes(l));
			if (label === undefined) {
				throw new ToolError(
					await missingLabelReason(deps.github, name, ref, issue.labels),
				);
			}
			const instruction = input.instruction?.trim() ?? "";
			const pulls: PullRequestRef[] =
				instruction === ""
					? []
					: await deps.github.listOpenPullRequestsClosing(ref);
			const commentUrls: string[] = [];
			let labelRemoved = false;
			try {
				if (instruction !== "") {
					const body = retryComment(instruction, actor.user.githubLogin);
					commentUrls.push(
						(await deps.github.commentOnIssue({ ...ref, body })).url,
					);
					for (const pull of pulls) {
						commentUrls.push(
							(
								await deps.github.commentOnIssue({
									repo: pull.repo,
									issue: pull.number,
									body,
								})
							).url,
						);
					}
				}
				await deps.github.removeLabel({ ...ref, label });
				labelRemoved = true;
				await deps.github.addLabels({ ...ref, labels: [label] });
			} catch (error) {
				if (!(error instanceof GitHubError)) {
					throw error;
				}
				throw new ToolError(
					partialFailure({ name, label, commentUrls, labelRemoved, error }),
				);
			}
			await deps.events.record({
				threadId: context.threadId,
				repo: request.repo,
				issueNumber: request.issueNumber,
				kind: "retried",
				detail: {
					issue: target.number,
					label,
					instructed: instruction !== "",
				},
			});
			return {
				reply:
					instruction === ""
						? `${name} の worker をやり直します（${label}）: ${issue.url}`
						: `${name} の worker を指示つきでやり直します（${label}）: ${issue.url}`,
				issue_url: issue.url,
				label,
				comment_urls: commentUrls,
			};
		},
	};
}

/**
 * Finds `issueNumber` among the request's sub-issues, or the parent issue itself for a request without them.
 * A number found in more than one repo is taken from the request's repo.
 */
async function targetOf(
	github: GitHubOperations,
	request: RequestRecord,
	issueNumber: number,
): Promise<{ repo: RepoName; number: number }> {
	const parent = request.issueNumber;
	if (parent === null) {
		throw new Error(`request ${request.id} has no parent issue`);
	}
	const children: SubIssue[] = await github.listSubIssues({
		repo: request.repo,
		issue: parent,
	});
	if (issueNumber === parent) {
		if (children.length > 0) {
			throw new ToolError(
				`#${parent} は親 Issue で、worker は子 Issue で動きます。やり直す子 Issue を指定してください`,
			);
		}
		return { repo: request.repo, number: parent };
	}
	const matches = children.filter((child) => child.number === issueNumber);
	const match =
		matches.find(
			(child) => child.repo.toLowerCase() === request.repo.toLowerCase(),
		) ?? matches[0];
	if (match === undefined) {
		throw new ToolError(
			`#${issueNumber} はこのスレッドの依頼（#${parent}）の Issue ではないため、やり直せません`,
		);
	}
	return { repo: match.repo, number: match.number };
}

async function missingLabelReason(
	github: GitHubOperations,
	name: string,
	ref: { repo: RepoName; issue: number },
	labels: readonly string[],
): Promise<string> {
	if (labels.includes(MANUAL_LABEL)) {
		return `${name} はあなたの番の manual Issue で、worker では動かせません`;
	}
	const waiting = (await github.listBlockedBy(ref)).filter(
		(blocker) => blocker.state === "open",
	);
	if (waiting.length > 0) {
		const names = waiting.map((w) => issueName(ref.repo, w)).join(", ");
		return `${name} は ${names} を待っているため、まだ worker のラベルが付いていません。待っている Issue が閉じると自動で始まります`;
	}
	return `${name} には worker のラベル（${WORKER_MODES.join(" / ")}）が付いていないため、やり直せません`;
}

function partialFailure(input: {
	name: string;
	label: string;
	commentUrls: readonly string[];
	labelRemoved: boolean;
	error: GitHubError;
}): string {
	const { name, label, commentUrls, labelRemoved, error } = input;
	if (labelRemoved) {
		return `${name} からラベル ${label} を外しましたが、付け直せなかったため worker は動いていません。GitHub で ${name} に ${label} を付けてください（${error.reason}）`;
	}
	if (commentUrls.length > 0) {
		return `指示は ${commentUrls.join("、")} に書きましたが、その先に失敗したため worker は動いていません（${error.reason}）`;
	}
	return error.reason;
}

/**
 * Builds the comment that hands a retry's instruction to the worker.
 *
 * @param login The GitHub login of who asked, written without `@` so that asking does not notify them.
 */
export function retryComment(instruction: string, login: string): string {
	return [
		RETRY_HEADING,
		"",
		"スレッドで worker のやり直しを頼まれました。次の指示を前提に続けてください。",
		"",
		instruction.trim(),
		"",
		`- 依頼者: ${login}`,
		"",
	].join("\n");
}
