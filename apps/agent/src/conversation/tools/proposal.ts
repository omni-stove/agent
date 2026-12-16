import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
import { DesignDecisions } from "../../non-goals/design-decisions";
import { NonGoalError } from "../../non-goals/errors";
import { adoptProposal, type ProposalDeskDeps } from "../../proposals/desk";
import { proposalWords } from "../../proposals/messages";
import type {
	ProposalRecord,
	ProposalStatus,
	ProposalStore,
	RejectableStatus,
} from "../../proposals/store";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { proposalToolWords } from "./proposal-messages";

/** What `proposal` does: adopt or reject one of the channel's repo's proposals, or list them. */
export type ProposalOperation = "adopt" | "reject" | "list";

const OPERATIONS: readonly ProposalOperation[] = ["adopt", "reject", "list"];

/** How many proposals `list` returns, newest first. */
export const LISTED_PROPOSALS = 20;

/**
 * The most characters of a non-goal line. The proposer reads the first 500 characters of a closed proposal's last
 * comment, which is the line with a short lead, so a longer line would be cut off there.
 */
export const MAX_NON_GOAL_LINE_LENGTH = 400;

/** The most characters of `docs/design-decisions.md` `list` returns; every one goes into each later round of the turn. */
export const MAX_DESIGN_DECISIONS_LENGTH = 20_000;

/**
 * The input of `proposal`, as the model sends it. Which fields are read depends on `operation`: `adopt` reads
 * `issue`; `reject` reads `issue`, `line`, and `heading` unless `already_recorded` is `true`; `list` reads nothing.
 */
export interface ProposalInput {
	operation: ProposalOperation;
	/** The number of the proposal's issue in the channel's repo. */
	issue?: number;
	/** The `##` heading of `docs/design-decisions.md` to add `line` under, without the `##`. */
	heading?: string;
	/** The non-goal, as one line of the form `**〜しない。** 理由`. */
	line?: string;
	/** `true` when `docs/design-decisions.md` already has the same non-goal, so that none is added. */
	already_recorded?: boolean;
}

/** One proposal as `list` shows it to the model. */
export interface ListedProposal {
	issue: number;
	/** The parent issue's title; `null` when it could not be read. */
	title: string | null;
	url: string | null;
	status: ProposalStatus;
	/** The GitHub login of who adopted or rejected it. */
	decided_by: string | null;
	/** When it was posted, as an ISO 8601 date-time (UTC). */
	proposed_at: string;
}

/** What `list` returns. */
export interface ListProposalsOutput {
	repo: RepoName;
	proposals: ListedProposal[];
	/** The repo's `docs/design-decisions.md`; `null` when it has none. */
	design_decisions: string | null;
	design_decisions_truncated: boolean;
}

/** What `adopt` and `reject` return: the line to post, and, for a rejection by pull request, its URL. */
export interface AnswerProposalOutput {
	reply: string;
	pull_request_url?: string;
}

/** What `proposal` returns to the model. */
export type ProposalOutput = ListProposalsOutput | AnswerProposalOutput;

/** What {@link proposalTool} needs. */
export interface ProposalToolDeps {
	store: ProposalStore;
	github: GitHubOperations;
	users: UserRegistry;
	/** The repo the channel is bound to; only its proposals are reached. */
	repo: RepoName;
}

/**
 * Returns the comment a rejected proposal's issue gets, which stays its last comment once the issue is closed (by
 * the merged pull request, or at once when the non-goal is already recorded). It is in Japanese, as the proposer
 * reads the first 500 characters of it as what came of the proposal.
 *
 * @param line The non-goal, without a leading `- `.
 */
export function rejectionComment(
	line: string,
	alreadyRecorded: boolean,
): string {
	const lead = alreadyRecorded
		? "不採用にした。設計で採らなかった案にある次の non-goal と同じ理由なので、足さずに閉じる。"
		: "不採用にした。理由は次の non-goal として設計で採らなかった案に残す。";
	return `${lead}\n\n- ${line}\n`;
}

/**
 * Builds the conversation tool `proposal`, with which a registered user answers the improvement proposals of the
 * channel's repo:
 *
 * - `adopt` adopts one, as 「採用」 on its card does ({@link adoptProposal}).
 * - `reject` rejects one with its reason, which the model writes as a non-goal line under a heading of the repo's
 *   `docs/design-decisions.md`: the proposal is recorded as `rejected`, a pull request that adds the line and
 *   closes the issue is opened ({@link DesignDecisions.addNonGoal}), and the line is commented on the issue. When
 *   the model judges the same non-goal is already there (`already_recorded`), no pull request is opened: the line
 *   is commented and the issue closed as not planned. Either way nothing else is commented on the issue
 *   afterwards, so that the comment stays its last one, which the proposer reads.
 * - `list` returns the repo's proposals with their status, and its `docs/design-decisions.md` to compare a reason
 *   with.
 *
 * Only a `proposed` proposal can be adopted; a `proposed` one, or one rejected with the card's button and waiting
 * for the reason (`rejecting`), can be rejected. Every operation reads or writes the repo, so a caller without a
 * GitHub link is refused. Register it in the turn's `ToolRegistry` for a channel bound to a repo.
 *
 * @throws {ToolError} From `run`, when the input cannot be read for its operation (the model can fix it), or the
 *   caller is not registered, the proposal is already answered, or GitHub refuses (final).
 * @feature proposal
 */
