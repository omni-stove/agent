import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { RepoName } from "../types";

/** A pull request's preview deployment to shoot, handed out once per commit by {@link PreviewStore}. */
export interface PreviewTarget {
	repo: RepoName;
	prNumber: number;
	/** The deployed commit. */
	sha: string;
	/** The deployment's URL; the paths are opened on it. */
	environmentUrl: string;
	/** The pages to shoot (paths on the preview, such as `/settings`), as the issue-worker result named them. */
	paths: string[];
}

/**
 * The thread's memory of each pull request's pages to shoot and its latest preview deployment, over its SQLite
 * (`previews` and `preview_shots`, schema in src/agents/thread-schema.ts).
 *
 * The issue-worker result (which names the pages) and GitHub's `deployment_status` arrive in either order; the
 * one that comes second gets the {@link PreviewTarget} to shoot. A commit is handed out once, however often
 * either is delivered again. Every method runs synchronously and both checks and records, so two deliveries
 * that interleave still hand it out once. Tests build one over node:sqlite.
 */
export class PreviewStore {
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
	 * Records the pages that an issue-worker result for pull request `prNumber` asked to shoot (empty when it
	 * named none, which still counts as the result having arrived). A later result replaces them.
	 *
	 * @returns The preview to shoot now, when the PR's latest deployment arrived first and its commit has not been
	 *   shot; otherwise `null`.
	 */
	pathsArrived(
		repo: RepoName,
		prNumber: number,
		paths: readonly string[],
	): PreviewTarget | null {
		const [row] = this.#run(
			`INSERT INTO previews (repo, pr_number, paths, sha, environment_url, updated_at)
			VALUES (?, ?, ?, NULL, NULL, ?)
			ON CONFLICT (repo, pr_number) DO UPDATE SET paths = excluded.paths, updated_at = excluded.updated_at
			RETURNING repo, paths, sha, environment_url`,
			repo,
			prNumber,
			JSON.stringify(paths),
			this.#now(),
		);
		return this.#claim(prNumber, row);
	}

	/**
	 * Records a successful preview deployment of commit `sha` (the head of pull request `prNumber`) at
	 * `environmentUrl`, as the PR's latest.
	 *
	 * @returns The preview to shoot now, when the PR's issue-worker result has arrived and `sha` has not been
	 *   shot; otherwise `null`.
	 */
	deploymentArrived(
		repo: RepoName,
		prNumber: number,
		sha: string,
		environmentUrl: string,
	): PreviewTarget | null {
		const [row] = this.#run(
			`INSERT INTO previews (repo, pr_number, paths, sha, environment_url, updated_at)
			VALUES (?, ?, NULL, ?, ?, ?)
			ON CONFLICT (repo, pr_number) DO UPDATE SET
				sha = excluded.sha, environment_url = excluded.environment_url, updated_at = excluded.updated_at
			RETURNING repo, paths, sha, environment_url`,
			repo,
			prNumber,
			sha.toLowerCase(),
			environmentUrl,
			this.#now(),
		);
		return this.#claim(prNumber, row);
	}

	/**
	 * Hands out the preview in `row` (the PR's row in `previews`) if both halves have arrived and its commit has not
	 * been shot. The repo is the row's, as first recorded, so that the bucket keys do not depend on which half
	 * arrived first.
	 */
	#claim(
		prNumber: number,
		row: Record<string, SqlValue> | undefined,
	): PreviewTarget | null {
		if (
			row === undefined ||
			typeof row.repo !== "string" ||
			typeof row.paths !== "string" ||
			typeof row.sha !== "string" ||
			typeof row.environment_url !== "string"
		) {
			return null;
		}
		const claimed = this.#run(
			`INSERT INTO preview_shots (repo, pr_number, sha, shot_at) VALUES (?, ?, ?, ?)
			ON CONFLICT (repo, pr_number, sha) DO NOTHING
			RETURNING sha`,
			row.repo,
			prNumber,
			row.sha,
			this.#now(),
		);
		if (claimed.length === 0) {
			return null;
		}
		return {
			repo: row.repo as RepoName,
			prNumber,
			sha: row.sha,
			environmentUrl: row.environment_url,
			paths: parsePaths(row.paths),
		};
	}
}

function parsePaths(json: string): string[] {
	const value: unknown = JSON.parse(json);
	return Array.isArray(value)
		? value.filter((path): path is string => typeof path === "string")
		: [];
}
