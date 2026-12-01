import type { SqlRun } from "../agents/thread-schema";
import { mention } from "../questions/card";
import type { ThreadStore } from "../questions/store";
import type {
	DecisionLog,
	DecisionRecord,
	JsonValue,
	ReminderPause,
	RequestEventLog,
	RequestRecord,
} from "../types";
import { messageLink } from "./link";
import { MAX_REMINDERS, reminderTimes } from "./schedule";

/**
 * A card a reminder is about.
 *
 * - `questions`: the question card `cardMessageId` of request `requestId`. A re-plan posts a new card with
 *   reminders of its own, so the old card's reminders are dropped once it is no longer the request's card.
 * - `decision`: the card of the `needs_decision` with ID `decisionId`.
 *
 * `dueAt` is when the reminder was scheduled for (Unix epoch milliseconds), which decides whether it falls in a
 * pause of the request's reminders. Reminders scheduled before it was recorded lack it; the time they wake up
 * is taken instead.
 */
export type ReminderCard =
	| {
			kind: "questions";
			requestId: number;
			cardMessageId: string;
			dueAt?: number;
	  }
	| { kind: "decision"; decisionId: number; dueAt?: number };

/**
 * What a scheduled reminder is about, as plain data so that it can be the payload of the thread Agent's
 * `this.schedule(Date, …)`: a {@link ReminderCard}, or `postponed`, the one reminder sent when the pause of
 * request `requestId` that ends at `until` ends (see {@link postponedReminder}). It covers every card of the
 * request still waiting for an answer.
 */
export type ReminderTarget =
	| ReminderCard
	| { kind: "postponed"; requestId: number; until: number };

/**
 * Why no reminder is due.
 *
 * - `answered`: nothing on the card is waiting for an answer any more (or the request no longer takes one).
 * - `exhausted`: {@link MAX_REMINDERS} were already sent.
 * - `paused`: the request's reminders are paused at the reminder's time.
 * - `stale`: the card was replaced by a newer one, or its request or decision is gone; for `postponed`, the pause
 *   it was scheduled for was lifted or replaced.
 * - `unlinkable`: the thread ID or card message is not known, so there is nothing to link to.
 */
export type ReminderSkip =
	| "answered"
	| "exhausted"
	| "paused"
	| "stale"
	| "unlinkable";

/** What {@link Reminders.remind} did. */
export type ReminderOutcome =
	| { kind: "sent"; markdown: string }
	| { kind: "skipped"; reason: ReminderSkip };

/** The part of the thread's {@link DecisionLog} that {@link Reminders} uses. */
export type ReminderDecisions = Pick<
	DecisionLog,
	"find" | "open" | "noteReminder"
>;

interface DueCard {
	card: ReminderCard;
	/** The request the card belongs to, whose `reminder_sent` is recorded. */
	request: RequestRecord;
	/** The `detail` of the `reminder_sent` event. */
	detail: { readonly [key: string]: JsonValue };
	markdown: string;
}

type Due<T> = T | { skipped: ReminderSkip };

/**
 * Plans {@link MAX_REMINDERS} reminders for a card just posted.
 *
 * The thread Agent calls `this.schedule(at, <callback>, target)` for each, and the callback hands `target` to
 * {@link Reminders.remind}.
 *
 * @param postedAt When the card was posted, in Unix epoch milliseconds.
 * @returns The send times (see `reminderTimes`) with the target to remind about, carrying its `dueAt`, in order.
 */
export function planReminders(
	card: ReminderCard,
	postedAt: number,
): { at: Date; target: ReminderTarget }[] {
	return reminderTimes(postedAt).map((at) => ({
		at,
		target: { ...card, dueAt: at.getTime() },
	}));
}

/**
 * Plans the one reminder of a postponement: at the end of the pause, for every card of the request still
 * waiting. Schedule it like {@link planReminders}' when the request's reminders are paused until `until`.
 *
 * @param until The end of the pause as stored (see `ReminderPause.until`), already in business hours.
 */