export function proposalTool(
	deps: ProposalToolDeps,
): ConversationTool<ProposalInput, ProposalOutput> {
	return {
		name: "proposal",
		description: [
			"Answer or list the improvement proposals posted for the channel's repository.",
			"list returns each proposal's issue number, title and status, and the repository's docs/design-decisions.md (its non-goals).",
			"adopt adopts a proposed one, which starts planning it.",
			"reject rejects one with its reason: compare the reason with the non-goals from list, then pass the `##` heading to add it under (an existing one that fits, or a new one) and the reason as one line `**〜しない。** 理由`, in the language of the existing non-goals.",
			"If the same non-goal is already there, pass that line with already_recorded: true instead, and the proposal is closed without adding one.",
			"The line goes into a public repository: replace customers' names, companies and contact details with their roles (e.g. 「ある顧客」「営業担当」).",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"adopt: adopt a proposal; reject: reject it with its reason; list: the proposals and the non-goals.",
				},
				issue: {
					type: "integer",
					description:
						"For adopt and reject: the issue number of the proposal, as list returns it.",
				},
				heading: {
					type: "string",
					description:
						"For reject: the text of the `##` heading of docs/design-decisions.md to add line under, without `##`. Not needed with already_recorded.",
				},
				line: {
					type: "string",
					description: `For reject: one line \`**〜しない。** 理由\`, at most ${MAX_NON_GOAL_LINE_LENGTH} characters, with customers' names and contact details replaced by their roles.`,
				},
				already_recorded: {
					type: "boolean",
					description:
						"For reject: true when docs/design-decisions.md already has the same non-goal; pass that line as line.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const operation = OPERATIONS.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					proposalToolWords(locale).operationInvalid(
						String(JSON.stringify(input.operation)),
					),
				);
			}
			const actor = await checkRegistered(deps.users, context.user, locale);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			switch (operation) {
				case "list":
					return listProposals(deps, locale);
				case "adopt":
					return adopt(deps, input, context);
				case "reject":
					return reject(deps, input, actor.user.githubLogin, locale);
			}
		},
	};
}

async function listProposals(
	deps: ProposalToolDeps,
	locale: Locale,
): Promise<ListProposalsOutput> {
	const proposals = await deps.store.listForRepo(deps.repo, LISTED_PROPOSALS);
	const decisions = new DesignDecisions({
		github: deps.github,
		locale: () => locale,
	});
	const [issues, text] = await Promise.all([
		Promise.allSettled(
			proposals.map((proposal) =>
				deps.github.getIssue({
					repo: proposal.repo,
					issue: proposal.issueNumber,
				}),
			),
		),
		decisions.read(deps.repo),
	]);
	const listed = proposals.map((proposal, index): ListedProposal => {
		const issue = issues[index];
		if (issue.status === "rejected") {
			console.warn(
				`could not read the issue of the proposal ${proposal.repo}#${proposal.issueNumber}`,
				issue.reason,
			);
		}
		const read = issue.status === "fulfilled" ? issue.value : null;
		return {
			issue: proposal.issueNumber,
			title: read?.title ?? null,
			url: read?.url ?? null,
			status: proposal.status,
			decided_by: proposal.decidedBy,
			proposed_at: new Date(proposal.createdAt).toISOString(),
		};
	});
	const truncated = text !== null && text.length > MAX_DESIGN_DECISIONS_LENGTH;
	return {
		repo: deps.repo,
		proposals: listed,
		design_decisions: truncated
			? text.slice(0, MAX_DESIGN_DECISIONS_LENGTH)
			: text,
		design_decisions_truncated: truncated,
	};
}

async function adopt(
	deps: ProposalToolDeps,
	input: ProposalInput,
	context: ToolContext,
): Promise<AnswerProposalOutput> {
	const { locale } = context;
	const words = proposalToolWords(locale);
	const issueNumber = requireIssue(input.issue, locale);
	// Looked up first, as the desk's refusal of an unknown proposal does not name the repo it looked in, and a
	// wrong number is for the model to fix.
	if ((await deps.store.find(deps.repo, issueNumber)) === null) {
		throw new ToolError(words.notFound(deps.repo, issueNumber));
	}
	const desk: ProposalDeskDeps = {
		store: deps.store,
		github: deps.github,
		users: deps.users,
	};
	const outcome = await adoptProposal(
		desk,
		{ repo: deps.repo, issueNumber, user: context.user },
		locale,
	);
	switch (outcome.kind) {
		case "answered":
			return {
				reply: words.adopted(
					outcome.proposal.repo,
					outcome.proposal.issueNumber,
				),
			};
		case "refused":
			throw new ToolError(outcome.reason, { final: true });
		case "closed":
			throw closedError(outcome.proposal, locale);
		case "failed":
			throw new ToolError(words.adoptFailed(outcome.reason), { final: true });
	}
}

