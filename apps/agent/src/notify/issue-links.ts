import type { PlannerWebhook } from "../planner/types";
import type {
	IssueKind,
	IssueThreadLink,
	IssueThreadLookup,
	IssueUnlinker,
	ManualIssueWatch,
	RepoName,
} from "../types";

interface LinkRow {
	repo: string;
	issue_number: number;
	thread_id: string;
	parent_issue_number: number;
	kind: string;
}

/** {@link IssueThreadLookup} and {@link IssueUnlinker} over D1's `issue_links` and `threads` (migrations/). */
export class D1IssueThreadLookup implements IssueThreadLookup, IssueUnlinker {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async link(input: {
		threadId: string;
		repo: RepoName;
		parentIssueNumber: number;
		issues: readonly { issueNumber: number; kind: "child" | "manual" }[];
	}): Promise<void> {
		if (input.issues.length === 0) {
			return;
		}
		const now = this.#now();
		const statement = this.#db.prepare(
			`INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at)
			VALUES (?1, ?2, ?3, ?4, ?5, ?6)
			ON CONFLICT (repo, issue_number) DO UPDATE SET
				thread_id = excluded.thread_id,
				parent_issue_number = excluded.parent_issue_number,
				kind = excluded.kind,
				-- The issue now waits on another parent (and a child may not carry it at all).
				parent_closed_at = NULL`,
		);
		// One batch, so that a failure leaves none of the plan's issues linked rather than some of them.
		await this.#db.batch(
			input.issues.map((issue) =>
				statement.bind(
					input.repo,
					issue.issueNumber,
					input.threadId,
					input.parentIssueNumber,
					issue.kind,
					now,
				),
			),
		);
	}

	async find(input: {
		repo: string;
		issueNumber: number;
	}): Promise<IssueThreadLink | null> {
		// threads.repo is not NOCASE (it is the channel binding's, as typed when bound), so the comparison asks for
		// it; two spellings could both match there, and the latest link wins as in D1ThreadDirectory.
		const row = await this.#db
			.prepare(
				`SELECT repo, issue_number, thread_id, parent_issue_number, kind FROM (
					SELECT repo, issue_number, thread_id, parent_issue_number, kind, 0 AS rank, created_at AS at
					FROM issue_links WHERE repo = ?1 AND issue_number = ?2
					UNION ALL
					SELECT repo, issue_number, thread_id, issue_number, 'parent', 1, updated_at
					FROM threads WHERE repo = ?1 COLLATE NOCASE AND issue_number = ?2
				)
				ORDER BY rank, at DESC
				LIMIT 1`,
			)
			.bind(input.repo, input.issueNumber)
			.first<LinkRow>();
		return row === null ? null : toLink(row);
	}

	async children(input: {
		repo: string;
		parentIssueNumber: number;
	}): Promise<IssueThreadLink[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT repo, issue_number, thread_id, parent_issue_number, kind FROM issue_links
				WHERE repo = ?1 AND parent_issue_number = ?2
				ORDER BY issue_number`,
			)
			.bind(input.repo, input.parentIssueNumber)
			.all<LinkRow>();
		return results.map(toLink);
	}

	async unlink(input: {
		repo: RepoName;
		parentIssueNumber: number;
		issueNumber: number;
	}): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM issue_links WHERE repo = ?1 AND issue_number = ?2 AND parent_issue_number = ?3",
			)
			.bind(input.repo, input.issueNumber, input.parentIssueNumber)
			.run();
	}
}

/** {@link ManualIssueWatch} over D1's `issue_links` (migrations/0004_reconcile.sql). */
export class D1ManualIssueWatch implements ManualIssueWatch {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async unsettled(): Promise<IssueThreadLink[]> {
		// Spelled as the partial index issue_links_unsettled_manuals's condition so that the index is used.
		const { results } = await this.#db
			.prepare(
				`SELECT repo, issue_number, thread_id, parent_issue_number, kind FROM issue_links
				WHERE kind = 'manual' AND parent_closed_at IS NULL
				ORDER BY repo, issue_number`,
			)
			.all<LinkRow>();
		return results.map(toLink);
	}

	async settle(input: { repo: RepoName; issueNumber: number }): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE issue_links SET parent_closed_at = ?3
				WHERE repo = ?1 AND issue_number = ?2 AND kind = 'manual' AND parent_closed_at IS NULL`,
			)
			.bind(input.repo, input.issueNumber, this.#now())
			.run();
	}
}

/**
 * Lists the issues the planner filed for a parent, for {@link IssueThreadLookup.link}.
 *
 * An issue whose plan entry is labelled `manual` is the manual issue; every other filed issue is a child. The
 * parent itself is left out: it is found through `threads`, and `issue_links` cannot hold an issue as its own
 * child.
 *
 * @returns The issues to link; empty when nothing was filed or the parent was labelled itself.
 */
export function filedIssueLinks(
	webhook: PlannerWebhook,
): { issueNumber: number; kind: "child" | "manual" }[] {
	if (webhook.filed === null) {
		return [];
	}
	const labels = new Map(
		(webhook.result?.issues ?? []).map((issue) => [issue.key, issue.label]),
	);
	return webhook.filed.issues
		.filter((issue) => issue.number !== webhook.issue)
		.map((issue) => ({
			issueNumber: issue.number,
			kind: labels.get(issue.key) === "manual" ? "manual" : "child",
		}));
}

function toLink(row: LinkRow): IssueThreadLink {
	return {
		repo: row.repo as RepoName,
		issueNumber: row.issue_number,
		threadId: row.thread_id,
		parentIssueNumber: row.parent_issue_number,
		kind: row.kind as IssueKind,
	};
}
