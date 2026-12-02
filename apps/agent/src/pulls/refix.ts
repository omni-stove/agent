import type { ChatChannel } from "../channels/resolver";
import { repoForChannel } from "../channels/resolver";
import { refixRequest } from "../decisions/github-asks";
import { GitHubError } from "../github/errors";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type {
	ChannelResolver,
	ChatUser,
	GitHubOperations,
	OpenPullRequest,
	UserRegistry,
} from "../types";
import { checkRegistered } from "../users/access";
import type { RefixActionPayload } from "./card";
import { CONDITION_LABELS, conditionOf, isStuck } from "./status";

/**
 * What pressing 「修正をやり直す」 came to.
 *
 * - `unregistered`: the presser is not registered.
 * - `rejected`: the press does not fit (another repo's PR, a PR closed or no longer stuck, a fork, a fix already
 *   under way) or the PR could not be read; `reason` is for the presser alone.
 * - `started`: `fix-request.yml` was asked to fix `pull`.
 * - `failed`: GitHub refused the request (the repo may lack `fix-request.yml`); `reason` is for the thread.
 */
export type RefixOutcome =
	| { kind: "unregistered" }
	| { kind: "rejected"; reason: string }
	| { kind: "started"; pull: OpenPullRequest }
	| { kind: "failed"; reason: string };

/**
 * Runs the fix of a stuck pull request again, when 「修正をやり直す」 on the card of `list_pull_requests` is
 * pressed: asks `fix-request.yml` to fix it ({@link refixRequest}), as a `stuck-pr` decision's 「修正をやり直す」
 * does, which resolves the conflicts with the base and fixes CI and the review comments.
 *
 * The PR is read again first, since the card is a snapshot: it must be in the repo the channel is bound to, open,
 * on a branch of that repo, and still stuck. A PR whose fix is already queued or running is refused, so that
 * pressing twice runs it once. Only registered users may press it.
 *
 * Pass it as `refix` to `ChatIngress`, which hands it to `handleRefixAction`.
 *
 * @param channel The channel the card is in, from the pressed message's thread.
 * @param locale The language of the reasons.
 * @throws If the user registry fails.
 */
export async function refixPullRequest(
	deps: {
		github: GitHubOperations;
		users: UserRegistry;
		channels: ChannelResolver;
	},
	input: { payload: RefixActionPayload; user: ChatUser; channel: ChatChannel },
	locale: Locale = DEFAULT_LOCALE,
): Promise<RefixOutcome> {
	const { payload } = input;
	if (!(await checkRegistered(deps.users, input.user, locale)).ok) {
		return { kind: "unregistered" };
	}
	const bound = repoForChannel(deps.channels, input.channel, locale);
	if (!bound.ok) {
		return { kind: "rejected", reason: bound.reason };
	}
	if (bound.repo.toLowerCase() !== payload.repo.toLowerCase()) {
		return {
			kind: "rejected",
			reason: `${payload.repo}#${payload.pull} はこのチャンネルの repo（${bound.repo}）の PR ではないため、やり直せません`,
		};
	}
	const name = `PR #${payload.pull}`;
	let pull: OpenPullRequest | null;
	try {
		pull = await deps.github.getOpenPullRequest({
			repo: bound.repo,
			pull: payload.pull,
		});
	} catch (error) {
		if (error instanceof GitHubError) {
			return { kind: "rejected", reason: error.reason };
		}
		throw error;
	}
	if (pull === null) {
		return { kind: "rejected", reason: `${name} はもう閉じています` };
	}
	if (pull.crossRepository) {
		return {
			kind: "rejected",
			reason: `${name} のブランチは fork にあり、agent からは直せません`,
		};
	}
	const condition = conditionOf(pull);
	if (condition === "refixing") {
		return {
			kind: "rejected",
			reason: `${name} はもう修正をやり直しています。終わるまで待ってください`,
		};
	}
	if (!isStuck(condition)) {
		return {
			kind: "rejected",
			reason: `${name} は今は止まっていません（${CONDITION_LABELS[condition]}）`,
		};
	}
	try {
		await deps.github.requestFix({
			repo: bound.repo,
			pull: payload.pull,
			request: refixRequest(null),
		});
	} catch (error) {
		if (error instanceof GitHubError) {
			return { kind: "failed", reason: error.reason };
		}
		throw error;
	}
	return { kind: "started", pull };
}