async function reject(
	deps: ProposalToolDeps,
	input: ProposalInput,
	login: string,
	locale: Locale,
): Promise<AnswerProposalOutput> {
	const words = proposalToolWords(locale);
	const issueNumber = requireIssue(input.issue, locale);
	const line = requireLine(input.line, locale);
	const alreadyRecorded = input.already_recorded === true;
	const heading = typeof input.heading === "string" ? input.heading : "";
	if (!alreadyRecorded && heading.trim() === "") {
		throw new ToolError(words.headingMissing);
	}

	const current = await deps.store.find(deps.repo, issueNumber);
	if (current === null) {
		throw new ToolError(words.notFound(deps.repo, issueNumber));
	}
	if (current.status !== "proposed" && current.status !== "rejecting") {
		throw closedError(current, locale);
	}
	const from: RejectableStatus = current.status;
	const proposal = await deps.store.reject({
		repo: current.repo,
		issueNumber,
		from,
		decidedBy: login,
	});
	if (proposal === null) {
		const now = await deps.store.find(current.repo, issueNumber);
		if (now === null) {
			throw new ToolError(words.notFound(deps.repo, issueNumber));
		}
		throw closedError(now, locale);
	}

	const { repo } = proposal;
	const comment = rejectionComment(line, alreadyRecorded);
	if (alreadyRecorded) {
		try {
			await deps.github.closeIssue({
				repo,
				issue: issueNumber,
				reason: "not_planned",
			});
		} catch (error) {
			await deps.store.unreject({ repo, issueNumber, to: from });
			throw error;
		}
		// The issue is closed, so the rejection stands even if the comment fails; a person is asked to comment.
		try {
			await deps.github.commentOnIssue({
				repo,
				issue: issueNumber,
				body: comment,
			});
		} catch (error) {
			if (!(error instanceof GitHubError)) {
				throw error;
			}
			console.error(
				`commenting the rejection on the proposal ${repo}#${issueNumber} failed after closing it`,
				error,
			);
			return {
				reply: words.rejectedAsRecordedCommentFailed(
					repo,
					issueNumber,
					error.inLocale(locale).reason,
				),
			};
		}
		return { reply: words.rejectedAsRecorded(repo, issueNumber) };
	}

	let url: string;
	try {
		url = await new DesignDecisions({
			github: deps.github,
			locale: () => locale,
		}).addNonGoal({ repo, heading, line, issueNumber });
	} catch (error) {
		await deps.store.unreject({ repo, issueNumber, to: from });
		if (error instanceof NonGoalError) {
			throw new ToolError(error.message, { cause: error });
		}
		throw error;
	}
	// The pull request is out, so the rejection stands even if the comment fails; retrying would hit the pull request
	// already open. A person is asked to comment instead.
	try {
		await deps.github.commentOnIssue({
			repo,
			issue: issueNumber,
			body: comment,
		});
	} catch (error) {
		if (!(error instanceof GitHubError)) {
			throw error;
		}
		console.error(
			`commenting the rejection on the proposal ${repo}#${issueNumber} failed after opening ${url}`,
			error,
		);
		return {
			reply: words.rejectedCommentFailed(
				repo,
				issueNumber,
				url,
				error.inLocale(locale).reason,
			),
			pull_request_url: url,
		};
	}
	return {
		reply: words.rejected(repo, issueNumber, url),
		pull_request_url: url,
	};
}

/**
 * The {@link ToolError} for a proposal that is no longer open to the operation: final, as it was answered or
 * expired. A `proposed` one only gets here when an answer given meanwhile was taken back, so calling again may
 * succeed.
 */
function closedError(proposal: ProposalRecord, locale: Locale): ToolError {
	if (proposal.status === "proposed") {
		return new ToolError(proposalToolWords(locale).changedMeanwhile);
	}
	return new ToolError(proposalWords(locale).closed[proposal.status], {
		final: true,
	});
}

function requireIssue(value: unknown, locale: Locale): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
		throw new ToolError(
			proposalToolWords(locale).issueInvalid(String(JSON.stringify(value))),
		);
	}
	return value;
}

/**
 * Returns the non-goal line without its surrounding blanks or leading `- `, or throws a {@link ToolError} if it is
 * not one line of the form `**statement** reason` within {@link MAX_NON_GOAL_LINE_LENGTH}. Checked before anything
 * is recorded, also for `already_recorded`, which opens no pull request to check it.
 */
function requireLine(value: unknown, locale: Locale): string {
	const words = proposalToolWords(locale);
	const line =
		typeof value === "string" ? value.trim().replace(/^-\s+/, "") : "";
	if (line === "") {
		throw new ToolError(words.lineMissing);
	}
	if (/[\r\n]/.test(line)) {
		throw new ToolError(words.lineNotOneLine);
	}
	if (!/^\*\*([^*]*[^*\s][^*]*)\*\*\s*\S/.test(line)) {
		throw new ToolError(words.lineForm);
	}
	if (line.length > MAX_NON_GOAL_LINE_LENGTH) {
		throw new ToolError(words.lineTooLong(MAX_NON_GOAL_LINE_LENGTH));
	}
	return line;
}
