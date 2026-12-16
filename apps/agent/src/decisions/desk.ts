import { GitHubError } from "../github/errors";
import type { LocaleSource } from "../i18n/locale";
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
	RequestEventLog,
	ThreadGitHubEvent,
	UserRegistry,
	WorkflowResultEnvelope,
} from "../types";
import type { DecisionActionPayload } from "./card";
import { ciGateDecision, WORKER_MODES } from "./ci-gate";
import { decisionComment } from "./comment";
import { DecisionError } from "./errors";
import {
	noChangeDecision,
	refixRequest,
	resumeAction,
	stuckPullRequestDecision,
} from "./github-asks";
import { decisionWords } from "./messages";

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
 * - `closed`: the decision was already decided (or, for 「送り直す」, is not waiting for a retry: neither failed
 *   nor left `resuming` for `STALE_RESUMING_MS`); nothing was recorded.
 * - `resumed`: the answer was commented on the PR (or issue) and handed back as `resumeAction` says: the resume
 *   label put on again, taken off and left off (「手元で引き取る」), the issue closed, or `fix-request.yml`
 *   asked to fix the PR again.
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
 * `autofix_given_up` with the agent's fixed choices — and those the agent asks from GitHub events (a worker run
 * that changed nothing, a PR CI Gate left for a person), records the answers given on the card or in words, and
 * hands them back to GitHub.
 *
 * Answers are written to the thread's SQLite without going through the model. Only registered users may
 * answer, and a decision is answered once: the first answer moves it to `resuming` before GitHub is called,
 * so two presses arriving together write the decision once.
 *
 * @feature answer_question
 */
