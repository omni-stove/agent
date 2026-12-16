import { GitHubError } from "../github/errors";
import type { Locale, LocaleSource } from "../i18n/locale";
import type { PreviewStore, PreviewTarget } from "../preview/store";
import { mention } from "../questions/card";
import type { PostJsonEnvelope } from "../results/types";
import type {
	ChatUser,
	GitHubOperations,
	HandoverRecord,
	IssueCloseReason,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
	RequestEvent,
	RequestEventKind,
	RequestEventLog,
	ScreenshotsPost,
	SentryProject,
	ThreadGitHubEvent,
	UserRegistry,
	WorkflowResultEnvelope,
} from "../types";
import type { HandoverActionPayload } from "./card";
import {
	failedMessage,
	failureOf,
	mergedMessage,
	progressWords,
	pullRequestMessage,
	pullUrl,
	type RunFailure,
} from "./messages";
import type { ProgressReports } from "./reports";
import type { HandoverStore } from "./store";

/**
 * Something to post to the thread for a notification, as plain data so that it can cross the sub-agent RPC
 * boundary.
 *
 * - `markdown`: a message in Markdown.
 * - `handover`: the handover's card (build it with `handoverCard(handover, threadId, locale)`). A handover whose
 *   card is already in the thread (`cardMessageId`) has that card redrawn; otherwise remember the posted message
 *   with {@link ProgressDesk.rememberCard}.
 * - `screenshots`: a message in Markdown with images attached (see {@link ScreenshotsPost}).
 */
export type ProgressPost =
	| { kind: "markdown"; text: string }
	| { kind: "handover"; handover: HandoverRecord }
	| ScreenshotsPost;

/** The GitHub App events that tell progress; the others ask for a decision (see `DecisionDesk.askFromEvent`). */
export type ProgressGitHubEvent = Exclude<
	ThreadGitHubEvent,
	{ kind: "worker_no_change" | "pull_request_stalled" }
>;

/**
 * How a thread shows a pull request's preview deployment: the issue-worker result names the pages to shoot
 * (`preview_paths`) and GitHub's `deployment_status` tells where the preview is, in either order.
 */
export interface ProgressPreviews {
	/** Remembers both halves and hands out each commit's preview once. */
	store: PreviewStore;
	/**
	 * Shoots `target`'s pages and builds the post for it (see `capturePreview`); never throws.
	 *
	 * @param prUrl The pull request's page, linked from the post.
	 * @param locale The thread's language, which the post is written in.
	 */
	capture(
		target: PreviewTarget,
		prUrl: string,
		locale: Locale,
	): Promise<ProgressPost>;
}

/** How a thread compares a repo's Sentry errors before and after a finished request's first merge. */
export interface ProgressSentry {
	/**
	 * The Sentry project of `repo` from the channel bindings (see `sentryProjectFor`), or `null` for none or when
	 * the bindings cannot be read; never throws.
	 */
	projectFor(repo: RepoName): Promise<SentryProject | null>;
	/** The comparison's Markdown in the thread's `locale` (see `compareErrorsSinceMerge`); never throws. */
	compare(
		input: {
			project: SentryProject;
			mergedAt: Date;
			now: Date;
		},
		locale: Locale,
	): Promise<string>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * What came of pressing 「完了にする」.
 *
 * - `unregistered`: the presser is not registered; nothing was closed.
 * - `rejected`: the thread has no such handover (a stale or forged card); `reason` can be shown to the presser.
 * - `closed`: the handover is already being completed or is completed; nothing was closed.
 * - `completed`: the manual issue and then the parent issue were closed.
 * - `failed`: closing an issue failed; `reason` can be posted to the thread. The handover is `offered` again, so
 *   pressing again retries; an issue already closed is skipped then.
 *
 * Returned rather than thrown because the outcome crosses the sub-agent RPC boundary, where error classes are
 * lost.
 */
export type HandoverOutcome =
	| { kind: "unregistered" }
	| { kind: "rejected"; reason: string }
	| { kind: "closed" | "completed"; handover: HandoverRecord }
	| { kind: "failed"; handover: HandoverRecord; reason: string };

/**
 * Decides what a thread posts for the workflows' results (`POST /webhooks/results`) and the GitHub App's events
 * (`POST /webhooks/github`) about its issues, and hands a request's completion to the user once its children are
 * closed. The two sources arrive in either order and may be delivered again; each fact is posted once. A PR
 * opened or merged and a run stopped are told mentioning the requester, so that they hear of it without watching
 * the thread.
 *
 * Completion is handed over once per parent issue: the handover is recorded in the thread's SQLite after GitHub
 * confirmed the other children closed and before anything is posted, so an `issues.closed` delivered twice, or two
 * children closed together, post one card.
 *
 * @feature propose_plan
 */
export class ProgressDesk {
	readonly #store: HandoverStore;
	readonly #reports: ProgressReports;
	readonly #links: IssueThreadLookup;
	readonly #users: UserRegistry;
	readonly #github: GitHubOperations;
	readonly #events: RequestEventLog;
	readonly #threadId: string;
	readonly #previews: ProgressPreviews | null;
	readonly #sentry: ProgressSentry | null;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `events` records under `threadId` (the Chat SDK thread ID) each child's PR merged
	 *   (`implemented`) and each request handed over as done (`completed`). Without `previews`, no preview is
	 *   shot; without `sentry`, no completion is compared with Sentry. `locale` is the thread's language, which
	 *   what it posts and the reasons it returns are in.
	 */
	constructor(deps: {
		store: HandoverStore;
		reports: ProgressReports;
		links: IssueThreadLookup;
		users: UserRegistry;
		github: GitHubOperations;
		events: RequestEventLog;
		threadId: string;
		previews?: ProgressPreviews;
		sentry?: ProgressSentry;
		locale: LocaleSource;
	}) {
		this.#locale = deps.locale;
		this.#store = deps.store;
		this.#reports = deps.reports;
		this.#links = deps.links;
		this.#users = deps.users;
		this.#github = deps.github;
		this.#events = deps.events;
		this.#threadId = deps.threadId;
		this.#previews = deps.previews ?? null;
		this.#sentry = deps.sentry ?? null;
	}

