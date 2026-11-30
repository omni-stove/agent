import { GitHubError } from "../github/errors";
import type { ThreadStore } from "../questions/store";
import type { CiGateResult, IssueWorkerResult } from "../results/types";
import type {
	ChatUser,
	DecisionAnswer,
	DecisionLog,
	DecisionOrigin,
	DecisionRecord,
	GitHubOperations,
	IssueThreadLink,
	NeedsDecision,
	UserRegistry,
	WorkflowResultEnvelope,
} from "../types";
import type { DecisionActionPayload } from "./card";
import { ciGateDecision, resumesWorker, WORKER_MODES } from "./ci-gate";
import { decisionComment } from "./comment";
import { DecisionError } from "./errors";

/**
 * What came of a workflow result handed to {@link DecisionDesk.ask}.
 *
 * - `asked`: the decision is recorded and has no card yet; post `decisionCard(decision)` and remember its
 *   message with {@link DecisionDesk.rememberCard}.
 * - `duplicate`: the run's decision was delivered before and its card is already posted; post nothing.
 * - `rejected`: the decision cannot be asked (it is malformed, or no label is known to resume the worker
 *   with) and was not recorded; `reason` can be posted to the thread.
 * - `ignored`: the result asks nothing, or no request of the thread has its issue; `reason` is for the log.
 */
export type AskOutcome =
	| { kind: "asked" | "duplicate"; decision: DecisionRecord }
	| { kind: "rejected" | "ignored"; reason: string };

/**
 * What came of an answer to a decision, or of 「送り直す」.
 *
 * - `unregistered`: the user is not registered; nothing was recorded.
 * - `rejected`: the answer does not fit (no such decision, an unknown option, blank text, 「任せる」 without a
 *   recommendation); nothing was recorded. `reason` can be shown to the user.
 * - `closed`: the decision was already decided (or, for 「送り直す」, is not waiting for a retry); nothing was
 *   recorded.
 * - `resumed`: the answer was commented on the PR (or issue) and the resume label was put on again; for
 *   「手元で引き取る」 on a CI Gate decision, the label was taken off and left off instead.
 * - `resume_failed`: the answer is recorded, but writing it to GitHub failed; `reason` can be posted to the
 *   thread. {@link DecisionDesk.resend} (the card's 「送り直す」) tries again.
 *
 * All but `unregistered` and `rejected` carry the decision to redraw the card with. Rejections are returned
 * rather than thrown because the outcome crosses the sub-agent RPC boundary, where error classes are lost.
 */
export type DecisionOutcome =
	| { kind: "unregistered" }
	| { kind: "rejected"; reason: string }
	| { kind: "closed"; decision: DecisionRecord }
	| { kind: "resumed"; decision: DecisionRecord; commentUrl: string }
	| { kind: "resume_failed"; decision: DecisionRecord; reason: string };

/**
 * Takes the decisions a thread's workflow results ask for — issue-worker's `needs_decision`, and CI Gate's
 * `autofix_given_up` with the agent's fixed choices — records the answers given on the card or in words, and
 * resumes the worker with them.
 *
 * Answers are written to the thread's SQLite without going through the model. Only registered users may
 * answer, and a decision is answered once: the first answer moves it to `resuming` before GitHub is called,
 * so two presses arriving together write the decision once.
 */
export class DecisionDesk {
	readonly #decisions: DecisionLog;
	readonly #requests: Pick<ThreadStore, "requestForIssue">;
	readonly #users: UserRegistry;
	readonly #github: GitHubOperations;

	/**
	 * @param deps `decisions` holds the asks; `requests` finds the thread's request an ask belongs to.
	 */
	constructor(deps: {
		decisions: DecisionLog;
		requests: Pick<ThreadStore, "requestForIssue">;
		users: UserRegistry;
		github: GitHubOperations;
	}) {
		this.#decisions = deps.decisions;
		this.#requests = deps.requests;
		this.#users = deps.users;
		this.#github = deps.github;
	}

