import { recordedAs } from "../../decisions/answer-decision-tool";
import type { DecisionOutcome } from "../../decisions/desk";
import {
	REFIX_OPTION,
	refixRequest,
	resumeAction,
} from "../../decisions/github-asks";
import { decisionWords } from "../../decisions/messages";
import type { Locale } from "../../i18n/locale";
import { pullsWords } from "../../pulls/messages";
import type { ThreadStore } from "../../questions/store";
import type {
	ChatUser,
	ConversationTool,
	DecisionAnswer,
	DecisionRecord,
	GitHubOperations,
	IssueRunLookup,
	IssueThreadLookup,
	IssueUnlinker,
	RepoName,
	RequestEventLog,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { amendIssue } from "../request-actions/amend-issue";
import { fixPullRequest } from "../request-actions/fix-pull-request";
import { replan } from "../request-actions/replan";
import { retry } from "../request-actions/retry";
import {
	changeRequestWords,
	REPLAN_WITHOUT_INSTRUCTION,
} from "./change-request-messages";
import {
	type ChangeRequestHandlers,
	changeRequest,
	type TargetCandidate,
} from "./change-request-route";
import { requestWords } from "./request-messages";

/** The input of `change_request`, as the model sends it. */
export interface ChangeRequestInput {
	/** The issue or PR: `12`, `#12`, `owner/name#12` or its URL; `null` for this thread's request. */
	target: string | null;
	/** What to change, as a self-contained statement; `null` to only do it again. */
	instruction: string | null;
}

/** Which step `change_request` handed the change to. */
export type ChangeRequestAction =
	| "answer_decision"
	| "fix_pull"
	| "plan_again"
	| "amend"
	| "retry";

/**
 * What `change_request` returns to the model: what was done, with the line to post to the thread; or, with
 * `ask_target`, nothing done and the child issues to ask the user to choose from.
 */
export type ChangeRequestOutput =
	| {
			status: "done";
			action: ChangeRequestAction;
			/** The line to post to the thread. */
			reply: string;
			/** The issue or PR the change went to. */
			url: string;
	  }
	| {
			status: "ask_target";
			candidates: TargetCandidate[];
	  };

/** Records an answer to one of the thread's decisions and hands it back to GitHub: `DecisionDesk.answer`. */
export interface DecisionAnswerer {
	open(): DecisionRecord[];
	answer(input: {
		decisionId: number;
		answer: DecisionAnswer;
		user: ChatUser;
	}): Promise<DecisionOutcome>;
}

/** What `change_request` needs: what its route reads and what the steps it hands over to write. */
export interface ChangeRequestToolDeps {
	/** The thread's SQLite. */
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	/** D1's `issue_links`: finds an issue's request, and forgets the manual issues a re-plan withdraws. */
	links: Pick<IssueThreadLookup, "find"> & IssueUnlinker;
	/** The run ledger (D1's `runs`). */
	runs: IssueRunLookup;
	/** Where the `replanned` and `retried` events are recorded. */
	events: RequestEventLog;
	/** The thread's decisions (`DecisionDesk`). */
	decisions: DecisionAnswerer;
	/** The channel's repo; `null` for an unbound channel. */
	repo: RepoName | null;
}

interface Done {
	action: ChangeRequestAction;
	reply: string;
	url: string;
}

/**
 * Builds the conversation tool `change_request`, which changes or redoes what the agent is doing for a request:
 * the model names the issue or PR (or none, for this thread's request) and what to change, and the step is
 * chosen from where the target stands (`changeRequest`): the answer to a stuck PR's decision, a PR fix, a
 * re-plan, a correction of an issue the worker has not started on, or the worker run again. Only registered users
 * may call it.
 *
 * An instruction left `null` does the step again as it was: the stuck PR's 「修正をやり直す」, the PR fixed for
 * its conflicts, CI and review comments, the request planned again with nothing changed, the worker run again;
 * a correction cannot be made without one and is refused.
 *
 * Register it in the turn's `ToolRegistry`.
 *
 * @feature change_request
 */
export function changeRequestTool(
	deps: ChangeRequestToolDeps,
): ConversationTool<ChangeRequestInput, ChangeRequestOutput> {
	return {
		name: "change_request",
		description: [
			"Change or redo what the agent does for a request: the plan, an issue already filed, the worker's run, or a",
			"pull request (review feedback, a change of approach, resolving its conflicts and CI failures). Name the",
			"issue or pull request and say what to change; which step it takes is decided from where it stands. When",
			"it returns status ask_target, nothing was done: show the user the candidates (number, title, state) and",
			"ask which one they mean, then call it again with that target. When it is refused, tell the user why and",
			"never file the change as a new request with propose_plan.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				target: {
					type: ["string", "null"],
					description:
						"The issue or pull request as the user names it: #12, owner/name#12 or its GitHub URL, issue and pull request numbers alike. null for this thread's request when the user names none.",
				},
				instruction: {
					type: ["string", "null"],
					description:
						"What to change, self-contained, in the user's language, with what the posts and <history> say of it; null when they only ask to do it again.",
				},
			},
			required: ["target", "instruction"],
			additionalProperties: false,
		},
		async run(input, context) {
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const instruction =
				typeof input.instruction === "string" && input.instruction.trim() !== ""
					? input.instruction.trim()
					: null;
			const step: Step = {
				deps,
				instruction,
				login: actor.user.githubLogin,
				user: context.user,
				threadId: context.threadId,
				locale: context.locale,
			};
			const outcome = await changeRequest(deps, handlers(step), {
				target: typeof input.target === "string" ? input.target : null,
				locale: context.locale,
			});
			return outcome.status === "ask_target"
				? outcome
				: { status: "done", ...outcome.result };
		},
	};
}

