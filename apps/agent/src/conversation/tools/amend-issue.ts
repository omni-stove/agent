import { WORKER_MODES } from "../../decisions/ci-gate";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	IssueThreadLookup,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { issueName } from "./request-tree";

/** The input of `amend_issue`, as the model sends it. */
export interface AmendIssueInput {
	/** `owner/name` of the issue's repo, or `null` for the channel's repo. */
	repo: string | null;
	issue_number: number;
	/** What is wrong in the issue and what is right, as a self-contained statement. */
	correction: string;
}

/** What `amend_issue` returns to the model. */
export interface AmendIssueOutput {
	/** The lines to post to the thread. */
	reply: string;
	issue_url: string;
}

/** The heading of the section `amend_issue` appends to an issue's body. */
export const AMEND_HEADING = "## 訂正";

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Builds the conversation tool `amend_issue`, which appends a correction to the body of a child or manual issue
 * the agent filed for any thread's request, so that whoever works on it next (the user for a manual issue, the
 * issue worker for a child) reads it.
 *
 * The issue may belong to another thread's request: the user often points at an issue from a new thread. The
 * correction is appended as a {@link AMEND_HEADING} section rather than written into the body, because the
 * model never sees the body and cannot rewrite it. It is refused before anything is written when the issue is a
 * parent issue (that is `replan`), was not filed by the agent, is closed, has a planner or issue-worker run in
 * flight, or has an open pull request that will close it (the worker already did the work; that is `retry`).
 * Only registered users may call it. Register it in the turn's `ToolRegistry`.
 *
 * @param deps `repo` is the channel's repo, used when the input names none (`null` for an unbound channel);
 *   `links` finds the issue's request (D1's `issue_links`); `runs` the run ledger (D1's `runs`).
 */
export function amendIssueTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	links: Pick<IssueThreadLookup, "find">;
	runs: IssueRunLookup;
	repo: RepoName | null;
}): ConversationTool<AmendIssueInput, AmendIssueOutput> {
	return {
		name: "amend_issue",
		description: [
			"Correct an issue the agent already filed, of this thread's request or of any other thread's, by appending",
			"the correction to its body. Call it when the user says an existing issue is wrong (its premise, steps or",
			"scope) and points at it by link or number (e.g. 「#136 の前提が違う」), instead of filing a new request.",
			"Put what is wrong and what is right in correction, as a concise, self-contained statement in the user's",
			"language. After it succeeds, post `reply` as it is.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: ["string", "null"],
					description:
						"owner/name of the issue's repository, from its link; null when the user gives only a number.",
				},
				issue_number: {
					type: "integer",
					description: "The issue's number, e.g. 136 for #136.",
				},
				correction: {
					type: "string",
					description:
						"What is wrong in the issue and what is right, self-contained, in the user's language.",
				},
			},
			required: ["repo", "issue_number", "correction"],
			additionalProperties: false,
		},
		async run(input, context) {
			const correction =
				typeof input.correction === "string" ? input.correction.trim() : "";
			if (correction === "") {
				throw new ToolError("訂正の内容が空です");
			}
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const repo = input.repo?.trim() || deps.repo;
			if (repo === null) {
				throw new ToolError(
					"どの repo の Issue か分かりませんでした。Issue のリンクで指定してください",
				);
			}
			if (!REPO_PATTERN.test(repo)) {
				throw new ToolError(
					`${repo} は owner/name の形の repo 名ではありません`,
				);
			}
			const issueNumber = input.issue_number;
			if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
				throw new ToolError(
					"Issue の番号が分かりませんでした。#12 のように番号で指定してください",
				);
			}
			const link = await deps.links.find({ repo, issueNumber });
			if (link === null) {
				throw new ToolError(
					`${repo}#${issueNumber} は agent が起票した Issue ではないため、訂正できません`,
				);
			}
			const name = `${link.repo}#${link.issueNumber}`;
			if (link.kind === "parent") {
				throw new ToolError(
					`${name} は依頼の親 Issue です。計画を直すなら、その依頼のスレッドで計画のやり直しを頼んでください`,
				);
			}
			const ref = { repo: link.repo, issue: link.issueNumber };
			const [issue, runs, pulls] = await Promise.all([
				deps.github.getIssue(ref),
				deps.runs.activeOn({ repo: link.repo, issueNumber: link.issueNumber }),
				deps.github.listOpenPullRequestsClosing(ref),
			]);
			if (issue.state === "closed") {
				throw new ToolError(
					`${name} は閉じているため、訂正しても読まれません。直すなら新しく依頼してください`,
				);
			}
			const run = runs[0];
			if (run !== undefined) {
				throw new ToolError(
					`${name} では ${run.workflow} が動いているか起動を待っています。終わってから訂正を頼んでください`,
				);
			}
			if (pulls.length > 0) {
				const names = pulls
					.map((pull) => issueName(link.repo, pull))
					.join(", ");
				throw new ToolError(
					`${name} は worker が PR（${names}）を出したあとです。直すなら、その依頼のスレッドで指示つきのやり直しを頼んでください`,
				);
			}
			await deps.github.updateIssueBody({
				...ref,
				body: amendedBody(issue.body, correction, actor.user.githubLogin),
			});
			const modes: readonly string[] = WORKER_MODES;
			const ranBefore = issue.labels.some((label) => modes.includes(label));
			return {
				reply: ranBefore
					? `${name} の本文に訂正を追記しました: ${issue.url}\nworker を動かし直すなら、その依頼のスレッドでやり直しを頼んでください`
					: `${name} の本文に訂正を追記しました: ${issue.url}`,
				issue_url: issue.url,
			};
		},
	};
}

/**
 * Appends a correction section to an issue's body.
 *
 * @param login The GitHub login of who asked, written without `@` so that asking does not notify them.
 */
export function amendedBody(
	body: string,
	correction: string,
	login: string,
): string {
	const section = [
		AMEND_HEADING,
		"",
		"スレッドで次の訂正を頼まれました。上の内容と食い違うところは、こちらを優先してください。",
		"",
		correction.trim(),
		"",
		`- 依頼者: ${login}`,
		"",
	].join("\n");
	const trimmed = body.trimEnd();
	return trimmed === "" ? section : `${trimmed}\n\n${section}`;
}
