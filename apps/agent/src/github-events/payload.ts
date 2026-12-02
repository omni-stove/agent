import {
	type PreviewDeployment,
	readPreviewDeployment,
} from "../preview/deployment";
import type {
	IssueCloseReason,
	RunWorkflow,
	WorkflowRunConclusion,
} from "../types";

/**
 * What the GitHub webhook acts on in one App event, read by {@link readAppEvent}.
 *
 * - `workflow_run`: `requested`, `in_progress` or `completed` of any workflow; whether it is a tracked run is
 *   decided from `displayTitle` with {@link parseRunName}.
 * - `issue_labeled`: `issues.labeled`; `sender` is the login of who added the label.
 * - `issue_closed`: `issues.closed`.
 * - `pull_request_merged`: `pull_request.closed` of a merged PR.
 * - `bot_comment`: `issue_comment.created` or `.edited` by a bot (GitHub's `user.type` `Bot`), on an issue or a PR
 *   (`onPullRequest`). Comments by people are ignored: anyone can write the wording the agent reads.
 * - `preview_deployed`: a `deployment_status` of a successful, non-production deployment with a URL (see
 *   `readPreviewDeployment`).
 * - `ignored`: any other event or action, with the reason for the log.
 */
export type AppEvent =
	| {
			kind: "workflow_run";
			action: "requested" | "in_progress" | "completed";
			repo: string;
			runId: string;
			runAttempt: number;
			displayTitle: string;
			runUrl: string;
			/**
			 * When the event's attempt started (`run_started_at`), in Unix epoch milliseconds; `null` when GitHub
			 * did not send it.
			 */
			runStartedAt: number | null;
			/** Set when `action` is `completed`. */
			conclusion: WorkflowRunConclusion | null;
	  }
	| {
			kind: "issue_labeled";
			repo: string;
			issueNumber: number;
			label: string;
			sender: string;
	  }
	| {
			kind: "issue_closed";
			repo: string;
			issueNumber: number;
			closeReason: IssueCloseReason | null;
	  }
	| {
			kind: "pull_request_merged";
			repo: string;
			prNumber: number;
			prUrl: string;
	  }
	| {
			kind: "bot_comment";
			repo: string;
			/** The issue's or the PR's number. */
			issueNumber: number;
			onPullRequest: boolean;
			commentId: number;
			commentUrl: string;
			body: string;
	  }
	| { kind: "preview_deployed"; deployment: PreviewDeployment }
	| { kind: "ignored"; reason: string };

const CONCLUSIONS: readonly WorkflowRunConclusion[] = [
	"success",
	"failure",
	"cancelled",
	"skipped",
	"neutral",
	"timed_out",
	"action_required",
	"stale",
	"startup_failure",
];

/**
 * Reads the parts of an App webhook payload the agent acts on.
 *
 * GitHub's payloads are large and change over time, so only the fields used are checked rather than a schema.
 *
 * @param event The `X-GitHub-Event` header.
 * @param payload The parsed body.
 * @returns The event, or `{ ok: false }` with the offending field when an event the agent acts on lacks a field
 *   it needs.
 */