interface Step {
	deps: ChangeRequestToolDeps;
	instruction: string | null;
	login: string;
	user: ChatUser;
	threadId: string;
	locale: Locale;
}

function handlers(step: Step): ChangeRequestHandlers<Done> {
	const { deps, instruction, login, threadId, locale } = step;
	return {
		answerDecision: (decision) => answerStuckPull(step, decision),
		async fixPullRequest(pull, channelRepo) {
			const result = await fixPullRequest(
				{ github: deps.github, runs: deps.runs, repo: channelRepo },
				{
					repo: pull.repo,
					pullNumber: pull.number,
					instruction: instruction ?? refixRequest(null),
					login,
					locale,
				},
			);
			return {
				action: "fix_pull",
				reply: pullsWords(locale).fixStarted(result.name, result.pullUrl),
				url: result.pullUrl,
			};
		},
		async planAgain(parent) {
			const result = await replan(deps, {
				note: instruction ?? REPLAN_WITHOUT_INSTRUCTION,
				login,
				threadId,
				locale,
				issueNumber: parent,
			});
			return {
				action: "plan_again",
				reply: requestWords(locale).replanning(
					result.issueUrl,
					result.withdrawnIssues,
				),
				url: result.issueUrl,
			};
		},
		async amend(issue) {
			if (instruction === null) {
				// Final though it is the input that lacks the instruction: it is null when the user only asked to
				// redo, so the model has nothing to fill it with until the user says what to change.
				throw new ToolError(
					changeRequestWords(locale).correctionNeeded(
						`${issue.repo}#${issue.number}`,
					),
					{ final: true },
				);
			}
			const result = await amendIssue(deps, {
				repo: issue.repo,
				issueNumber: issue.number,
				correction: instruction,
				login,
				locale,
			});
			return {
				action: "amend",
				reply: requestWords(locale).amended(
					result.name,
					result.issueUrl,
					result.ranBefore,
				),
				url: result.issueUrl,
			};
		},
		async retry(issue, parent) {
			const result = await retry(deps, {
				issueNumber: issue.number,
				repo: issue.repo,
				parentIssueNumber: parent,
				instruction,
				login,
				threadId,
				locale,
			});
			return {
				action: "retry",
				reply: requestWords(locale).retrying(
					result.name,
					result.label,
					result.issueUrl,
					result.instructed,
				),
				url: result.issueUrl,
			};
		},
	};
}

// Without an instruction the stuck PR's own 「修正をやり直す」 is chosen, as pressing it on the card would.
async function answerStuckPull(
	step: Step,
	decision: DecisionRecord,
): Promise<Done> {
	const { locale, instruction } = step;
	const words = decisionWords(locale);
	const outcome = await step.deps.decisions.answer({
		decisionId: decision.id,
		answer:
			instruction === null
				? { kind: "option", optionId: REFIX_OPTION }
				: { kind: "text", text: instruction },
		user: step.user,
	});
	const url = `https://github.com/${decision.repo}/pull/${decision.prNumber ?? decision.issueNumber}`;
	switch (outcome.kind) {
		case "rejected":
			throw new ToolError(outcome.reason);
		case "unregistered":
			throw new ToolError(words.unregisteredAnswerer, { final: true });
		case "closed":
			throw new ToolError(
				words.alreadyDecidedAs(recordedAs(outcome.decision, locale)),
				{ final: true },
			);
		case "resumed":
			return {
				action: "answer_decision",
				reply: words.recordedAndDone(
					recordedAs(outcome.decision, locale),
					resumeAction(outcome.decision),
				),
				url,
			};
		case "resume_failed":
			// The answer is recorded and the card's 「送り直す」 retries it, so this is reported rather than thrown.
			return {
				action: "answer_decision",
				reply: words.recordedButNotWritten(
					recordedAs(outcome.decision, locale),
					outcome.reason,
				),
				url,
			};
	}
}
