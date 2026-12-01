import { Actions, Button, Card, type CardElement, CardText } from "chat";
import { mention } from "../questions/card";
import type { ChatUser, PullRequestsPost, RepoName } from "../types";
import { byUrgency, CONDITION_LABELS, canRefix, conditionOf } from "./status";

/**
 * The prefix of 「修正をやり直す」's action IDs, followed by the PR number so that each is unique within the card,
 * as Slack requires.
 */
export const REFIX_ACTION_PREFIX = "pulls:refix:";

/** What 「修正をやり直す」 carries in its value as JSON: the pull request to run CI Gate's autofix on again. */
export interface RefixActionPayload {
	repo: RepoName;
	pull: number;
}

type CardPart = ReturnType<typeof CardText> | ReturnType<typeof Actions>;

// Slack allows 25 elements in an actions block; a row of more buttons than this is no longer readable anyway.
const MAX_BUTTONS = 5;

/**
 * Builds the card that lists a repo's open pull requests, most urgent first: one line each with where it stands,
 * its number, title, author and link, and who is assigned to it and asked to review it (mentioned when `mentions`
 * has them), then 「#12 の修正をやり直す」 for each stuck one the App can push to (up to
 * five). The card is a snapshot and is not redrawn; a press is answered in the thread.
 *
 * Links are bare URLs, which Slack turns into links inside a card's text.
 */
export function pullRequestsCard(post: PullRequestsPost): CardElement {
	const title = `${post.repo} の open な PR（${post.totalCount} 件）`;
	if (post.pulls.length === 0) {
		return Card({
			title,
			children: [CardText("open な PR はありません")],
		}) as CardElement;
	}
	const sorted = byUrgency(post.pulls);
	const lines = sorted.map((pull) => {
		const author = pull.author === null ? "" : `（${pull.author}）`;
		const roles = [
			...(pull.assignees.length === 0
				? []
				: [`担当: ${people(pull.assignees, post.mentions)}`]),
			...(pull.reviewers.length === 0
				? []
				: [`レビュー: ${people(pull.reviewers, post.mentions)}`]),
		];
		return [
			CONDITION_LABELS[conditionOf(pull)],
			`#${pull.number} ${pull.title}${author} ${pull.url}`,
			...(roles.length === 0 ? [] : [roles.join("　")]),
		].join("\n");
	});
	const children: CardPart[] = lines.map((line) => CardText(line));
	const left = post.totalCount - post.pulls.length;
	if (left > 0) {
		children.push(CardText(`ほか ${left} 件は更新が古いため省きました`));
	}
	const refixable = sorted.filter(canRefix).slice(0, MAX_BUTTONS);
	if (refixable.length > 0) {
		children.push(
			CardText(
				"「修正をやり直す」を押すと、自動修正（コンフリクトの解消を含む）を走らせ直します",
			),
			Actions(
				refixable.map((pull) => {
					const payload: RefixActionPayload = {
						repo: pull.repo,
						pull: pull.number,
					};
					return Button({
						id: `${REFIX_ACTION_PREFIX}${pull.number}`,
						label: `#${pull.number} の修正をやり直す`,
						value: JSON.stringify(payload),
						style: "primary",
					});
				}),
			),
		);
	}
	return Card({ title, children }) as CardElement;
}

// `@login` rather than the bare login, so that a reader can tell it is a GitHub account and not a chat user.
function people(
	logins: readonly string[],
	mentions: PullRequestsPost["mentions"],
): string {
	return logins
		.map((login) => {
			const users: ChatUser[] = mentions?.[login.toLowerCase()] ?? [];
			return users.length === 0 ? `@${login}` : users.map(mention).join(" ");
		})
		.join(" ");
}

/**
 * Reads the payload of 「修正をやり直す」.
 *
 * @returns The payload, or `null` if the action is not 「修正をやり直す」 or its value is malformed (a forged
 *   request).
 */
export function parseRefixAction(
	actionId: string,
	value: string | undefined,
): RefixActionPayload | null {
	if (!actionId.startsWith(REFIX_ACTION_PREFIX) || value === undefined) {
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
	const { repo, pull } = parsed as Record<string, unknown>;
	if (
		typeof repo !== "string" ||
		!/^[\w.-]+\/[\w.-]+$/.test(repo) ||
		typeof pull !== "number" ||
		!Number.isSafeInteger(pull) ||
		pull < 1
	) {
		return null;
	}
	return { repo: repo as RepoName, pull };
}
