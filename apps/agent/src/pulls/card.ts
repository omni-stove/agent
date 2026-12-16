import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardLink,
	CardText,
} from "chat";
import { chatPlatform } from "../chat/platforms";
import type { Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type {
	ChatUser,
	OpenPullRequest,
	Platform,
	PullRequestsPost,
	RepoName,
} from "../types";
import { type JstMoment, pullsWords } from "./messages";
import { byUrgency, canRefix } from "./status";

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

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof CardLink>
	| ReturnType<typeof Actions>;

/** The chat users to mention for GitHub logins, keyed by the lowercased login. */
type Mentions = Record<string, ChatUser[]>;

// Slack allows 25 elements in an actions block; a row of more buttons than this is no longer readable anyway.
const MAX_BUTTONS = 5;

/**
 * Builds the card that lists a repo's open pull requests, most urgent first: each one's title as a link to it, then
 * 「修正をやり直す: <title>」 for each stuck one the App can push to (up to five). The card is a snapshot and is not
 * redrawn; a press is answered in the thread. Posted for `list_pull_requests` and by `postOpenPullRequests`.
 *
 * @param locale The language of the card's own words: the thread's, or the channel's for a channel post.
 * @feature list_pull_requests
 */
export function pullRequestsCard(
	post: PullRequestsPost,
	locale: Locale,
): CardElement {
	const words = pullsWords(locale);
	if (post.pulls.length === 0) {
		return Card({
			children: [CardText(words.noOpen(post.repo))],
		}) as CardElement;
	}
	const sorted = byUrgency(post.pulls);
	const children: CardPart[] = sorted.map(pullLink);
	const left = post.totalCount - post.pulls.length;
	if (left > 0) {
		children.push(CardText(words.omitted(left)));
	}
	children.push(
		...refixParts(sorted.filter(canRefix).slice(0, MAX_BUTTONS), (pull) =>
			refixLabel(pull, locale),
		),
	);
	return Card({ children }) as CardElement;
}

// Slack's adapter does not escape a link's label, where `>` ends the link, and entities would show on the others.
function pullLink(pull: OpenPullRequest) {
	return CardLink({
		label: pull.title.replaceAll("<", "＜").replaceAll(">", "＞"),
		url: pull.url,
	});
}

/**
 * What {@link mergedPullRequestsCard} shows: how many pull requests `repo` merged from `since` until `until` (Unix
 * epoch milliseconds), and `gist`, what they changed (`null` when it could not be made).
 */
export interface MergedPullRequestsPost {
	repo: RepoName;
	period: "daily" | "weekly";
	since: number;
	until: number;
	totalCount: number;
	gist: string | null;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Builds the card summing up what was merged into a repo in a window: the count as a link to GitHub's list of the
 * pull requests merged in it, the window in JST (weekly only), and the gist. The repo is not named, as the channel
 * is bound to it. Posted by `postMergedPullRequests`.
 *
 * @param locale The channel's language, which the card's own words are in.
 */
export function mergedPullRequestsCard(
	post: MergedPullRequestsPost,
	locale: Locale,
): CardElement {
	const words = pullsWords(locale);
	// Each pull request is not listed: a day's worth already buries the channel, and the list is one link away.
	const query = `is:pr is:merged merged:${searchTime(post.since)}..${searchTime(post.until - 1000)}`;
	const list = `https://github.com/${post.repo}/pulls?q=${encodeURIComponent(query)}`;
	return Card({
		children: [
			CardLink({
				label: words.mergedLink(post.period, post.totalCount),
				url: list,
			}),
			...(post.period === "weekly"
				? [
						CardText(
							words.range(
								words.moment(jstMoment(post.since)),
								words.moment(jstMoment(post.until)),
							),
						),
					]
				: []),
			CardText(post.gist ?? words.noGist),
		],
	}) as CardElement;
}

// GitHub's search takes ISO 8601 without milliseconds, and its range includes both ends; `until` starts the next
// window, so the link ends a second before it.
function searchTime(at: number): string {
	return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// Workers run in UTC, so the JST fields are read from a shifted instant's UTC fields.
function jstMoment(at: number): JstMoment {
	const jst = new Date(at + JST_OFFSET_MS);
	return {
		month: jst.getUTCMonth() + 1,
		day: jst.getUTCDate(),
		weekday: jst.getUTCDay(),
		hour: jst.getUTCHours(),
		minutes: String(jst.getUTCMinutes()).padStart(2, "0"),
	};
}

/**
 * Builds the card telling a bound channel that `pull` was left for a person, for a PR no thread follows (one
 * opened by hand, for example): one line mentioning its author when their GitHub account is linked to a chat user,
 * otherwise its reviewers and assignees whose account is (the others are left out), saying that CI Gate's autofix
 * failed when CI Gate commented so after the head commit and that it conflicts with its base otherwise, and ending
 * with the PR's title as a link to it, then 「修正をやり直す」 when the App can push to it. Posted by
 * `notifyStalledPullRequest`; a press is handled as on {@link pullRequestsCard}.
 *
 * @param mentions The registered chat users of each GitHub login, keyed by the lowercased login.
 * @param platform The channel's platform, whose markup the link is written in.
 * @param locale The channel's language, which the card's own words are in.
 */
export function stalledPullRequestCard(
	pull: OpenPullRequest,
	mentions: Mentions,
	platform: Platform,
	locale: Locale,
): CardElement {
	const words = pullsWords(locale);
	// An `@login` of an unlinked account notifies no one in chat, and an author the agent itself is never linked.
	const linked = (logins: readonly string[]) => [
		...new Set(
			logins.flatMap((login) =>
				(mentions[login.toLowerCase()] ?? []).map(mention),
			),
		),
	];
	const author = linked(pull.author === null ? [] : [pull.author]);
	const to =
		author.length > 0 ? author : linked([...pull.reviewers, ...pull.assignees]);
	// The link sits in the mention's line, not in a CardLink of its own: the card is posted at the top level of the
	// channel for every stall, and each block is another line that pushes the conversation up.
	const link = inlinePullLink(pull, platform);
	const line =
		pull.stalled !== null && pull.stalled.at >= pull.headCommittedAt
			? words.autofixFailed(link)
			: words.conflicting(link);
	return Card({
		children: [
			CardText(to.length === 0 ? line : `${to.join(" ")} ${line}`),
			...refixParts(canRefix(pull) ? [pull] : [], () => words.refix),
		],
	}) as CardElement;
}

// Brackets are replaced as well as angle brackets: `]` ends a Markdown link's label on Discord and Teams.
function inlinePullLink(pull: OpenPullRequest, platform: Platform): string {
	const label = pull.title
		.replaceAll("<", "＜")
		.replaceAll(">", "＞")
		.replaceAll("[", "［")
		.replaceAll("]", "］");
	return (
		chatPlatform(platform)?.cardLink(label, pull.url) ?? `${label} ${pull.url}`
	);
}

function refixParts(
	refixable: readonly OpenPullRequest[],
	label: (pull: OpenPullRequest) => string,
): CardPart[] {
	if (refixable.length === 0) {
		return [];
	}
	return [
		Actions(
			refixable.map((pull) => {
				const payload: RefixActionPayload = {
					repo: pull.repo,
					pull: pull.number,
				};
				return Button({
					id: `${REFIX_ACTION_PREFIX}${pull.number}`,
					label: label(pull),
					value: JSON.stringify(payload),
					style: "primary",
				});
			}),
		),
	];
}

// Slack refuses a button label over 75 characters.
const MAX_BUTTON_TITLE = 30;

function refixLabel(pull: OpenPullRequest, locale: Locale): string {
	const title = [...pull.title];
	const shown =
		title.length > MAX_BUTTON_TITLE
			? `${title.slice(0, MAX_BUTTON_TITLE).join("")}…`
			: pull.title;
	return pullsWords(locale).refixTitled(shown);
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
