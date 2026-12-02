import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardLink,
	CardText,
} from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type {
	ChatUser,
	OpenPullRequest,
	PullRequestsPost,
	RepoName,
} from "../types";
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
 */
export function pullRequestsCard(
	post: PullRequestsPost,
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	if (post.pulls.length === 0) {
		return Card({
			children: [CardText(`${post.repo} に open な PR はありません`)],
		}) as CardElement;
	}
	const sorted = byUrgency(post.pulls);
	const children: CardPart[] = sorted.map(pullLink);
	const left = post.totalCount - post.pulls.length;
	if (left > 0) {
		children.push(CardText(`ほか ${left} 件は更新が古いため省きました`));
	}
	children.push(
		...refixParts(sorted.filter(canRefix).slice(0, MAX_BUTTONS), refixLabel),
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
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/**
 * Builds the card summing up what was merged into a repo in a window: the window in JST (weekly only), the gist, and
 * a link to GitHub's list of the pull requests merged in it. Posted by `postMergedPullRequests`.
 *
 * @param locale The channel's language, which the card's own words are in.
 */
export function mergedPullRequestsCard(
	post: MergedPullRequestsPost,
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	const label = post.period === "weekly" ? "今週の merge" : "前回からの merge";
	// Each pull request is not listed: a day's worth already buries the channel, and the list is one link away.
	const query = `is:pr is:merged merged:${searchTime(post.since)}..${searchTime(post.until - 1000)}`;
	const list = `https://github.com/${post.repo}/pulls?q=${encodeURIComponent(query)}`;
	return Card({
		title: `${post.repo} の${label}（${post.totalCount} 件）`,
		children: [
			...(post.period === "weekly"
				? [CardText(`${jstLabel(post.since)} 〜 ${jstLabel(post.until)}`)]
				: []),
			CardText(post.gist ?? "内容の要約は作れませんでした"),
			CardLink({ label: "一覧", url: list }),
		],
	}) as CardElement;
}

// GitHub's search takes ISO 8601 without milliseconds, and its range includes both ends; `until` starts the next
// window, so the link ends a second before it.
function searchTime(at: number): string {
	return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// Workers run in UTC, so the JST fields are read from a shifted instant's UTC fields.
function jstLabel(at: number): string {
	const jst = new Date(at + JST_OFFSET_MS);
	const minutes = String(jst.getUTCMinutes()).padStart(2, "0");
	return `${jst.getUTCMonth() + 1}/${jst.getUTCDate()}（${WEEKDAYS[jst.getUTCDay()]}）${jst.getUTCHours()}:${minutes}`;
}

/**
 * Builds the card telling a bound channel that CI Gate left `pull` for a person, for a PR no thread follows (one
 * opened by hand, for example): a line mentioning its author and assignees (registered ones as chat mentions,
 * others as `@login`), then the PR's title as a link to it, with 「修正をやり直す」 when the App can push to it.
 * Posted by `notifyStalledPullRequest`; a press is handled as on {@link pullRequestsCard}.
 *
 * @param mentions The registered chat users of each GitHub login, keyed by the lowercased login.
 * @param locale The channel's language, which the card's own words are in.
 */
export function stalledPullRequestCard(
	pull: OpenPullRequest,
	mentions: Mentions,
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	const owners: string[] = [];
	for (const login of [
		...(pull.author === null ? [] : [pull.author]),
		...pull.assignees,
	]) {
		// GitHub logins are case-insensitive.
		if (!owners.some((owner) => owner.toLowerCase() === login.toLowerCase())) {
			owners.push(login);
		}
	}
	const failed = "自動修正では直せませんでした。";
	return Card({
		children: [
			CardText(
				owners.length === 0 ? failed : `${people(owners, mentions)} ${failed}`,
			),
			pullLink(pull),
			...refixParts(canRefix(pull) ? [pull] : [], () => "修正をやり直す"),
		],
	}) as CardElement;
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

function refixLabel(pull: OpenPullRequest): string {
	const title = [...pull.title];
	const shown =
		title.length > MAX_BUTTON_TITLE
			? `${title.slice(0, MAX_BUTTON_TITLE).join("")}…`
			: pull.title;
	return `修正をやり直す: ${shown}`;
}

// `@login` rather than the bare login, so that a reader can tell it is a GitHub account and not a chat user.
function people(logins: readonly string[], mentions: Mentions): string {
	return logins
		.map((login) => {
			const users: ChatUser[] = mentions[login.toLowerCase()] ?? [];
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
