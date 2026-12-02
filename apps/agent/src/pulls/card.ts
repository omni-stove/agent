import { Actions, Button, Card, type CardElement, CardText } from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type {
	ChatUser,
	OpenPullRequest,
	PullRequestsPost,
	RepoName,
} from "../types";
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
 *
 * @param locale The language of the card's own words: the thread's, or the channel's for a channel post.
 */
export function pullRequestsCard(
	post: PullRequestsPost,
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	const title = `${post.repo} の open な PR（${post.totalCount} 件）`;
	if (post.pulls.length === 0) {
		return Card({
			title,
			children: [CardText("open な PR はありません")],
		}) as CardElement;
	}
	const sorted = byUrgency(post.pulls);
	const children: CardPart[] = sorted.map((pull) =>
		CardText(pullLine(pull, post.mentions)),
	);
	const left = post.totalCount - post.pulls.length;
	if (left > 0) {
		children.push(CardText(`ほか ${left} 件は更新が古いため省きました`));
	}
	children.push(...refixParts(sorted.filter(canRefix).slice(0, MAX_BUTTONS)));
	return Card({ title, children }) as CardElement;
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
 * Builds the card summing up what was merged into a repo in a window: the window in JST, the gist, and a link to
 * GitHub's list of the pull requests merged in it. Posted by `postMergedPullRequests`.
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
			CardText(`${jstLabel(post.since)} 〜 ${jstLabel(post.until)}`),
			CardText(post.gist ?? "内容の要約は作れませんでした"),
			CardText(`一覧: ${list}`),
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
 * others as `@login`), then the PR as {@link pullRequestsCard} shows it, with 「修正をやり直す」 when the App can
 * push to it. Posted by `notifyStalledPullRequest`; a press is handled as on {@link pullRequestsCard}.
 *
 * @param mentions The registered chat users of each GitHub login, keyed by the lowercased login.
 * @param locale The channel's language, which the card's own words are in.
 */
export function stalledPullRequestCard(
	pull: OpenPullRequest,
	mentions: PullRequestsPost["mentions"],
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
	const lead =
		owners.length === 0
			? "自動修正では直せませんでした。手で直してください。"
			: `${people(owners, mentions)} 自動修正では直せませんでした。手で直してください。`;
	return Card({
		title: `${pull.repo} の PR #${pull.number} が止まっています`,
		children: [
			CardText(lead),
			CardText(pullLine(pull, mentions)),
			...refixParts(canRefix(pull) ? [pull] : []),
		],
	}) as CardElement;
}

function pullLine(
	pull: OpenPullRequest,
	mentions: PullRequestsPost["mentions"],
): string {
	const author = pull.author === null ? "" : `（${pull.author}）`;
	const roles = [
		...(pull.assignees.length === 0
			? []
			: [`担当: ${people(pull.assignees, mentions)}`]),
		...(pull.reviewers.length === 0
			? []
			: [`レビュー: ${people(pull.reviewers, mentions)}`]),
	];
	return [
		CONDITION_LABELS[conditionOf(pull)],
		`#${pull.number} ${pull.title}${author} ${pull.url}`,
		...(roles.length === 0 ? [] : [roles.join("　")]),
	].join("\n");
}

function refixParts(refixable: readonly OpenPullRequest[]): CardPart[] {
	if (refixable.length === 0) {
		return [];
	}
	return [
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
	];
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
