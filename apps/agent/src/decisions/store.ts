import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { LocaleSource } from "../i18n/locale";
import type {
	ChatUser,
	DecisionAnswer,
	DecisionLog,
	DecisionOption,
	DecisionOrigin,
	DecisionRecord,
	DecisionResume,
	NeedsDecision,
	Platform,
	RepoName,
} from "../types";
import { DecisionError } from "./errors";
import { decisionWords } from "./messages";

type Row = Record<string, SqlValue>;

/**
 * How long a decision may stay `resuming` before {@link DecisionStore.claimResume} takes it again. GitHub answers
 * long before this, so a decision still `resuming` by then was left by a Durable Object evicted mid-call (as on
 * every deploy), whose catch never ran.
 */
export const STALE_RESUMING_MS = 10 * 60 * 1000;

/**
 * The thread's `needs_decision` asks and their answers, over its SQLite (schema in src/agents/thread-schema.ts).
 *
 * Every method runs synchronously, so a caller that reads whether a decision is open and then writes sees no
 * other event of the thread in between. Build one over the thread Agent's storage; tests over node:sqlite.
 */
export class DecisionStore implements DecisionLog {
	readonly #run: SqlRun;
	readonly #now: () => number;
	readonly #locale: LocaleSource;

	/**
	 * @param run Executes one statement; see {@link SqlRun}. The schema must already be migrated.
	 * @param now Unix epoch milliseconds; `undefined` for `Date.now`.
	 * @param locale The thread's language, which the reasons of the errors it throws are in.
	 */
	constructor(
		run: SqlRun,
		now: (() => number) | undefined,
		locale: LocaleSource,
	) {
		this.#run = run;
		this.#now = now ?? Date.now;
		this.#locale = locale;
	}

	/**
	 * @throws {DecisionError} If the reason or the resume label is blank, there are no options, option IDs are
	 *   blank or repeat, or the recommendation is not one of the options.
	 */
	record(input: {
		requestId: number;
		repo: RepoName;
		issueNumber: number;
		prNumber: number | null;
		runId: string;
		runAttempt: number;
		origin: DecisionOrigin;
		decision: NeedsDecision;
	}): DecisionRecord {
		const { decision } = input;
		validateDecision(decision, this.#words());
		const [inserted] = this.#run(
			`INSERT INTO decisions (request_id, repo, issue_number, pr_number, run_id, run_attempt, origin, reason, options, recommended, resume_label, asked_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (run_id, run_attempt) DO NOTHING
			RETURNING *`,
			input.requestId,
			input.repo,
			input.issueNumber,
			input.prNumber,
			input.runId,
			input.runAttempt,
			input.origin,
			decision.reason.trim(),
			JSON.stringify(decision.options),
			decision.recommended ?? null,
			decision.resume_label.trim(),
			this.#now(),
		);
		if (inserted !== undefined) {
			return toDecision(inserted);
		}
		const [stored] = this.#run(
			"SELECT * FROM decisions WHERE run_id = ? AND run_attempt = ?",
			input.runId,
			input.runAttempt,
		);
		if (stored === undefined) {
			throw new Error(
				`decision of run ${input.runId} (attempt ${input.runAttempt}) vanished while recorded`,
			);
		}
		return toDecision(stored);
	}

	/** @throws {DecisionError} If the label is blank, or the run ID is not GitHub's numeric run ID. */
	noteWorkerLabel(input: {
		repo: RepoName;
		issueNumber: number;
		runId: string;
		label: string;
	}): void {
		const label = input.label.trim();
		if (label === "") {
			throw new DecisionError(this.#words().blankWorkerLabel);
		}
		if (!/^[0-9]+$/.test(input.runId)) {
			throw new DecisionError(this.#words().runIdNotNumeric(input.runId));
		}
		this.#run(
			`INSERT INTO worker_labels (repo, issue_number, label, run_id, noted_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (repo, issue_number) DO UPDATE SET
				label = excluded.label,
				run_id = excluded.run_id,
				noted_at = excluded.noted_at
			WHERE CAST(excluded.run_id AS INTEGER) >= CAST(worker_labels.run_id AS INTEGER)`,
			input.repo,
			input.issueNumber,
			label,
			input.runId,
			this.#now(),
		);
	}

	workerLabel(repo: RepoName, issueNumber: number): string | null {
		const [row] = this.#run(
			"SELECT label FROM worker_labels WHERE repo = ? AND issue_number = ?",
			repo,
			issueNumber,
		);
		return row === undefined ? null : String(row.label);
	}

	/**
	 * @throws {DecisionError} If the decision does not exist or is already decided, `optionId` is not one of
	 *   its options, the text is blank, or it is delegated without a recommendation.
	 */
	decide(input: {
		id: number;
		answer: DecisionAnswer;
		decidedBy: ChatUser;
	}): DecisionRecord {
		const words = this.#words();
		const decision = this.find(input.id);
		if (decision === null) {
			throw new DecisionError(words.decisionNotInThread);
		}
		if (decision.answer !== null) {
			throw new DecisionError(words.alreadyDecided);
		}
		let chosen: string | null = null;
		let text: string | null = null;
		const { answer } = input;
		if (answer.kind === "option") {
			if (!decision.options.some((option) => option.id === answer.optionId)) {
				const known = decision.options.map((option) => option.id).join(", ");
				throw new DecisionError(words.unknownOption(answer.optionId, known));
			}
			chosen = answer.optionId;
		} else if (answer.kind === "delegated") {
			if (decision.recommended === null) {
				throw new DecisionError(words.noRecommendation);
			}
			chosen = decision.recommended;
		} else {
			text = answer.text.trim();
			if (text === "") {
				throw new DecisionError(words.blankText);
			}
		}
		const now = this.#now();
		const [row] = this.#run(
			`UPDATE decisions SET
				chosen = ?,
				custom_text = ?,
				decided_by_platform = ?,
				decided_by_user_id = ?,
				delegated = ?,
				decided_at = ?,
				resume_state = 'resuming',
				resuming_since = ?
			WHERE id = ? AND decided_at IS NULL
			RETURNING *`,
			chosen,
			text,
			input.decidedBy.platform,
			input.decidedBy.userId,
			answer.kind === "delegated" ? 1 : 0,
			now,
			now,
			input.id,
		);
		if (row === undefined) {
			throw new Error(`decision ${input.id} changed while being decided`);
		}
		return toDecision(row);
	}

	claimResume(id: number): DecisionRecord | null {
		const now = this.#now();
		const [row] = this.#run(
			`UPDATE decisions SET resume_state = 'resuming', resuming_since = ?
			WHERE id = ? AND (
				resume_state = 'failed'
				OR (resume_state = 'resuming' AND (resuming_since IS NULL OR resuming_since <= ?))
			)
			RETURNING *`,
			now,
			id,
			now - STALE_RESUMING_MS,
		);
		return row === undefined ? null : toDecision(row);
	}

	noteComment(id: number, url: string): void {
		this.#run("UPDATE decisions SET comment_url = ? WHERE id = ?", url, id);
	}

	/** @throws If the decision is not `resuming`. */
	settleResume(id: number, ok: boolean): DecisionRecord {
		const [row] = this.#run(
			"UPDATE decisions SET resume_state = ? WHERE id = ? AND resume_state = 'resuming' RETURNING *",
			ok ? "resumed" : "failed",
			id,
		);
		if (row === undefined) {
			throw new Error(`decision ${id} is not resuming`);
		}
		return toDecision(row);
	}

	rememberCard(id: number, messageId: string): void {
		this.#run(
			"UPDATE decisions SET card_message_id = ? WHERE id = ?",
			messageId,
			id,
		);
	}

	/** @throws If the decision does not exist. */
	noteReminder(id: number): DecisionRecord {
		const [row] = this.#run(
			"UPDATE decisions SET reminders_sent = reminders_sent + 1 WHERE id = ? RETURNING *",
			id,
		);
		if (row === undefined) {
			throw new Error(`decision ${id} does not exist`);
		}
		return toDecision(row);
	}

	find(id: number): DecisionRecord | null {
		const [row] = this.#run("SELECT * FROM decisions WHERE id = ?", id);
		return row === undefined ? null : toDecision(row);
	}

	open(): DecisionRecord[] {
		return this.#run(
			"SELECT * FROM decisions WHERE decided_at IS NULL ORDER BY asked_at, id",
		).map(toDecision);
	}

	#words() {
		return decisionWords(this.#locale());
	}
}