	/**
	 * Remembers the pages an issue-worker result asked to shoot on its pull request's preview (`preview_paths`,
	 * none when it named none), and shoots them when the PR's preview deployment has already arrived. Call it
	 * with every result besides {@link receiveResult}; a result without a PR, from a failed job, or of CI Gate is
	 * ignored.
	 *
	 * @returns The preview's post when it was shot now; otherwise nothing.
	 * @throws If the thread's SQLite fails.
	 */
	async receivePreviewPaths(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<ProgressPost[]> {
		if (
			this.#previews === null ||
			envelope.kind !== "issue-worker" ||
			jobFailureOf(envelope.job_result) !== null ||
			envelope.result?.pr === undefined
		) {
			return [];
		}
		const pr = envelope.result.pr;
		const target = this.#previews.store.pathsArrived(
			issue.repo,
			pr,
			envelope.result.preview_paths ?? [],
		);
		return target === null
			? []
			: [
					await this.#previews.capture(
						target,
						pullUrl(target.repo, pr),
						this.#locale(),
					),
				];
	}

	/**
	 * Takes a workflow's result about `issue` (one of the thread's issues) and returns what to post.
	 *
	 * - issue-worker: the PR's link, or, when the job failed or was cancelled, the failure with the run's link.
	 *   Nothing for a `needs_decision` (its card is the decisions desk's) or a run that ended without a PR.
	 * - CI Gate: the failure when it returned `failed` or its job failed. Nothing for `merged` (told from
	 *   `pull_request.closed`) or `autofix_given_up` (a decision card).
	 *
	 * An issue-worker run is told once: nothing is posted for a result delivered again, or one whose
	 * `workflow_run.completed` already told the same run (see {@link ProgressReports}). A CI Gate failure is told
	 * for every result except the same run's result delivered for another issue of the PR, since its completion
	 * does not reach the thread to tell a re-run's attempt.
	 *
	 * @throws If the thread's SQLite fails.
	 */
	receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): ProgressPost[] {
		const repo = issue.repo;
		const runId = envelope.run_id;
		const jobFailure = jobFailureOf(envelope.job_result);
		if (envelope.kind === "issue-worker") {
			const result = envelope.result;
			if (result?.needs_decision !== undefined) {
				this.#reports.resultArrived(repo, runId, "decision");
				return [];
			}
			if (jobFailure !== null) {
				return this.#reports.resultArrived(repo, runId, "failed")
					? markdown(
							this.#addressed(
								issue,
								failedMessage(
									{
										repo,
										issue: issue.issueNumber,
										workflow: "issue-worker",
										failure: jobFailure,
										pr: result?.pr,
										runUrl: envelope.run_url,
									},
									this.#locale(),
								),
							),
						)
					: [];
			}
			if (result?.pr === undefined) {
				return [];
			}
			return this.#reports.resultArrived(repo, runId, "pull_request")
				? markdown(
						this.#addressed(
							issue,
							pullRequestMessage(
								repo,
								issue.issueNumber,
								result.pr,
								this.#locale(),
							),
						),
					)
				: [];
		}
		const result = envelope.result;
		const failure: RunFailure | null =
			result === null
				? jobFailure
				: result.outcome === "failed"
					? "ci_failed"
					: null;
		if (failure === null) {
			return [];
		}
		// Not recorded in run_reports: a CI Gate's completion never reaches the thread, so a re-run's failure could
		// not be told apart from the first attempt's and would be dropped. The result is delivered once per issue the
		// PR closes, so the run is remembered with the first issue it reached.
		if (!this.#reports.ciGateFailed(repo, runId, issue.issueNumber)) {
			return [];
		}
		return markdown(
			this.#addressed(
				issue,
				failedMessage(
					{
						repo,
						issue: issue.issueNumber,
						workflow: "ci-gate",
						failure,
						pr: result?.pr,
						runUrl: envelope.run_url,
					},
					this.#locale(),
				),
			),
		);
	}

	/**
	 * Takes a GitHub App event about `issue` (one of the thread's issues) and returns what to post.
	 *
	 * - `run_finished`: the failure with the run's link, when the run did not succeed and its result has not told
	 *   it already. A successful run tells nothing: its PR comes with the result.
	 * - `pull_request_merged`: that the PR was merged, once per PR.
	 * - `issue_closed`: the handover, or the request's completion, when it closed the last open child or the
	 *   manual issue (see {@link issueClosed}). A parent issue
	 *   closed as `not_planned` (a cancelled request) tells nothing.
	 * - `preview_ready`: the preview's URL and the screenshots of the pages the PR's issue-worker result named,
	 *   once per commit, when that result has arrived (otherwise when it arrives, see {@link receivePreviewPaths}).
	 *
	 * @throws If the thread's SQLite or the issue lookup fails, or GitHub fails in an unexpected way.
	 */
	async receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ProgressGitHubEvent,
	): Promise<ProgressPost[]> {
		const repo = issue.repo;
		switch (event.kind) {
			case "run_finished": {
				const failure = failureOf(event.conclusion);
				const tell = this.#reports.runCompleted(
					repo,
					event.runId,
					event.runAttempt,
					failure !== null,
				);
				if (!tell || failure === null) {
					return [];
				}
				return markdown(
					this.#addressed(
						issue,
						failedMessage(
							{
								repo,
								issue: issue.issueNumber,
								workflow: event.workflow,
								failure,
								runUrl: event.runUrl,
							},
							this.#locale(),
						),
					),
				);
			}
			case "pull_request_merged": {
				const pr = event.prNumber;
				if (!this.#reports.mergeArrived(repo, pr)) {
					return [];
				}
				await this.#record(repo, issue.parentIssueNumber, "implemented", {
					issue: issue.issueNumber,
					pr,
				});
				return markdown(
					this.#addressed(
						issue,
						mergedMessage(repo, issue.issueNumber, pr, this.#locale()),
					),
				);
			}
			case "issue_closed":
				// A childless parent would otherwise be reported as completed. One with children hands nothing
				// over when it closes anyway.
				if (issue.kind === "parent" && event.closeReason === "not_planned") {
					return [];
				}
				return this.issueClosed(issue, event.closeReason);
			case "preview_ready": {
				if (this.#previews === null) {
					return [];
				}
				const target = this.#previews.store.deploymentArrived(
					repo,
					event.prNumber,
					event.sha,
					event.environmentUrl,
				);
				return target === null
					? []
					: [await this.#previews.capture(target, event.prUrl, this.#locale())];
			}
		}
	}

	/**
	 * Hands the request's completion over, or completes it, if `issue`, now closed, was the last one to wait for.
	 *
	 * - a child or the manual issue: GitHub is asked whether every other child is closed (`issue` itself is taken
	 *   as closed, since its `issues.closed` is what told so). If not, nothing. If so:
	 *   - when the manual issue is closed too (`issue` itself, or read from GitHub), the parent issue is closed if
	 *     open (`not_planned` if the manual issue was closed so, else `completed`) and the request is completed
	 *     with no one as its completer: a new completed card, or, when the handover was already offered, its card
	 *     redrawn as completed without 「完了にする」.
	 *   - otherwise, the handover card with the manual issue's link (when there is one) and 「完了にする」.
	 * - a parent issue without children: the request is done; a completed card with no button.
	 * - a parent issue with children: nothing (it closes through the handover).
	 *
	 * Nothing is posted for a parent issue already handed over, except that the manual issue closing completes an
	 * `offered` handover. When the repo's binding names a Sentry project, a new card is led by how the project's
	 * errors changed since the request's first merge.
	 *
	 * @param closeReason How `issue` was closed, as its `issues.closed` told; `null` when unknown.
	 * @returns The posts: none, a handover card, or a message that the issues' states could not be read or the
	 *   parent issue could not be closed.
	 * @throws If the thread's SQLite or the issue lookup fails, or GitHub fails in an unexpected way.
	 */
	async issueClosed(
		issue: IssueThreadLink,
		closeReason: IssueCloseReason | null = null,
	): Promise<ProgressPost[]> {
		const { repo, parentIssueNumber } = issue;
		const existing = this.#store.forParent(repo, parentIssueNumber);
		if (
			existing !== null &&
			!(issue.kind === "manual" && existing.status === "offered")
		) {
			return [];
		}
		const linked = await this.#links.children({ repo, parentIssueNumber });
		if (issue.kind === "parent") {
			return linked.length > 0
				? []
				: this.#offer(
						{
							repo,
							parentIssueNumber,
							manualIssueNumber: null,
							completed: true,
						},
						[parentIssueNumber],
						"parent_closed",
					);
		}
		const manuals = linked.filter((child) => child.kind === "manual");
		if (manuals.length > 1) {
			console.warn(
				`${repo}#${parentIssueNumber} has ${manuals.length} manual issues; handing over the first`,
			);
		}
		const manualIssueNumber =
			issue.kind === "manual"
				? issue.issueNumber
				: (manuals[0]?.issueNumber ?? null);
		const children = linked
			.filter((child) => child.kind === "child")
			.map((child) => child.issueNumber);
		let manualClosed: { reason: IssueCloseReason | null } | null =
			issue.kind === "manual" ? { reason: closeReason } : null;
		try {
			const states = await Promise.all(
				children
					.filter((child) => child !== issue.issueNumber)
					.map(
						async (child) =>
							(await this.#github.getIssue({ repo, issue: child })).state,
					),
			);
			if (states.some((state) => state === "open")) {
				return [];
			}
			if (manualClosed === null && manualIssueNumber !== null) {
				const manual = await this.#github.getIssue({
					repo,
					issue: manualIssueNumber,
				});
				if (manual.state === "closed") {
					manualClosed = { reason: manual.closeReason };
				}
			}
		} catch (error) {
			if (error instanceof GitHubError) {
				return markdown(
					progressWords(this.#locale()).childrenUnreadable(error.reason),
				);
			}
			throw error;
		}
		if (manualClosed === null) {
			return this.#offer(
				{
					repo,
					parentIssueNumber,
					manualIssueNumber,
					completed: false,
				},
				children,
			);
		}
		try {
			await this.#closeIfOpen(
				repo,
				parentIssueNumber,
				manualClosed.reason === "not_planned" ? "not_planned" : "completed",
			);
		} catch (error) {
			if (error instanceof GitHubError) {
				return markdown(
					progressWords(this.#locale()).parentUnclosed(error.reason),
				);
			}
			throw error;
		}
		if (existing === null) {
			return this.#offer(
				{
					repo,
					parentIssueNumber,
					manualIssueNumber,
					completed: true,
				},
				children,
				"manual_closed",
			);
		}
		const completed = this.#store.completeOffered(existing.id);
		if (completed === null) {
			return [];
		}
		await this.#record(repo, parentIssueNumber, "completed", {
			via: "manual_closed",
			manualIssue: manualIssueNumber,
		});
		return [{ kind: "handover", handover: completed }];
	}

	/**
	 * Completes the handover when a registered user presses 「完了にする」: the manual issue is closed, then the
	 * parent issue. Each is read first and left alone if already closed, so that a retry after a failure, or an
	 * issue someone closed on GitHub, keeps its close reason.
	 */
	async press(
		payload: HandoverActionPayload,
		user: ChatUser,
	): Promise<HandoverOutcome> {
		if ((await this.#users.find(user)) === null) {
			return { kind: "unregistered" };
		}
		const found = this.#store.find(payload.handover);
		if (found === null) {
			return {
				kind: "rejected",
				reason: progressWords(this.#locale()).noSuchHandover,
			};
		}
		const handover = this.#store.claim(found.id, user);
		if (handover === null) {
			return { kind: "closed", handover: found };
		}
		try {
			if (handover.manualIssueNumber !== null) {
				await this.#closeIfOpen(handover.repo, handover.manualIssueNumber);
			}
			await this.#closeIfOpen(handover.repo, handover.parentIssueNumber);
		} catch (error) {
			const released = this.#store.release(handover.id) ?? handover;
			if (error instanceof GitHubError) {
				return { kind: "failed", handover: released, reason: error.reason };
			}
			throw error;
		}
		const completed = this.#store.complete(handover.id);
		if (completed === null) {
			throw new Error(
				`handover ${handover.id} left closing while its issues were being closed`,
			);
		}
		await this.#record(
			completed.repo,
			completed.parentIssueNumber,
			"completed",
			{ via: "handover", manualIssue: completed.manualIssueNumber },
		);
		return { kind: "completed", handover: completed };
	}

	/** Remembers `messageId` as the handover's card (see `HandoverStore.rememberCard`). */
	rememberCard(handoverId: number, messageId: string): void {
		this.#store.rememberCard(handoverId, messageId);
	}

	/** Returns `text` led by a mention of who made the request `issue` belongs to, or as is if none is known. */
	#addressed(issue: IssueThreadLink, text: string): string {
		const requester = this.#store.requesterOf(
			issue.repo,
			issue.parentIssueNumber,
		);
		return requester === null ? text : `${mention(requester)} ${text}`;
	}

	/**
	 * Offers the handover and returns its card, led by the Sentry comparison when there is one.
	 *
	 * @param worked The issues whose closing PRs carried the request's work: its children, or the parent issue
	 *   itself when it has none.
	 * @param via Which issue's closing completed a handover offered as `completed`, recorded with its
	 *   `completed` event.
	 */
	async #offer(
		input: {
			repo: RepoName;
			parentIssueNumber: number;
			manualIssueNumber: number | null;
			completed: boolean;
		},
		worked: readonly number[],
		via: "parent_closed" | "manual_closed" = "parent_closed",
	): Promise<ProgressPost[]> {
		const handover = this.#store.offer(input);
		if (handover === null) {
			return [];
		}
		if (input.completed) {
			await this.#record(input.repo, input.parentIssueNumber, "completed", {
				via,
				manualIssue: input.manualIssueNumber,
			});
		}
		const note = await this.#sentryNote(input.repo, worked);
		const card: ProgressPost = { kind: "handover", handover };
		return note === null ? [card] : [{ kind: "markdown", text: note }, card];
	}

	/**
	 * Compares the repo's Sentry errors since the earliest `merged_at` among the merged PRs that close `worked`
	 * with the same length of time before it.
	 *
	 * @returns The comparison, or `null` when the repo has no Sentry project or no merged PR closes `worked`.
	 *   Reading the PRs from GitHub is a courtesy to the card, so a failure is logged and gives `null` too.
	 */
	async #sentryNote(
		repo: RepoName,
		worked: readonly number[],
	): Promise<string | null> {
		const project = (await this.#sentry?.projectFor(repo)) ?? null;
		if (this.#sentry === null || project === null) {
			return null;
		}
		let merges: number[];
		try {
			const pulls = await Promise.all(
				worked.map((issue) =>
					this.#github.listMergedPullRequestsClosing({ repo, issue }),
				),
			);
			merges = pulls.flat().map((pull) => pull.mergedAt);
		} catch (error) {
			if (error instanceof GitHubError) {
				console.warn(
					`could not read the merged PRs of ${repo} ${worked.map((issue) => `#${issue}`).join(" ")}: ${error.reason}`,
				);
				return null;
			}
			throw error;
		}
		if (merges.length === 0) {
			return null;
		}
		return this.#sentry.compare(
			{
				project,
				mergedAt: new Date(Math.min(...merges)),
				now: new Date((this.#sentry.now ?? Date.now)()),
			},
			this.#locale(),
		);
	}

	#record(
		repo: RepoName,
		parentIssueNumber: number,
		kind: RequestEventKind,
		detail: RequestEvent["detail"],
	): Promise<void> {
		return this.#events.record({
			threadId: this.#threadId,
			repo,
			issueNumber: parentIssueNumber,
			kind,
			detail,
		});
	}

	async #closeIfOpen(
		repo: RepoName,
		issue: number,
		reason: IssueCloseReason = "completed",
	): Promise<void> {
		const state = await this.#github.getIssue({ repo, issue });
		if (state.state === "open") {
			await this.#github.closeIssue({ repo, issue, reason });
		}
	}
}

function markdown(text: string): ProgressPost[] {
	return [{ kind: "markdown", text }];
}

/** Reads a result job's `job_result` as a failure to tell; `null` when it succeeded or was skipped. */
function jobFailureOf(
	jobResult: PostJsonEnvelope["job_result"],
): RunFailure | null {
	switch (jobResult) {
		case "failure":
		case "cancelled":
			return jobResult;
		case "success":
		case "skipped":
			return null;
	}
}
