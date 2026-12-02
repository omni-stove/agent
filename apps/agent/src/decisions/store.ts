import type { SqlRun, SqlValue } from "../agents/thread-schema";
import { defaultLocale, type LocaleSource } from "../i18n/locale";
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

type Row = Record<string, SqlValue>;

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
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 * @param locale The thread's language, which the reasons of the errors it throws are in.
	 */
	constructor(
		run: SqlRun,
		now: () => number = Date.now,
		locale: LocaleSource = defaultLocale,
	) {
		this.#run = run;
		this.#now = now;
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
		origin: DecisionOrigin;
		decision: NeedsDecision;
	}): DecisionRecord {
		const { decision } = input;
		validateDecision(decision);
		const [inserted] = this.#run(
			`INSERT INTO decisions (request_id, repo, issue_number, pr_number, run_id, origin, reason, options, recommended, resume_label, asked_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (run_id) DO NOTHING
			RETURNING *`,
			input.requestId,
			input.repo,
			input.issueNumber,
			input.prNumber,
			input.runId,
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
			"SELECT * FROM decisions WHERE run_id = ?",
			input.runId,
		);
		if (stored === undefined) {
			throw new Error(`decision of run ${input.runId} vanished while recorded`);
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
			throw new DecisionError("worker を起動したラベルが空です");
		}
		if (!/^[0-9]+$/.test(input.runId)) {
			throw new DecisionError(`run ID ${input.runId} が数字ではありません`);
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
		const decision = this.find(input.id);
		if (decision === null) {
			throw new DecisionError("この判断はこのスレッドにありません");
		}
		if (decision.answer !== null) {
			throw new DecisionError("この判断はもう決まっています");
		}
		let chosen: string | null = null;
		let text: string | null = null;
		const { answer } = input;
		if (answer.kind === "option") {
			if (!decision.options.some((option) => option.id === answer.optionId)) {
				const known = decision.options.map((option) => option.id).join(", ");
				throw new DecisionError(
					`この判断に選択肢 ${answer.optionId} はありません（選択肢: ${known}）`,
				);
			}
			chosen = answer.optionId;
		} else if (answer.kind === "delegated") {
			if (decision.recommended === null) {
				throw new DecisionError(
					"この判断には推奨案が無いため、任せられません。選択肢から選んでください",
				);
			}
			chosen = decision.recommended;
		} else {
			text = answer.text.trim();
			if (text === "") {
				throw new DecisionError("自由入力の回答が空です");
			}
		}
		const [row] = this.#run(
			`UPDATE decisions SET
				chosen = ?,
				custom_text = ?,
				decided_by_platform = ?,
				decided_by_user_id = ?,
				delegated = ?,
				decided_at = ?,
				resume_state = 'resuming'
			WHERE id = ? AND decided_at IS NULL
			RETURNING *`,
			chosen,
			text,
			input.decidedBy.platform,
			input.decidedBy.userId,
			answer.kind === "delegated" ? 1 : 0,
			this.#now(),
			input.id,
		);
		if (row === undefined) {
			throw new Error(`decision ${input.id} changed while being decided`);
		}
		return toDecision(row);
	}

	claimResume(id: number): DecisionRecord | null {
		const [row] = this.#run(
			"UPDATE decisions SET resume_state = 'resuming' WHERE id = ? AND resume_state = 'failed' RETURNING *",
			id,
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
}

function validateDecision(decision: NeedsDecision): void {
	if (decision.reason.trim() === "") {
		throw new DecisionError("判断を求める理由が空です");
	}
	if (decision.resume_label.trim() === "") {
		throw new DecisionError("再開に使うラベルが空です");
	}
	if (decision.options.length === 0) {
		throw new DecisionError("判断の選択肢がありません");
	}
	const ids = new Set<string>();
	for (const option of decision.options) {
		if (option.id === "") {
			throw new DecisionError("判断の選択肢に ID がありません");
		}
		if (ids.has(option.id)) {
			throw new DecisionError(`判断の選択肢 ID ${option.id} が重複しています`);
		}
		ids.add(option.id);
	}
	if (decision.recommended !== undefined && !ids.has(decision.recommended)) {
		throw new DecisionError(
			`判断の推奨案 ${decision.recommended} が選択肢にありません`,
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
