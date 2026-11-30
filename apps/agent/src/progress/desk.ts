import { GitHubError } from "../github/errors";
import type { AgentNotify } from "../notify/types";
import type {
	ChatUser,
	GitHubOperations,
	HandoverRecord,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
	UserRegistry,
} from "../types";
import type { HandoverActionPayload } from "./card";
import { progressMessage } from "./messages";
import type { HandoverStore } from "./store";

/**
 * Something to post to the thread for a notification, as plain data so that it can cross the sub-agent RPC
 * boundary.
 *
 * - `markdown`: a message in Markdown.
 * - `handover`: the handover's card (build it with `handoverCard(handover)`); remember the posted message with
 *   {@link ProgressDesk.rememberCard}.
 */
export type ProgressPost =
	| { kind: "markdown"; text: string }
	| { kind: "handover"; handover: HandoverRecord };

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
 * Decides what a thread posts for the notifications about its issues, and hands a request's completion to the
 * user once its children are closed.
 *
 * Completion is handed over once per parent issue: the handover is recorded in the thread's SQLite after GitHub
 * confirmed the other children closed and before anything is posted, so a notification delivered twice, or two
 * children merged together, post one card.
 */
export class ProgressDesk {
	readonly #store: HandoverStore;
	readonly #links: IssueThreadLookup;
	readonly #users: UserRegistry;
	readonly #github: GitHubOperations;

	constructor(deps: {
		store: HandoverStore;
		links: IssueThreadLookup;
		users: UserRegistry;
		github: GitHubOperations;
	}) {
		this.#store = deps.store;
		this.#links = deps.links;
		this.#users = deps.users;
		this.#github = deps.github;
	}

	/**
	 * Takes a notification about `issue` (one of the thread's issues) and returns what to post, in order: the
	 * message from `progressMessage`, then, when the notification is a merge that closed the last open child,
	 * the handover card (see {@link issueClosed}).
	 *
	 * @throws If the thread's SQLite or the issue lookup fails, or GitHub fails in an unexpected way.
	 */
	async receive(
		issue: IssueThreadLink,
		notification: AgentNotify,
	): Promise<ProgressPost[]> {
		const posts: ProgressPost[] = [];
		const text = progressMessage(notification);
		if (text !== null) {
			posts.push({ kind: "markdown", text });
		}
		if (
			notification.event === "run_finished" &&
			notification.conclusion === "merged"
		) {
			posts.push(...(await this.issueClosed(issue)));
		}
		return posts;
	}

	/**
	 * Hands the request's completion over if `issue`, now closed, was the last one to wait for.
	 *
	 * - a child: GitHub is asked whether every other child but the manual one is closed (`issue` itself is taken
	 *   as closed, since GitHub may close it a moment after the merge is notified). If so, the handover card
	 *   with the manual issue's link and 「完了にする」.
	 * - a parent issue without children: the request is done; a completed card with no button.
	 * - a manual issue, or a parent issue with children: nothing (they close through the handover).
	 *
	 * Nothing is posted for a parent issue already handed over.
	 *
	 * @returns The posts: none, the handover card, or a message that the children's states could not be read.
	 * @throws If the thread's SQLite or the issue lookup fails, or GitHub fails in an unexpected way.
	 */
	async issueClosed(issue: IssueThreadLink): Promise<ProgressPost[]> {
		if (issue.kind === "manual") {
			return [];
		}
		const { repo, parentIssueNumber } = issue;
		if (this.#store.forParent(repo, parentIssueNumber) !== null) {
			return [];
		}
		const linked = await this.#links.children({ repo, parentIssueNumber });
		if (issue.kind === "parent") {
			return linked.length > 0
				? []
				: this.#offer({
						repo,
						parentIssueNumber,
						manualIssueNumber: null,
						completed: true,
					});
		}
		const manuals = linked.filter((child) => child.kind === "manual");
		if (manuals.length > 1) {
			console.warn(
				`${repo}#${parentIssueNumber} has ${manuals.length} manual issues; handing over the first`,
			);
		}
		const others = linked.filter(
			(child) =>
				child.kind === "child" && child.issueNumber !== issue.issueNumber,
		);
		let states: ("open" | "closed")[];
		try {
			states = await Promise.all(
				others.map(
					async (child) =>
						(
							await this.#github.getIssue({
								repo,
								issue: child.issueNumber,
							})
						).state,
				),
			);
		} catch (error) {
			if (error instanceof GitHubError) {
				return [
					{
						kind: "markdown",
						text: `子 Issue がすべて閉じたかを確かめられませんでした: ${error.reason}`,
					},
				];
			}
			throw error;
		}
		if (states.some((state) => state === "open")) {
			return [];
		}
		return this.#offer({
			repo,
			parentIssueNumber,
			manualIssueNumber: manuals[0]?.issueNumber ?? null,
			completed: false,
		});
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
				reason: "この完了の受け渡しはこのスレッドにありません",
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
		return { kind: "completed", handover: completed };
	}

	/** Remembers `messageId` as the handover's card (see `HandoverStore.rememberCard`). */
	rememberCard(handoverId: number, messageId: string): void {
		this.#store.rememberCard(handoverId, messageId);
	}

	#offer(input: {
		repo: RepoName;
		parentIssueNumber: number;
		manualIssueNumber: number | null;
		completed: boolean;
	}): ProgressPost[] {
		const handover = this.#store.offer(input);
		return handover === null ? [] : [{ kind: "handover", handover }];
	}

	async #closeIfOpen(repo: RepoName, issue: number): Promise<void> {
		const state = await this.#github.getIssue({ repo, issue });
		if (state.state === "open") {
			await this.#github.closeIssue({ repo, issue, reason: "completed" });
		}
	}
}
