import type { PullRequestStall } from "../types";

/**
 * What a bot's comment tells, read by {@link readBotComment}.
 *
 * - `no_change`: issue-worker's comment on an issue that its run changed nothing, with the agent's `message`
 *   saying why (`""` when the comment quotes none).
 * - `stalled`: CI Gate's comment on a PR that it left the PR for a person (see {@link PullRequestStall}).
 *
 * `runId` and `runUrl` are the run that wrote the comment, from its 「実行ログ」 line. A comment without that line
 * is keyed by the comment itself: `runId` is `comment-<id>` and `runUrl` the comment's page.
 */
export type BotComment =
	| { kind: "no_change"; runId: string; runUrl: string; message: string }
	| {
			kind: "stalled";
			stall: PullRequestStall;
			runId: string;
			runUrl: string;
	  };

// Read from the comments rather than from results the worker and CI Gate would send, so that the upstream
// workflows need no change.
// The wording is issue-worker's create-issue-pr.sh (omni-stove/.github) for a run that ended successfully without
// changes. Its other two no-change comments are for runs that fail, whose failure the run's completion tells.
const NO_CHANGE_OPENING =
	"エージェントはコードを変更せずに終了したため、PR は作成していない。";

// The markers CI Gate's post-fix-result.sh (omni-stove/.github) puts first in the comment it upserts on the PR.
const STALL_MARKERS: readonly [string, PullRequestStall][] = [
	["<!-- agent-fix-giveup -->", "fix_gave_up"],
	["<!-- agent-fix-conflict -->", "conflict"],
];

/**
 * Reads which of CI Gate's markers a PR comment starts with, used by {@link readBotComment} and by the GitHub
 * client when it lists open PRs.
 *
 * @param body The comment's Markdown as GitHub returns it.
 * @returns The stall the marker stands for, or `null` for any other comment.
 */
export function stallOfComment(body: string): PullRequestStall | null {
	const marked = STALL_MARKERS.find(([marker]) => body.startsWith(marker));
	return marked === undefined ? null : marked[1];
}

const RUN_LINE = /^実行ログ: (https:\/\/\S+\/actions\/runs\/([0-9]+))\s*$/m;

/**
 * Reads what a bot's comment on an issue or a PR tells the agent, from the fixed wording issue-worker and CI Gate
 * write it in.
 *
 * Used by the GitHub webhook on `issue_comment` events made by a bot.
 *
 * @param comment `onPullRequest` is whether the comment is on a PR (GitHub's `issue.pull_request` is set);
 *   `id` and `url` are the comment's, used when it names no run.
 * @returns What it tells, or `null` for any other comment, including issue-worker's wording on a PR and CI Gate's
 *   markers on an issue.
 */
export function readBotComment(comment: {
	body: string;
	onPullRequest: boolean;
	id: number;
	url: string;
}): BotComment | null {
	const body = comment.body.replace(/\r\n/g, "\n");
	const run = RUN_LINE.exec(body);
	const runId = run === null ? `comment-${comment.id}` : run[2];
	const runUrl = run === null ? comment.url : run[1];
	if (comment.onPullRequest) {
		const stall = stallOfComment(body);
		return stall === null ? null : { kind: "stalled", stall, runId, runUrl };
	}
	if (!body.startsWith(NO_CHANGE_OPENING)) {
		return null;
	}
	return { kind: "no_change", runId, runUrl, message: quotedMessage(body) };
}

// create-issue-pr.sh quotes the agent's message by prefixing every line with "> ".
function quotedMessage(body: string): string {
	return body
		.split("\n")
		.filter((line) => line.startsWith(">"))
		.map((line) => line.replace(/^> ?/, ""))
		.join("\n")
		.trim();
}
