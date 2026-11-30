import type { SqlRun } from "../agents/thread-schema";
import { mention } from "../questions/card";
import type { ThreadStore } from "../questions/store";
import type { DecisionLog, DecisionRecord, RequestRecord } from "../types";
import { messageLink } from "./link";
import { MAX_REMINDERS, reminderTimes } from "./schedule";

/**
 * The card a reminder is about, as plain data so that it can be the payload of the thread Agent's
 * `this.schedule(Date, …)`.
 *
 * - `questions`: the question card `cardMessageId` of request `requestId`. A re-plan posts a new card with
 *   reminders of its own, so the old card's reminders are dropped once it is no longer the request's card.
 * - `decision`: the card of the `needs_decision` with ID `decisionId`.
 */
export type ReminderTarget =
	| { kind: "questions"; requestId: number; cardMessageId: string }
	| { kind: "decision"; decisionId: number };

/** A reminder due now: Markdown to post to the thread, mentioning the requester. */
export interface DueReminder {
	target: ReminderTarget;
	markdown: string;
}

/**
 * Why no reminder is due.
 *
 * - `answered`: nothing on the card is waiting for an answer any more (or the request no longer takes one).
 * - `exhausted`: {@link MAX_REMINDERS} were already sent.
 * - `stale`: the card was replaced by a newer one, or its request or decision is gone.
 * - `unlinkable`: the thread ID or card message is not known, so there is nothing to link to.
 */
export type ReminderSkip = "answered" | "exhausted" | "stale" | "unlinkable";

/** What {@link Reminders.remind} did. */
export type ReminderOutcome =
	| { kind: "sent"; markdown: string }
	| { kind: "skipped"; reason: ReminderSkip };

/** The part of the thread's {@link DecisionLog} that {@link Reminders} uses. */
export type ReminderDecisions = Pick<
	DecisionLog,
	"find" | "open" | "noteReminder"
>;

/**
 * Plans {@link MAX_REMINDERS} reminders for a card just posted.
 *
 * The thread Agent calls `this.schedule(at, <callback>, target)` for each, and the callback hands `target` to
 * {@link Reminders.remind}.
 *
 * @param postedAt When the card was posted, in Unix epoch milliseconds.
 * @returns The send times (see `reminderTimes`) with the target to remind about, in order.
 */
export function planReminders(
	target: ReminderTarget,
	postedAt: number,
): { at: Date; target: ReminderTarget }[] {
	return reminderTimes(postedAt).map((at) => ({ at, target }));
}

/**
 * Decides, when a scheduled reminder wakes up, whether to send it, and counts the ones sent.
 *
 * A reminder is sent only while its card still waits for an answer and fewer than {@link MAX_REMINDERS} were
 * sent for it; it mentions the requester of the card's request, says how many answers are missing and links
 * the card. For a question card the count is kept per question (`questions.reminders_sent`), so a question
 * added by a re-plan is reminded about even if the questions kept from the previous card already were.
 *
 * Built by the thread session over the thread's SQLite; `threadId` is the Agent's name.
 */
export class Reminders {
	readonly #run: SqlRun;
	readonly #store: ThreadStore;
	readonly #decisions: ReminderDecisions;
	readonly #threadId: string;

	/**
	 * @param deps `run` is the thread's SQLite (already migrated), `store` the requests over it, `decisions`
	 *   the `needs_decision` asks over it, and `threadId` the Chat SDK thread ID the cards are posted in.
	 */
	constructor(deps: {
		run: SqlRun;
		store: ThreadStore;
		decisions: ReminderDecisions;
		threadId: string;
	}) {
		this.#run = deps.run;
		this.#store = deps.store;
		this.#decisions = deps.decisions;
		this.#threadId = deps.threadId;
	}

	/**
	 * Sends the reminder for `target` if one is due, and counts it once `post` has succeeded.
	 *
	 * @param post Posts Markdown to the thread.
	 * @throws What `post` throws; the reminder is then not counted, so the next one is still sent.
	 */
	async remind(
		target: ReminderTarget,
		post: (markdown: string) => Promise<unknown>,
	): Promise<ReminderOutcome> {
		const due = this.due(target);
		if ("skipped" in due) {
			return { kind: "skipped", reason: due.skipped };
		}
		await post(due.markdown);
		this.noteSent(target);
		return { kind: "sent", markdown: due.markdown };
	}

	/**
	 * Returns the reminder to send for `target` now, or why none is due. Call {@link noteSent} after posting
	 * it; {@link remind} does both.
	 */
	due(target: ReminderTarget): DueReminder | { skipped: ReminderSkip } {
		return target.kind === "questions"
			? this.#dueQuestions(target)
			: this.#dueDecision(target);
	}

	/** Counts one reminder sent for `target`. */
	noteSent(target: ReminderTarget): void {
		if (target.kind === "questions") {
			this.#run(
				"UPDATE questions SET reminders_sent = reminders_sent + 1 WHERE request_id = ? AND answered_at IS NULL AND reminders_sent < ?",
				target.requestId,
				MAX_REMINDERS,
			);
		} else {
			this.#decisions.noteReminder(target.decisionId);
		}
	}

	#dueQuestions(
		target: Extract<ReminderTarget, { kind: "questions" }>,
	): DueReminder | { skipped: ReminderSkip } {
		const request = this.#store.request(target.requestId);
		if (
			request === null ||
			this.#store.cardMessageId(request.id) !== target.cardMessageId
		) {
			return { skipped: "stale" };
		}
		if (request.status !== "waiting") {
			return { skipped: "answered" };
		}
		const counts = this.#run(
			"SELECT reminders_sent FROM questions WHERE request_id = ? AND answered_at IS NULL",
			request.id,
		).map((row) => Number(row.reminders_sent));
		if (counts.length === 0) {
			return { skipped: "answered" };
		}
		if (counts.every((sent) => sent >= MAX_REMINDERS)) {
			return { skipped: "exhausted" };
		}
		const link = messageLink(this.#threadId, target.cardMessageId);
		if (link === null) {
			return { skipped: "unlinkable" };
		}
		return {
			target,
			markdown: `${mention(request.requestedBy)} 未回答の質問が ${counts.length} 件あります。[質問カード](${link})のボタンか、このスレッドへの返信で答えてください`,
		};
	}

	#dueDecision(
		target: Extract<ReminderTarget, { kind: "decision" }>,
	): DueReminder | { skipped: ReminderSkip } {
		const decision = this.#decisions.find(target.decisionId);
		if (decision === null) {
			return { skipped: "stale" };
		}
		if (decision.answer !== null) {
			return { skipped: "answered" };
		}
		if (decision.remindersSent >= MAX_REMINDERS) {
			return { skipped: "exhausted" };
		}
		const request = this.#store.request(decision.requestId);
		if (request === null) {
			return { skipped: "stale" };
		}
		const link =
			decision.cardMessageId === null
				? null
				: messageLink(this.#threadId, decision.cardMessageId);
		if (link === null) {
			return { skipped: "unlinkable" };
		}
		const waiting = this.#decisions.open().length;
		return {
			target,
			markdown: decisionText(request, decision, waiting, link),
		};
	}
}

function decisionText(
	request: RequestRecord,
	decision: DecisionRecord,
	waiting: number,
	link: string,
): string {
	const where =
		decision.prNumber === null
			? `${decision.repo}#${decision.issueNumber}`
			: `${decision.repo}#${decision.prNumber}`;
	return `${mention(request.requestedBy)} ${where} の作業が判断を待って止まっています（未回答の判断 ${waiting} 件）。[判断のカード](${link})で選んでください`;
}