export function readAppEvent(
	event: string,
	payload: unknown,
): { ok: true; event: AppEvent } | { ok: false; error: string } {
	if (!isObject(payload)) {
		return { ok: false, error: "the payload is not an object" };
	}
	const action = payload.action;
	if (
		event === "workflow_run" &&
		(action === "requested" ||
			action === "in_progress" ||
			action === "completed")
	) {
		const repo = repoOf(payload);
		const run = payload.workflow_run;
		if (repo === null) {
			return missing("repository.full_name");
		}
		if (!isObject(run)) {
			return missing("workflow_run");
		}
		if (!isPositiveInteger(run.id)) {
			return missing("workflow_run.id");
		}
		if (!isPositiveInteger(run.run_attempt)) {
			return missing("workflow_run.run_attempt");
		}
		if (typeof run.html_url !== "string") {
			return missing("workflow_run.html_url");
		}
		// Anyone can open a PR from a fork whose workflow sets `run-name: issue-worker #4`; the callers run on
		// `issues` in the repository itself, so only such runs may stand for an issue's run.
		const head = run.head_repository;
		if (run.event !== "issues" || !isObject(head) || head.full_name !== repo) {
			return {
				ok: true,
				event: {
					kind: "ignored",
					reason: `workflow_run ${run.id} in ${repo} not triggered by an issue of the repository itself`,
				},
			};
		}
		let conclusion: WorkflowRunConclusion | null = null;
		if (action === "completed") {
			const found = CONCLUSIONS.find((each) => each === run.conclusion);
			if (found === undefined) {
				return missing("workflow_run.conclusion");
			}
			conclusion = found;
		}
		return {
			ok: true,
			event: {
				kind: "workflow_run",
				action,
				repo,
				runId: String(run.id),
				runAttempt: run.run_attempt,
				// A workflow without a run-name shows its commit message or the workflow's name; such a run is not
				// one the agent tracks, but it is still a valid event.
				displayTitle:
					typeof run.display_title === "string" ? run.display_title : "",
				runUrl: run.html_url,
				runStartedAt: timeOf(run.run_started_at),
				conclusion,
			},
		};
	}
	if (event === "issues" && (action === "labeled" || action === "closed")) {
		const repo = repoOf(payload);
		const issue = payload.issue;
		if (repo === null) {
			return missing("repository.full_name");
		}
		if (!isObject(issue) || !isPositiveInteger(issue.number)) {
			return missing("issue.number");
		}
		if (action === "closed") {
			return {
				ok: true,
				event: {
					kind: "issue_closed",
					repo,
					issueNumber: issue.number,
					closeReason: closeReasonOf(issue.state_reason),
				},
			};
		}
		const label = payload.label;
		const sender = payload.sender;
		if (!isObject(label) || typeof label.name !== "string") {
			return missing("label.name");
		}
		if (!isObject(sender) || typeof sender.login !== "string") {
			return missing("sender.login");
		}
		return {
			ok: true,
			event: {
				kind: "issue_labeled",
				repo,
				issueNumber: issue.number,
				label: label.name,
				sender: sender.login,
			},
		};
	}
	if (event === "pull_request" && action === "closed") {
		const repo = repoOf(payload);
		const pull = payload.pull_request;
		if (repo === null) {
			return missing("repository.full_name");
		}
		if (!isObject(pull) || !isPositiveInteger(pull.number)) {
			return missing("pull_request.number");
		}
		if (pull.merged !== true) {
			return {
				ok: true,
				event: {
					kind: "ignored",
					reason: `pull_request.closed of ${repo}#${pull.number} without merging`,
				},
			};
		}
		if (typeof pull.html_url !== "string") {
			return missing("pull_request.html_url");
		}
		return {
			ok: true,
			event: {
				kind: "pull_request_merged",
				repo,
				prNumber: pull.number,
				prUrl: pull.html_url,
			},
		};
	}
	if (
		event === "issue_comment" &&
		(action === "created" || action === "edited")
	) {
		const repo = repoOf(payload);
		const issue = payload.issue;
		const comment = payload.comment;
		if (repo === null) {
			return missing("repository.full_name");
		}
		if (!isObject(issue) || !isPositiveInteger(issue.number)) {
			return missing("issue.number");
		}
		if (
			!isObject(comment) ||
			!isPositiveInteger(comment.id) ||
			typeof comment.html_url !== "string" ||
			!isObject(comment.user)
		) {
			return missing("comment");
		}
		if (comment.user.type !== "Bot") {
			return {
				ok: true,
				event: {
					kind: "ignored",
					reason: `issue_comment.${action} on ${repo}#${issue.number} not by a bot`,
				},
			};
		}
		return {
			ok: true,
			event: {
				kind: "bot_comment",
				repo,
				issueNumber: issue.number,
				onPullRequest: isObject(issue.pull_request),
				commentId: comment.id,
				commentUrl: comment.html_url,
				// GitHub answers null for a comment whose body was left empty.
				body: typeof comment.body === "string" ? comment.body : "",
			},
		};
	}
	if (event === "deployment_status") {
		const deployment = readPreviewDeployment(payload);
		return {
			ok: true,
			event:
				deployment === null
					? {
							kind: "ignored",
							reason:
								"deployment_status that is not a successful preview deployment with a URL",
						}
					: { kind: "preview_deployed", deployment },
		};
	}
	return {
		ok: true,
		event: {
			kind: "ignored",
			reason:
				typeof action === "string" ? `${event}.${action}` : `${event} event`,
		},
	};
}

// The callers' templates set `run-name: <workflow> #<issue> <label>`. The callers start on every label, so the
// label tells a run that works from one that exits at once. Anything may follow after a space, so that a caller
// can add the issue's title without the agent losing track of the run.
const RUN_NAME = /^(planner|issue-worker) #([1-9][0-9]*) (\S+)(?:\s|$)/;

/**
 * Reads which tracked workflow a run is and the issue it works on from its `display_title` (the caller's
 * `run-name`, such as `issue-worker #12 implementation`).
 *
 * @returns The workflow and issue number, or `null` for a run of any other workflow, with another title, or
 *   started by a label that does not start that workflow.
 */
export function parseRunName(
	displayTitle: string,
): { workflow: RunWorkflow; issueNumber: number } | null {
	const match = RUN_NAME.exec(displayTitle.trim());
	if (match === null) {
		return null;
	}
	const issueNumber = Number(match[2]);
	const workflow = match[1] as RunWorkflow;
	return Number.isSafeInteger(issueNumber) &&
		workflowOfLabel(match[3]) === workflow
		? { workflow, issueNumber }
		: null;
}

/** The labels that start a tracked workflow, and the workflow each one starts. */
const WORKFLOW_LABELS: Record<string, RunWorkflow> = {
	planning: "planner",
	bug: "issue-worker",
	implementation: "issue-worker",
	prototype: "issue-worker",
	security: "issue-worker",
};

/** Returns the workflow that `label` starts on an issue, or `null` if it starts none the agent tracks. */
export function workflowOfLabel(label: string): RunWorkflow | null {
	return Object.hasOwn(WORKFLOW_LABELS, label) ? WORKFLOW_LABELS[label] : null;
}

function repoOf(payload: Record<string, unknown>): string | null {
	const repository = payload.repository;
	return isObject(repository) &&
		typeof repository.full_name === "string" &&
		/^[^/\s]+\/[^/\s]+$/.test(repository.full_name)
		? repository.full_name
		: null;
}

function closeReasonOf(reason: unknown): IssueCloseReason | null {
	return reason === "completed" ||
		reason === "not_planned" ||
		reason === "duplicate"
		? reason
		: null;
}

function missing(field: string): { ok: false; error: string } {
	return { ok: false, error: `the payload has no valid ${field}` };
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) > 0;
}

function timeOf(value: unknown): number | null {
	const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
	return Number.isNaN(time) ? null : time;
}