	/**
	 * Takes a workflow result about one of the thread's issues and records the decision it asks for, so that its
	 * card can be posted. The decision belongs to the request whose parent issue is `issue.parentIssueNumber`.
	 *
	 * - issue-worker: remembers the result's `label` as the issue's worker label, then records its
	 *   `needs_decision` with that label as the one that resumes the worker. Pass every issue-worker result, also
	 *   those without `needs_decision`, so that a later CI Gate decision on the issue knows the label.
	 * - ci-gate: when the `outcome` is `autofix_given_up`, records the fixed choices of {@link ciGateDecision}
	 *   (retry, or take the PR over by hand). The label that resumes the worker is the one remembered from the
	 *   issue's issue-worker results; failing that, the one issue-worker mode label (`bug`, `implementation`,
	 *   `prototype`, `security`) on the issue on GitHub.
	 *
	 * The same result may be delivered again; a run's decision is recorded once.
	 *
	 * @param issue The result's issue as found in `IssueThreadLookup`; for CI Gate, one of the issues its PR
	 *   closes.
	 * @throws {GitHubError} If reading the issue's labels from GitHub fails. The result is not recorded, so the
	 *   caller can fail the delivery and have it sent again.
	 */
	async ask(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<AskOutcome> {
		if (envelope.kind === "issue-worker") {
			return envelope.result === null
				? withoutResult(envelope)
				: this.#askFromWorker(issue, envelope, envelope.result);
		}
		return envelope.result === null
			? withoutResult(envelope)
			: this.#askFromCiGate(issue, envelope, envelope.result);
	}

	#askFromWorker(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
		result: IssueWorkerResult,
	): AskOutcome {
		if (result.label.trim() !== "") {
			this.#decisions.noteWorkerLabel({
				repo: issue.repo,
				issueNumber: issue.issueNumber,
				runId: envelope.run_id,
				label: result.label,
			});
		}
		if (result.needs_decision === undefined) {
			return {
				kind: "ignored",
				reason: "the issue-worker result has no needs_decision",
			};
		}
		const request = this.#request(issue);
		if (request.kind === "ignored") {
			return request;
		}
		return this.#record({
			issue,
			envelope,
			requestId: request.id,
			prNumber: result.pr ?? null,
			origin: "issue-worker",
			decision: { ...result.needs_decision, resume_label: result.label },
		});
	}

	async #askFromCiGate(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
		result: CiGateResult,
	): Promise<AskOutcome> {
		if (result.outcome !== "autofix_given_up") {
			return {
				kind: "ignored",
				reason: `CI Gate ended with ${result.outcome}, which asks nothing`,
			};
		}
		const request = this.#request(issue);
		if (request.kind === "ignored") {
			return request;
		}
		const label =
			this.#decisions.workerLabel(issue.repo, issue.issueNumber) ??
			(await this.#workerLabelOnIssue(issue));
		if (label === null) {
			return {
				kind: "rejected",
				reason: `PR #${result.pr} の自動修正が直りませんでしたが、#${issue.issueNumber} で worker を起動したラベルが分からないため、再試行するか手元で引き取るかを聞けません。PR を確かめてください: https://github.com/${issue.repo}/pull/${result.pr}`,
			};
		}
		return this.#record({
			issue,
			envelope,
			requestId: request.id,
			prNumber: result.pr,
			origin: "ci-gate",
			decision: ciGateDecision(result.pr, label),
		});
	}

	#request(
		issue: IssueThreadLink,
	): { kind: "found"; id: number } | { kind: "ignored"; reason: string } {
		const request = this.#requests.requestForIssue(
			issue.repo,
			issue.parentIssueNumber,
		);
		return request === null
			? {
					kind: "ignored",
					reason: `no request of this thread has ${issue.repo}#${issue.parentIssueNumber}`,
				}
			: { kind: "found", id: request.id };
	}

	// Taking more than one mode label would be a guess at which one the worker reads, so that is refused instead.
	async #workerLabelOnIssue(issue: IssueThreadLink): Promise<string | null> {
		const state = await this.#github.getIssue({
			repo: issue.repo,
			issue: issue.issueNumber,
		});
		const modes: readonly string[] = WORKER_MODES;
		const [only, ...others] = state.labels.filter((label) =>
			modes.includes(label),
		);
		return only !== undefined && others.length === 0 ? only : null;
	}

	#record(input: {
		issue: IssueThreadLink;
		envelope: WorkflowResultEnvelope;
		requestId: number;
		prNumber: number | null;
		origin: DecisionOrigin;
		decision: NeedsDecision;
	}): AskOutcome {
		const { issue, envelope } = input;
		let recorded: DecisionRecord;
		try {
			recorded = this.#decisions.record({
				requestId: input.requestId,
				repo: issue.repo,
				issueNumber: issue.issueNumber,
				prNumber: input.prNumber,
				runId: envelope.run_id,
				origin: input.origin,
				decision: input.decision,
			});
		} catch (error) {
			if (error instanceof DecisionError) {
				return {
					kind: "rejected",
					reason: `#${issue.issueNumber} の ${envelope.kind} が求めた判断を受け取れませんでした: ${error.message}。run を確かめてください: ${envelope.run_url}`,
				};
			}
			throw error;
		}
		return {
			kind: recorded.cardMessageId === null ? "asked" : "duplicate",
			decision: recorded,
		};
	}

	/** Remembers `messageId` as the card of decision `decisionId`, so that an answer in words can redraw it. */
	rememberCard(decisionId: number, messageId: string): void {
		this.#decisions.rememberCard(decisionId, messageId);
	}

	/** Records `answer` by `user` on the decision, then writes it to GitHub and resumes the worker. */
	async answer(input: {
		decisionId: number;
		answer: DecisionAnswer;
		user: ChatUser;
	}): Promise<DecisionOutcome> {
		const registered = await this.#users.find(input.user);
		if (registered === null) {
			return { kind: "unregistered" };
		}
		// From here to the first await nothing else of the thread runs, so the open check and the write agree.
		const current = this.#decisions.find(input.decisionId);
		if (current === null) {
			return {
				kind: "rejected",
				reason: "この判断はこのスレッドにありません",
			};
		}
		if (current.answer !== null) {
			return { kind: "closed", decision: current };
		}
		let decided: DecisionRecord;
		try {
			decided = this.#decisions.decide({
				id: input.decisionId,
				answer: input.answer,
				decidedBy: input.user,
			});
		} catch (error) {
			if (error instanceof DecisionError) {
				return { kind: "rejected", reason: error.message };
			}
			throw error;
		}
		return this.#resume(decided, registered.githubLogin);
	}

	/** Does what a decision card's button asks for (see {@link DecisionActionPayload}). */
	press(
		payload: DecisionActionPayload,
		user: ChatUser,
	): Promise<DecisionOutcome> {
		const decisionId = payload.decision;
		switch (payload.kind) {
			case "option":
				return this.answer({
					decisionId,
					answer: { kind: "option", optionId: payload.option },
					user,
				});
			case "delegate":
				return this.answer({
					decisionId,
					answer: { kind: "delegated" },
					user,
				});
			case "resend":
				return this.resend({ decisionId, user });
		}
	}

	/** Returns the thread's decisions that are not answered yet, oldest first. */
	open(): DecisionRecord[] {
		return this.#decisions.open();
	}

	/**
	 * Writes a decision to GitHub and resumes the worker again after {@link answer} returned `resume_failed`.
	 * A comment already posted is not posted again.
	 *
	 * @returns `closed` if the decision is not waiting for a retry, otherwise as {@link answer}.
	 */
	async resend(input: {
		decisionId: number;
		user: ChatUser;
	}): Promise<DecisionOutcome> {
		if ((await this.#users.find(input.user)) === null) {
			return { kind: "unregistered" };
		}
		const current = this.#decisions.find(input.decisionId);
		if (current === null) {
			return { kind: "rejected", reason: "この判断はこのスレッドにありません" };
		}
		// Looked up before the claim: a throw after it would leave the decision `resuming` with no way to retry.
		const decider =
			current.answer === null
				? null
				: await this.#users.find(current.answer.decidedBy);
		const claimed = this.#decisions.claimResume(input.decisionId);
		if (claimed === null) {
			return {
				kind: "closed",
				decision: this.#decisions.find(input.decisionId) ?? current,
			};
		}
		return this.#resume(claimed, decider?.githubLogin ?? null);
	}

	// The worker starts on the `labeled` event, so the resume label is removed and added back even when it is
	// still on the issue. The comment goes first because the worker reads it once it resumes. Taking a PR over by
	// hand leaves the label off, or a later relabel by anyone would set the worker on the PR being edited.
	async #resume(
		decision: DecisionRecord,
		login: string | null,
	): Promise<DecisionOutcome> {
		try {
			let url = decision.commentUrl;
			if (url === null) {
				({ url } = await this.#github.commentOnIssue({
					repo: decision.repo,
					issue: decision.prNumber ?? decision.issueNumber,
					body: decisionComment(decision, login),
				}));
				this.#decisions.noteComment(decision.id, url);
			}
			await this.#github.removeLabel({
				repo: decision.repo,
				issue: decision.issueNumber,
				label: decision.resumeLabel,
			});
			if (resumesWorker(decision)) {
				await this.#github.addLabels({
					repo: decision.repo,
					issue: decision.issueNumber,
					labels: [decision.resumeLabel],
				});
			}
			return {
				kind: "resumed",
				decision: this.#decisions.settleResume(decision.id, true),
				commentUrl: url,
			};
		} catch (error) {
			const failed = this.#decisions.settleResume(decision.id, false);
			if (error instanceof GitHubError) {
				return {
					kind: "resume_failed",
					decision: failed,
					reason: error.reason,
				};
			}
			throw error;
		}
	}
}

function withoutResult(envelope: WorkflowResultEnvelope): AskOutcome {
	return {
		kind: "ignored",
		reason: `the ${envelope.kind} run ended (${envelope.job_result}) without a result`,
	};
}
