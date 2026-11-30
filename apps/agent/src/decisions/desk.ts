import { GitHubError } from "../github/errors";
import type { AgentNotify } from "../notify/types";
import type { ThreadStore } from "../questions/store";
import type {
	ChatUser,
	DecisionAnswer,
	DecisionLog,
	DecisionRecord,
	GitHubOperations,
	IssueThreadLink,
	UserRegistry,
} from "../types";
import type { DecisionActionPayload } from "./card";
import { decisionComment } from "./comment";
import { DecisionError } from "./errors";

/**
 * What came of a `needs_decision` notification.
 *
 * - `asked`: the ask is recorded and has no card yet; post `decisionCard(decision)` and remember its message
 *   with {@link DecisionDesk.rememberCard}.
 * - `duplicate`: the run's ask was delivered before and its card is already posted; post nothing.
 * - `rejected`: the ask is malformed and was not recorded; `reason` can be posted to the thread.
 * - `ignored`: the notification carries no ask, or no request of the thread has its issue; `reason` is for
 *   the log.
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
 * - `resumed`: the answer was commented on the PR (or issue) and the resume label was put on again.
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
 * Takes a thread's `needs_decision` asks from issue-worker and CI Gate, records the answers given on the card
 * or in words, and resumes the worker with them.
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
	 * Records the `needs_decision` of a notification about one of the thread's issues, so that its card can be
	 * posted. The ask belongs to the request whose parent issue is `issue.parentIssueNumber`.
	 *
	 * @param issue The notification's issue, as found in `IssueThreadLookup`.
	 */
	ask(issue: IssueThreadLink, notification: AgentNotify): AskOutcome {
		const decision = notification.needs_decision;
		if (decision === undefined) {
			return {
				kind: "ignored",
				reason: "the notification has no needs_decision",
			};
		}
		const request = this.#requests.requestForIssue(
			issue.repo,
			issue.parentIssueNumber,
		);
		if (request === null) {
			return {
				kind: "ignored",
				reason: `no request of this thread has ${issue.repo}#${issue.parentIssueNumber}`,
			};
		}
		let recorded: DecisionRecord;
		try {
			recorded = this.#decisions.record({
				requestId: request.id,
				repo: issue.repo,
				issueNumber: notification.issue,
				prNumber: notification.pr ?? null,
				runId: notification.run_id,
				decision,
			});
		} catch (error) {
			if (error instanceof DecisionError) {
				return {
					kind: "rejected",
					reason: `#${notification.issue} の worker が求めた判断を受け取れませんでした: ${error.message}。run を確かめてください: ${notification.run_url}`,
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
	// still on the issue. The comment goes first because the worker reads it once it resumes.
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
			await this.#github.addLabels({
				repo: decision.repo,
				issue: decision.issueNumber,
				labels: [decision.resumeLabel],
			});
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
