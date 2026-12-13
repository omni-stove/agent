import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardLink,
	CardText,
} from "chat";
import type { Locale } from "../i18n/locale";
import type { RepoName } from "../types";
import { proposalWords } from "./messages";
import { PROPOSAL_EXPIRY_MS, type ProposalStatus } from "./store";

/**
 * Every action ID on a proposal card starts with this, so the action handler can tell its buttons apart from the
 * other cards' (`calendar_change:`, `pulls:refix:`, …).
 */
export const PROPOSAL_ACTION_PREFIX = "proposal:";

/**
 * What a proposal card's button asks for, carried in the button's value as JSON: `adopt` (「採用」) or `reject`
 * (「不採用」) the proposal whose parent issue is `repo`#`issue`.
 */
export interface ProposalActionPayload {
	kind: "adopt" | "reject";
	repo: RepoName;
	issue: number;
}

/** What a proposal card shows. */
export interface ProposalCardView {
	repo: RepoName;
	issueNumber: number;
	/** The parent issue's URL. */
	url: string;
	title: string;
	/** A few lines of the proposal, as {@link proposalSummary} cuts them. */
	summary: string;
	status: ProposalStatus;
	/** The GitHub login of who answered it; `null` while proposed and once expired. */
	decidedBy: string | null;
}

// Long enough for the gist of a proposal, short enough that several cards in a morning stay readable.
const SUMMARY_LENGTH = 280;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Builds a proposal's card: its title, the link to its parent issue and its summary, then, while it is `proposed`,
 * 「採用」 and 「不採用」 (anyone registered may press them), or once answered, who answered it and what follows.
 *
 * Button action IDs start with {@link PROPOSAL_ACTION_PREFIX}; the value is a {@link ProposalActionPayload} (read
 * it with {@link parseProposalAction}).
 *
 * @param locale The channel's language, which the card's own words are in.
 */
export function proposalCard(
	view: ProposalCardView,
	locale: Locale,
): CardElement {
	const words = proposalWords(locale);
	const children = [
		CardLink({
			label: words.issueLink(view.repo, view.issueNumber),
			url: view.url,
		}),
		...(view.summary === "" ? [] : [CardText(view.summary)]),
	];
	const status =
		view.status === "proposed"
			? [
					CardText(words.pending(PROPOSAL_EXPIRY_MS / DAY_MS)),
					Actions([
						button("adopt", words.adoptButton, view, "primary"),
						button("reject", words.rejectButton, view),
					]),
				]
			: [
					CardText(
						words.statuses[view.status](
							view.decidedBy === null ? "" : `@${view.decidedBy}`,
						),
					),
				];
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: view.title,
		children: [...children, ...status],
	}) as CardElement;
}

/**
 * Cuts the summary a card shows out of a proposal's Markdown body (or of its parent issue's, which starts with it):
 * the first paragraph that is not a heading, on one line, at most {@link SUMMARY_LENGTH} characters.
 */
export function proposalSummary(body: string): string {
	const paragraph =
		body
			.split(/\n\s*\n/)
			.map((part) => part.trim())
			.find(
				(part) => part !== "" && !part.startsWith("#") && part !== "---",
			) ?? "";
	// Slack reads `<…>` in a card's text as a link or a mention, which a proposal's text is not meant to be.
	const line = paragraph
		.replace(/\s+/g, " ")
		.replaceAll("<", "＜")
		.replaceAll(">", "＞");
	const characters = [...line];
	return characters.length <= SUMMARY_LENGTH
		? line
		: `${characters.slice(0, SUMMARY_LENGTH - 1).join("")}…`;
}

/**
 * Reads the payload of a proposal card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a proposal card's button or its value is malformed (a card
 *   from an older version, or a forged request).
 */
export function parseProposalAction(
	actionId: string,
	value: string | undefined,
): ProposalActionPayload | null {
	if (!actionId.startsWith(PROPOSAL_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { kind, repo, issue } = parsed as Record<string, unknown>;
	if (
		(kind !== "adopt" && kind !== "reject") ||
		typeof repo !== "string" ||
		!REPO.test(repo) ||
		typeof issue !== "number" ||
		!Number.isSafeInteger(issue) ||
		issue <= 0
	) {
		return null;
	}
	return { kind, repo: repo as RepoName, issue };
}

const REPO = /^[^/\s]+\/[^/\s]+$/;

function button(
	kind: ProposalActionPayload["kind"],
	label: string,
	view: ProposalCardView,
	style?: "primary",
) {
	const payload: ProposalActionPayload = {
		kind,
		repo: view.repo,
		issue: view.issueNumber,
	};
	return Button({
		id: `${PROPOSAL_ACTION_PREFIX}${kind}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