export function postponedReminder(
	requestId: number,
	until: number,
): { at: Date; target: ReminderTarget } {
	return {
		at: new Date(until),
		target: { kind: "postponed", requestId, until },
	};
}

/**
 * Decides, when a scheduled reminder wakes up, whether to send it, and counts the ones sent.
 *
 * A reminder is sent only while its card still waits for an answer, fewer than {@link MAX_REMINDERS} were
 * sent for it and the request's reminders are not paused at its time; it mentions the requester of the card's
 * request as stored then (so a request handed over reminds its new requester), says how many answers are
 * missing and links the card. For a question card the count is kept per question (`questions.reminders_sent`),
 * so a question added by a re-plan is reminded about even if the questions kept from the previous card already
 * were.
 *
 * A postponement's reminder sends one message covering every card of the request that is due, counts one
 * reminder for each, and lifts the pause.
 *
 * Built by the thread session over the thread's SQLite; `threadId` is the Agent's name.
 */
export class Reminders {
	readonly #run: SqlRun;
	readonly #store: ThreadStore;
	readonly #decisions: ReminderDecisions;
	readonly #threadId: string;
	readonly #events: RequestEventLog;
	readonly #now: () => number;

	/**
	 * @param deps `run` is the thread's SQLite (already migrated), `store` the requests over it, `decisions`
	 *   the `needs_decision` asks over it, `threadId` the Chat SDK thread ID the cards are posted in, `events`
	 *   where each reminder sent is recorded (`reminder_sent`), and `now` Unix epoch milliseconds (defaults to
	 *   `Date.now`).
	 */
	constructor(deps: {
		run: SqlRun;
		store: ThreadStore;
		decisions: ReminderDecisions;
		threadId: string;
		events: RequestEventLog;
		now?: () => number;
	}) {
		this.#run = deps.run;
		this.#store = deps.store;
		this.#decisions = deps.decisions;
		this.#threadId = deps.threadId;
		this.#events = deps.events;
		this.#now = deps.now ?? Date.now;
	}

	/**
	 * Sends the reminder for `target` if one is due, counts it once `post` has succeeded, and records a
	 * `reminder_sent` event for its request with the card in `detail`.
	 *
	 * @param post Posts Markdown to the thread.
	 * @throws What `post` throws; the reminder is then not counted (and a postponement's pause is kept), so the
	 *   schedule's retry still sends it.
	 */
	async remind(
		target: ReminderTarget,
		post: (markdown: string) => Promise<unknown>,
	): Promise<ReminderOutcome> {
		if (target.kind === "postponed") {
			return this.#remindPostponed(target, post);
		}
		const due = this.#due(target, true);
		if ("skipped" in due) {
			return { kind: "skipped", reason: due.skipped };
		}
		await post(due.markdown);
		this.#noteSent(target);
		await this.#recordSent(due.request, due.detail);
		return { kind: "sent", markdown: due.markdown };
	}

