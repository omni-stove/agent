import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	parseProposalAction,
	proposalCard,
	type ProposalCardView,
	proposalSummary,
} from "./card";
import {
	adoptProposal,
	type ProposalDeskDeps,
	rejectProposal,
} from "./desk";
import { proposalWords } from "./messages";
import type { ProposalRecord } from "./store";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleProposalAction} uses: a question card's, and the
 * thread's `subscribe`. Pass the event from `chat.onAction` as is.
 */
export interface ProposalActionEvent extends QuestionActionEvent {
	thread: QuestionActionEvent["thread"] & { subscribe(): Promise<unknown> };
}

/**
 * Handles a button press on a proposal card, writing only to D1 (and, to adopt, the `planning` label on GitHub). No
 * model is involved.
 *
 * - 「採用」 adopts it ({@link adoptProposal}) and redraws the card with who adopted it.
 * - 「不採用」 marks it `rejecting` ({@link rejectProposal}), redraws the card, and, when the press comes from the
 *   card's own thread, subscribes that thread and asks the presser there for the reason, so that their reply reaches
 *   the conversation without a mention. Elsewhere (a platform that hands the press to the channel rather than to the
 *   card's thread) only the card asks: subscribing the channel would make every post in it a turn.
 * - A presser without a GitHub link, a proposal that is not recorded, one already answered or expired, and a
 *   label GitHub refused are told only to the presser. An answered or expired one's card is redrawn as it stands.
 *
 * The card is redrawn from its parent issue's title and body; when the issue cannot be read, the card is left as it
 * is (a press on it is then answered as already answered).
 *
 * @param deps Where proposals are recorded, GitHub, and the registrations the presser's GitHub login is read from.
 * @param locale The channel's language, which the card and what is told are in.
 * @returns `false` if the action is not a proposal card's button, so the caller can route it elsewhere.
 */
export async function handleProposalAction(
	event: ProposalActionEvent,
	deps: ProposalDeskDeps,
	locale: Locale,
): Promise<boolean> {
	const payload = parseProposalAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const platform = parsePlatform(event.adapter.name);
	if (platform === null) {
		return false;
	}
	const words = proposalWords(locale);
	const user: ChatUser = { platform, userId: event.user.userId };
	const tell = (message: string) =>
		event.thread.postEphemeral(user.userId, message, {
			fallbackToDM: false,
		});
	const input = { repo: payload.repo, issueNumber: payload.issue, user };
	const outcome =
		payload.kind === "adopt"
			? await adoptProposal(deps, input, locale)
			: await rejectProposal(deps, input, locale);
	switch (outcome.kind) {
		case "refused":
			await tell(outcome.reason);
			return true;
		case "failed":
			await tell(words.adoptFailed(outcome.reason));
			return true;
		case "closed": {
			await redraw(event, deps, outcome.proposal, locale);
			const { status } = outcome.proposal;
			if (status !== "proposed") {
				await tell(words.closed[status]);
			}
			return true;
		}
		case "answered":
			await redraw(event, deps, outcome.proposal, locale);
			if (outcome.proposal.status === "rejecting") {
				await askReason(event, outcome.proposal, user, locale);
			}
			return true;
	}
}

/**
 * Subscribes the card's thread and asks `user` there for the reason of the rejection, if the press came from that
 * thread.
 */
async function askReason(
	event: ProposalActionEvent,
	proposal: ProposalRecord,
	user: ChatUser,
	locale: Locale,
): Promise<void> {
	if (event.threadId !== proposal.threadId) {
		console.info(
			`the rejection of ${proposal.repo}#${proposal.issueNumber} was pressed in ${event.threadId}, not in its card's thread ${proposal.threadId}; only the card asks for the reason`,
		);
		return;
	}
	await event.thread.subscribe();
	await event.thread.post(proposalWords(locale).askReason(mention(user)));
}

/** Redraws the pressed card from `proposal` and its parent issue; a failure is logged, as the answer stands. */
async function redraw(
	event: ProposalActionEvent,
	deps: ProposalDeskDeps,
	proposal: ProposalRecord,
	locale: Locale,
): Promise<void> {
	try {
		const issue = await deps.github.getIssue({
			repo: proposal.repo,
			issue: proposal.issueNumber,
		});
		const view: ProposalCardView = {
			repo: proposal.repo,
			issueNumber: proposal.issueNumber,
			url: issue.url,
			title: issue.title,
			summary: proposalSummary(issue.body),
			status: proposal.status,
			decidedBy: proposal.decidedBy,
		};
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			proposalCard(view, locale),
		);
	} catch (error) {
		console.warn(
			`could not redraw the proposal card ${event.messageId} of ${proposal.repo}#${proposal.issueNumber} in ${event.threadId}`,
			error,
		);
	}
}