function validateDecision(
	decision: NeedsDecision,
	words: ReturnType<typeof decisionWords>,
): void {
	if (decision.reason.trim() === "") {
		throw new DecisionError(words.blankReason);
	}
	if (decision.resume_label.trim() === "") {
		throw new DecisionError(words.blankResumeLabel);
	}
	if (decision.options.length === 0) {
		throw new DecisionError(words.noOptions);
	}
	const ids = new Set<string>();
	for (const option of decision.options) {
		if (option.id === "") {
			throw new DecisionError(words.optionWithoutId);
		}
		if (ids.has(option.id)) {
			throw new DecisionError(words.repeatedOptionId(option.id));
		}
		ids.add(option.id);
	}
	if (decision.recommended !== undefined && !ids.has(decision.recommended)) {
		throw new DecisionError(
			words.recommendationNotAnOption(decision.recommended),
		);
	}
}

function toDecision(row: Row): DecisionRecord {
	const decidedAt = row.decided_at;
	return {
		id: Number(row.id),
		requestId: Number(row.request_id),
		repo: String(row.repo) as RepoName,
		issueNumber: Number(row.issue_number),
		prNumber: row.pr_number === null ? null : Number(row.pr_number),
		runId: String(row.run_id),
		origin: String(row.origin) as DecisionOrigin,
		reason: String(row.reason),
		options: JSON.parse(String(row.options)) as DecisionOption[],
		recommended: row.recommended === null ? null : String(row.recommended),
		resumeLabel: String(row.resume_label),
		askedAt: Number(row.asked_at),
		cardMessageId:
			row.card_message_id === null ? null : String(row.card_message_id),
		remindersSent: Number(row.reminders_sent),
		resume: String(row.resume_state) as DecisionResume,
		commentUrl: row.comment_url === null ? null : String(row.comment_url),
		answer:
			decidedAt === null
				? null
				: {
						optionId: row.chosen === null ? null : String(row.chosen),
						text: row.custom_text === null ? null : String(row.custom_text),
						decidedBy: {
							platform: String(row.decided_by_platform) as Platform,
							userId: String(row.decided_by_user_id),
						},
						delegated: Number(row.delegated) === 1,
						decidedAt: Number(decidedAt),
					},
	};
}