	async #remindPostponed(
		target: Extract<ReminderTarget, { kind: "postponed" }>,
		post: (markdown: string) => Promise<unknown>,
	): Promise<ReminderOutcome> {
		if (this.#store.reminderPause(target.requestId)?.until !== target.until) {
			return { kind: "skipped", reason: "stale" };
		}
		const request = this.#store.request(target.requestId);
		const cards: ReminderCard[] = [];
		const cardMessageId = this.#store.cardMessageId(target.requestId);
		if (request?.status === "waiting" && cardMessageId !== null) {
			cards.push({
				kind: "questions",
				requestId: target.requestId,
				cardMessageId,
			});
		}
		for (const decision of this.#decisions.open()) {
			if (decision.requestId === target.requestId) {
				cards.push({ kind: "decision", decisionId: decision.id });
			}
		}
		const due: DueCard[] = [];
		let skipped: ReminderSkip = "answered";
		for (const card of cards) {
			const one = this.#due(card, false);
			if ("skipped" in one) {
				skipped = one.skipped;
			} else {
				due.push(one);
			}
		}
		if (due.length === 0) {
			this.#store.liftReminderPause(target.requestId, target.until);
			return { kind: "skipped", reason: skipped };
		}
		const markdown = due.map((one) => one.markdown).join("\n");
		await post(markdown);
		for (const one of due) {
			this.#noteSent(one.card);
		}
		this.#store.liftReminderPause(target.requestId, target.until);
		const [first] = due;
		if (first !== undefined) {
			await this.#recordSent(first.request, {
				card: "postponed",
				cards: due.map((one) => one.detail),
			});
		}
		return { kind: "sent", markdown };
	}

	/** One message is one reminder to the requester, however many cards it covers. */
	#recordSent(
		request: RequestRecord,
		detail: { readonly [key: string]: JsonValue },
	): Promise<void> {
		return this.#events.record({
			threadId: this.#threadId,
			repo: request.repo,
			issueNumber: request.issueNumber,
			kind: "reminder_sent",
			detail,
		});
	}

	/**
	 * Returns the reminder to send for `card` now, or why none is due.
	 *
	 * @param heedPause Whether a pause of the request holds it back; not for a postponement's own reminder.
	 */
	#due(card: ReminderCard, heedPause: boolean): Due<DueCard> {
		const pausedAt = heedPause ? (card.dueAt ?? this.#now()) : null;
		return card.kind === "questions"
			? this.#dueQuestions(card, pausedAt)
			: this.#dueDecision(card, pausedAt);
	}

	#noteSent(card: ReminderCard): void {
		if (card.kind === "questions") {
			this.#run(
				"UPDATE questions SET reminders_sent = reminders_sent + 1 WHERE request_id = ? AND answered_at IS NULL AND reminders_sent < ?",
				card.requestId,
				MAX_REMINDERS,
			);
		} else {
			this.#decisions.noteReminder(card.decisionId);
		}
	}

	/**
	 * Whether the request's reminders are paused at `at`. A postponement holds back reminders up to its end
	 * included, since its own reminder is sent then.
	 */
	#paused(requestId: number, at: number | null): boolean {
		if (at === null) {
			return false;
		}
		const pause: ReminderPause | null = this.#store.reminderPause(requestId);
		return pause !== null && (pause.until === null || at <= pause.until);
	}

	#dueQuestions(
		card: Extract<ReminderCard, { kind: "questions" }>,
		pausedAt: number | null,
	): Due<DueCard> {
		const request = this.#store.request(card.requestId);
		if (
			request === null ||
			this.#store.cardMessageId(request.id) !== card.cardMessageId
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
		if (this.#paused(request.id, pausedAt)) {
			return { skipped: "paused" };
		}
		if (counts.every((sent) => sent >= MAX_REMINDERS)) {
			return { skipped: "exhausted" };
		}
		const link = messageLink(this.#threadId, card.cardMessageId);
		if (link === null) {
			return { skipped: "unlinkable" };
		}
		return {
			card,
			request,
			detail: { card: "questions", questions: counts.length },
			markdown: `${mention(request.requestedBy)} 未回答の質問が ${counts.length} 件あります。[質問カード](${link})のボタンか、このスレッドへの返信で答えてください`,
		};
	}

	#dueDecision(
		card: Extract<ReminderCard, { kind: "decision" }>,
		pausedAt: number | null,
	): Due<DueCard> {
		const decision = this.#decisions.find(card.decisionId);
		if (decision === null) {
			return { skipped: "stale" };
		}
		if (decision.answer !== null) {
			return { skipped: "answered" };
		}
		const request = this.#store.request(decision.requestId);
		if (request === null) {
			return { skipped: "stale" };
		}
		if (this.#paused(request.id, pausedAt)) {
			return { skipped: "paused" };
		}
		if (decision.remindersSent >= MAX_REMINDERS) {
			return { skipped: "exhausted" };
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
			card,
			request,
			detail: {
				card: "decision",
				issue: decision.issueNumber,
				pr: decision.prNumber,
			},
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
