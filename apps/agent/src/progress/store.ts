import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type {
	ChatUser,
	HandoverRecord,
	HandoverStatus,
	Platform,
	RepoName,
} from "../types";

type Row = Record<string, SqlValue>;

/**
 * The thread Agent's handovers of completed requests to the user, over its SQLite (`handovers`, schema in
 * src/agents/thread-schema.ts).
 *
 * Every method runs synchronously, so a caller that checks and moves a handover's status sees no other event
 * of the thread in between. `ProgressDesk` uses it; tests build one over node:sqlite.
 */
export class HandoverStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement; see {@link SqlRun}. The schema must already be migrated.
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/**
	 * Records the handover of `repo`#`parentIssueNumber`, unless one is already recorded for that parent issue.
	 *
	 * @param input `completed`: the request needs no confirmation (its parent issue closed by itself), so the
	 *   handover is stored as `completed` rather than `offered`.
	 * @returns The new handover, or `null` if the parent issue was already handed over, so that the caller posts
	 *   nothing a second time.
	 */
	offer(input: {
		repo: RepoName;
		parentIssueNumber: number;
		manualIssueNumber: number | null;
		completed: boolean;
	}): HandoverRecord | null {
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO handovers (repo, parent_issue_number, manual_issue_number, status, offered_at, completed_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (repo, parent_issue_number) DO NOTHING
			RETURNING *`,
			input.repo,
			input.parentIssueNumber,
			input.manualIssueNumber,
			input.completed ? "completed" : "offered",
			now,
			input.completed ? now : null,
		);
		return row === undefined ? null : this.#toHandover(row);
	}

	/** Returns the handover, or `null` if the thread has none with this ID. */
	find(id: number): HandoverRecord | null {
		const [row] = this.#run("SELECT * FROM handovers WHERE id = ?", id);
		return row === undefined ? null : this.#toHandover(row);
	}

	/**
	 * Returns the handover of `repo`#`parentIssueNumber` (`repo` matched case-insensitively), or `null` if the
	 * parent issue has not been handed over.
	 */
	forParent(repo: string, parentIssueNumber: number): HandoverRecord | null {
		const [row] = this.#run(
			"SELECT * FROM handovers WHERE repo = ? AND parent_issue_number = ?",
			repo,
			parentIssueNumber,
		);
		return row === undefined ? null : this.#toHandover(row);
	}

	/**
	 * Moves an `offered` handover to `closing` on behalf of `user`, before the issues are closed, so that two
	 * presses arriving together close them once.
	 *
	 * @returns The handover, or `null` if it is not `offered` (another press took it, or it is completed).
	 */
	claim(id: number, user: ChatUser): HandoverRecord | null {
		const [row] = this.#run(
			`UPDATE handovers SET status = 'closing', completed_by_platform = ?, completed_by_user_id = ?
			WHERE id = ? AND status = 'offered'
			RETURNING *`,
			user.platform,
			user.userId,
			id,
		);
		return row === undefined ? null : this.#toHandover(row);
	}

	/** Moves a `closing` handover back to `offered` after closing the issues failed, so it can be pressed again. */
	release(id: number): HandoverRecord | null {
		const [row] = this.#run(
			`UPDATE handovers SET status = 'offered', completed_by_platform = NULL, completed_by_user_id = NULL
			WHERE id = ? AND status = 'closing'
			RETURNING *`,
			id,
		);
		return row === undefined ? null : this.#toHandover(row);
	}

	/** Moves a `closing` handover to `completed` once its issues are closed. */
	complete(id: number): HandoverRecord | null {
		const [row] = this.#run(
			`UPDATE handovers SET status = 'completed', completed_at = ?
			WHERE id = ? AND status = 'closing'
			RETURNING *`,
			this.#now(),
			id,
		);
		return row === undefined ? null : this.#toHandover(row);
	}

	/**
	 * Moves an `offered` handover straight to `completed` with no one as its completer, for a request whose manual
	 * issue was closed on GitHub rather than through 「完了にする」.
	 *
	 * @returns The handover, or `null` if it is not `offered` (a press is completing it, or it is completed).
	 */
	completeOffered(id: number): HandoverRecord | null {
		const [row] = this.#run(
			`UPDATE handovers SET status = 'completed', completed_at = ?
			WHERE id = ? AND status = 'offered'
			RETURNING *`,
			this.#now(),
			id,
		);
		return row === undefined ? null : this.#toHandover(row);
	}

	/** Remembers `messageId` as the handover's card. Call it after posting the card. */
	rememberCard(id: number, messageId: string): void {
		this.#run(
			"UPDATE handovers SET card_message_id = ? WHERE id = ?",
			messageId,
			id,
		);
	}

	/**
	 * Returns who made the thread's request filed as `repo`#`parentIssueNumber` (the latest, if it was filed
	 * again), or `null` if the thread has no such request.
	 */
	requesterOf(repo: RepoName, parentIssueNumber: number): ChatUser | null {
		const [request] = this.#run(
			`SELECT requested_by_platform, requested_by_user_id FROM requests
			WHERE repo = ? COLLATE NOCASE AND issue_number = ?
			ORDER BY id DESC LIMIT 1`,
			repo,
			parentIssueNumber,
		);
		return request === undefined
			? null
			: {
					platform: String(request.requested_by_platform) as Platform,
					userId: String(request.requested_by_user_id),
				};
	}

	// Read apart rather than joined into each statement, since most of them return the row they wrote.
	#toHandover(row: Row): HandoverRecord {
		return toHandover(
			row,
			this.requesterOf(
				String(row.repo) as RepoName,
				Number(row.parent_issue_number),
			),
		);
	}
}

function toHandover(row: Row, requestedBy: ChatUser | null): HandoverRecord {
	const completedBy: ChatUser | null =
		row.completed_by_platform === null
			? null
			: {
					platform: String(row.completed_by_platform) as Platform,
					userId: String(row.completed_by_user_id),
				};
	return {
		id: Number(row.id),
		repo: String(row.repo) as RepoName,
		parentIssueNumber: Number(row.parent_issue_number),
		manualIssueNumber:
			row.manual_issue_number === null ? null : Number(row.manual_issue_number),
		status: String(row.status) as HandoverStatus,
		offeredAt: Number(row.offered_at),
		cardMessageId:
			row.card_message_id === null ? null : String(row.card_message_id),
		completedBy,
		requestedBy,
		completedAt: row.completed_at === null ? null : Number(row.completed_at),
	};
}