export class DecisionDesk {
	readonly #decisions: DecisionLog;
	readonly #requests: Pick<ThreadStore, "requestForIssue" | "request">;
	readonly #users: UserRegistry;
	readonly #github: GitHubOperations;
	readonly #events: RequestEventLog;
	readonly #threadId: string;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `decisions` holds the asks; `requests` finds the thread's request an ask belongs to; `events`
	 *   records each decision card posted (`decision_asked`) under `threadId`, the Chat SDK thread ID; `locale` is
	 *   the thread's language, which the asks it writes and the reasons it returns are in.
	 */
	constructor(deps: {
		decisions: DecisionLog;
		requests: Pick<ThreadStore, "requestForIssue" | "request">;
		users: UserRegistry;
		github: GitHubOperations;
		events: RequestEventLog;
		threadId: string;
		locale: LocaleSource;
	}) {
		this.#decisions = deps.decisions;
		this.#requests = deps.requests;
		this.#users = deps.users;
		this.#github = deps.github;
		this.#events = deps.events;
		this.#threadId = deps.threadId;
		this.#locale = deps.locale;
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
	 * The same result may be delivered again; each attempt of a run records its decision once, so a re-run's asks
	 * again.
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

	/**
	 * Takes a GitHub App event about one of the thread's issues that asks for a decision, and records it so that
	 * its card can be posted, as {@link ask} does for a result. The label that resumes the worker is the one
	 * remembered from the issue's issue-worker results, failing that the one worker mode label on the issue on
	 * GitHub (see {@link ask}).
	 *
	 * - `worker_no_change`: asks whether to close the issue (see `noChangeDecision`), on the issue.
	 * - `pull_request_stalled`: asks whether to run CI Gate's autofix again or take the PR over (see
	 *   `stuckPullRequestDecision`), on the PR. Nothing is asked while the PR already has an undecided
	 *   `stuck-pr` decision, since CI Gate writes the same comment again on every run until the PR is fixed.
	 *
	 * Each run's decision is recorded once, also when the event is delivered for several issues of the PR.
	 *
	 * @throws {GitHubError} If reading the issue's labels from GitHub fails; nothing is recorded.
	 */
	async askFromEvent(
		issue: IssueThreadLink,
		event: Extract<
			ThreadGitHubEvent,
			{ kind: "worker_no_change" | "pull_request_stalled" }
		>,
	): Promise<AskOutcome> {
		const request = this.#request(issue);
		if (request.kind === "ignored") {
			return request;
		}
		if (
			event.kind === "pull_request_stalled" &&
			this.#decisions
				.open()
				.some(
					(open) =>
						open.origin === "stuck-pr" &&
						open.repo.toLowerCase() === issue.repo.toLowerCase() &&
						open.prNumber === event.prNumber,
				)
		) {
			return {
				kind: "ignored",
				reason: `PR #${event.prNumber} already waits for a decision`,
			};
		}
		const label =
			this.#decisions.workerLabel(issue.repo, issue.issueNumber) ??
			(await this.#workerLabelOnIssue(issue));
		const words = this.#words();
		if (event.kind === "worker_no_change") {
			if (label === null) {
				return {
					kind: "rejected",
					reason: [
						words.noChangeWithoutLabel(
							issue.issueNumber,
							`https://github.com/${issue.repo}/issues/${issue.issueNumber}`,
						),
						...(event.message === "" ? [] : [words.workerNote(event.message)]),
					].join("\n"),
				};
			}
			return this.#record({
				issue,
				run: { id: event.runId, attempt: 1, kind: "worker", url: event.runUrl },
				requestId: request.id,
				prNumber: null,
				origin: "no-change",
				decision: noChangeDecision(
					{
						message: event.message,
						resumeLabel: label,
					},
					this.#locale(),
				),
			});
		}
		if (label === null) {
			return {
				kind: "rejected",
				reason: words.stalledWithoutLabel(
					event.prNumber,
					`https://github.com/${issue.repo}/pull/${event.prNumber}`,
				),
			};
		}
		return this.#record({
			issue,
			run: { id: event.runId, attempt: 1, kind: "CI Gate", url: event.runUrl },
			requestId: request.id,
			prNumber: event.prNumber,
			origin: "stuck-pr",
			decision: stuckPullRequestDecision(
				{
					stall: event.stall,
					resumeLabel: label,
				},
				this.#locale(),
			),
		});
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
			run: runOf(envelope),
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
				reason: this.#words().autofixGaveUpWithoutLabel(
					result.pr,
					`https://github.com/${issue.repo}/pull/${result.pr}`,
				),
			};
		}
		return this.#record({
			issue,
			run: runOf(envelope),
			requestId: request.id,
			prNumber: result.pr,
			origin: "ci-gate",
			decision: ciGateDecision(label, this.#locale()),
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
		run: AskingRun;
		requestId: number;
		prNumber: number | null;
		origin: DecisionOrigin;
		decision: NeedsDecision;
	}): AskOutcome {
		const { issue, run } = input;
		let recorded: DecisionRecord;
		try {
			recorded = this.#decisions.record({
				requestId: input.requestId,
				repo: issue.repo,
				issueNumber: issue.issueNumber,
				prNumber: input.prNumber,
				runId: run.id,
				runAttempt: run.attempt,
				origin: input.origin,
				decision: input.decision,
			});
		} catch (error) {
			if (error instanceof DecisionError) {
				return {
					kind: "rejected",
					reason: this.#words().askNotAccepted({
						issue: issue.issueNumber,
						run: run.kind,
						error: error.message,
						url: run.url,
					}),
				};
			}
			throw error;
		}
		return {
			kind: recorded.cardMessageId === null ? "asked" : "duplicate",
			decision: recorded,
		};
	}

	/**
	 * Remembers `messageId` as the card of decision `decisionId`, so that an answer in words can redraw it.
	 *
	 * The decision's first card records a `decision_asked` event with the decision's issue, PR and origin as
	 * `detail`. A card posted again for a result delivered before the first was remembered is not counted.
	 */
	async rememberCard(decisionId: number, messageId: string): Promise<void> {
		const decision = this.#decisions.find(decisionId);
		this.#decisions.rememberCard(decisionId, messageId);
		if (decision === null || decision.cardMessageId !== null) {
			return;
		}
		const request = this.#requests.request(decision.requestId);
		await this.#events.record({
			threadId: this.#threadId,
			repo: request?.repo ?? decision.repo,
			issueNumber: request?.issueNumber ?? null,
			kind: "decision_asked",
			detail: {
				issue: decision.issueNumber,
				pr: decision.prNumber,
				origin: decision.origin,
			},
		});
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
				reason: this.#words().decisionNotInThread,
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
	 * Writes a decision to GitHub and resumes the worker again after {@link answer} returned `resume_failed`, or
	 * after it was cut off (the Durable Object evicted) and left the decision `resuming` for `STALE_RESUMING_MS`.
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
			return {
				kind: "rejected",
				reason: this.#words().decisionNotInThread,
			};
		}
		// Looked up before the claim: a throw after it would leave the decision `resuming`, closed to retries until stale.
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
	// still on the issue. The comment goes first because the worker, or CI Gate's autofix, reads it once it
	// resumes. Taking a PR over by hand leaves the label off, or a later relabel by anyone would set the worker on
	// the PR being edited.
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
			await this.#handBack(decision);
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

	#words() {
		return decisionWords(this.#locale());
	}

	async #handBack(decision: DecisionRecord): Promise<void> {
		const { repo, issueNumber: issue, resumeLabel: label } = decision;
		const action = resumeAction(decision);
		switch (action) {
			case "relabel":
			case "unlabel":
				await this.#github.removeLabel({ repo, issue, label });
				if (action === "relabel") {
					await this.#github.addLabels({ repo, issue, labels: [label] });
				}
				return;
			case "close":
				await this.#github.closeIssue({ repo, issue, reason: "completed" });
				return;
			case "refix":
				if (decision.prNumber === null) {
					throw new Error(
						`decision ${decision.id} runs the autofix again without a PR`,
					);
				}
				await this.#github.requestFix({
					repo,
					pull: decision.prNumber,
					request: refixRequest(decision.answer?.text ?? null),
				});
				return;
		}
	}
}

/**
 * The run that asked a decision: its ID and attempt, which the decision is recorded once for, what to call it in a
 * rejection, and its page. GitHub events that ask carry no attempt, so theirs is 1.
 */
interface AskingRun {
	id: string;
	attempt: number;
	kind: string;
	url: string;
}

function runOf(envelope: WorkflowResultEnvelope): AskingRun {
	return {
		id: envelope.run_id,
		attempt: envelope.run_attempt ?? 1,
		kind: envelope.kind,
		url: envelope.run_url,
	};
}

function withoutResult(envelope: WorkflowResultEnvelope): AskOutcome {
	return {
		kind: "ignored",
		reason: `the ${envelope.kind} run ended (${envelope.job_result}) without a result`,
	};
}
