import { GitHubError } from "../github/errors";
import { startPlanner } from "../github/parent-issue";
import type { Locale } from "../i18n/locale";
import type { ChatUser, GitHubOperations, UserRegistry } from "../types";
import { checkRegistered } from "../users/access";
import { proposalWords } from "./messages";
import type { ProposalRecord, ProposalStore } from "./store";

/**
 * What answering a proposal came to:
 *
 * - `answered`: it moved to `adopted` (the planner was started on its issue) or `rejecting`.
 * - `refused`: nothing changed, for `reason` (in the given language): the presser has no GitHub link, or there is
 *   no such proposal.
 * - `closed`: nothing changed, as it was already answered or expired; `proposal` is how it stands.
 * - `failed`: GitHub refused to start the planner, for `reason`; the proposal is `proposed` again.
 */
export type ProposalAnswerOutcome =
	| { kind: "answered"; proposal: ProposalRecord }
	| { kind: "refused"; reason: string }
	| { kind: "closed"; proposal: ProposalRecord }
	| { kind: "failed"; reason: string };

/** What {@link adoptProposal} and {@link rejectProposal} need. */
export interface ProposalDeskDeps {
	store: ProposalStore;
	github: GitHubOperations;
	users: UserRegistry;
}

/**
 * Adopts the proposal of `repo`#`issueNumber` for `user`: records it as `adopted` by their GitHub login, then adds
 * the `planning` label to its parent issue, which starts the planner. No model is involved. 「採用」 on the card and
 * the conversation's adopt do the same.
 *
 * The record comes first, so that two presses at once start the planner once; if GitHub refuses the label, the
 * record is taken back and the reason returned, so that it can be pressed again.
 *
 * @param locale The language of the reasons.
 * @throws If D1 fails, or the label fails for a reason other than GitHub refusing it (the record is taken back
 *   then too).
 * @feature proposal
 */
export async function adoptProposal(
	deps: ProposalDeskDeps,
	input: { repo: string; issueNumber: number; user: ChatUser },
	locale: Locale,
): Promise<ProposalAnswerOutcome> {
	const answered = await answer(deps, input, "adopted", locale);
	if (answered.kind !== "answered") {
		return answered;
	}
	const { proposal } = answered;
	try {
		await startPlanner(deps.github, {
			repo: proposal.repo,
			issue: proposal.issueNumber,
		});
	} catch (error) {
		await deps.store.unanswer({
			repo: proposal.repo,
			issueNumber: proposal.issueNumber,
			status: "adopted",
			decidedBy: proposal.decidedBy ?? "",
		});
		if (error instanceof GitHubError) {
			console.warn(
				`adopting the proposal ${proposal.repo}#${proposal.issueNumber} failed: ${error.message}`,
			);
			return {
				kind: "failed",
				reason: error.inLocale(locale).reason,
			};
		}
		throw error;
	}
	return answered;
}

/**
 * Rejects the proposal of `repo`#`issueNumber` for `user`: records it as `rejecting` by their GitHub login, to wait
 * for the reason in the card's thread. Nothing is written to GitHub. No model is involved.
 *
 * @param locale The language of the reasons.
 * @throws If D1 fails.
 * @feature proposal
 */
export function rejectProposal(
	deps: ProposalDeskDeps,
	input: { repo: string; issueNumber: number; user: ChatUser },
	locale: Locale,
): Promise<ProposalAnswerOutcome> {
	return answer(deps, input, "rejecting", locale);
}

async function answer(
	deps: ProposalDeskDeps,
	input: { repo: string; issueNumber: number; user: ChatUser },
	status: "adopted" | "rejecting",
	locale: Locale,
): Promise<ProposalAnswerOutcome> {
	const words = proposalWords(locale);
	const registered = await checkRegistered(deps.users, input.user, locale);
	if (!registered.ok) {
		return { kind: "refused", reason: registered.reason };
	}
	const proposal = await deps.store.answer({
		repo: input.repo,
		issueNumber: input.issueNumber,
		status,
		decidedBy: registered.user.githubLogin,
	});
	if (proposal !== null) {
		return { kind: "answered", proposal };
	}
	const current = await deps.store.find(input.repo, input.issueNumber);
	return current === null
		? { kind: "refused", reason: words.notFound }
		: { kind: "closed", proposal: current };
}
