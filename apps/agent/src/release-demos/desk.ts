import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import type {
	ChatUser,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../types";
import { checkRegistered } from "../users/access";
import { releaseDemoWords } from "./messages";
import type {
	ReleaseDemoDecision,
	ReleaseDemoRecord,
	ReleaseDemoStatus,
	ReleaseDemoStore,
} from "./store";

/** The caller workflow omni-stove/.github's `install.sh --release-demo` writes, which the agent dispatches. */
export const RELEASE_DEMO_WORKFLOW = "release-demo.yml";

/**
 * What answering a draft came to:
 *
 * - `answered`: it moved to the status asked for (and release-demo.yml was dispatched, when the answer needs it).
 * - `refused`: nothing changed, for `reason` (in the given language): the presser has no GitHub link, or there is no
 *   such draft.
 * - `closed`: nothing changed, as it was already answered; `demo` is how it stands.
 * - `failed`: release-demo.yml could not be dispatched, for `reason`; the draft is as it was before.
 */
export type ReleaseDemoAnswerOutcome =
	| { kind: "answered"; demo: ReleaseDemoRecord }
	| { kind: "refused"; reason: string }
	| { kind: "closed"; demo: ReleaseDemoRecord }
	| { kind: "failed"; reason: string };

/** What the answers to a draft need. */
export interface ReleaseDemoDeskDeps {
	store: ReleaseDemoStore;
	github: Pick<GitHubOperations, "dispatchWorkflow">;
	users: UserRegistry;
}

/** Who answers which draft. */
export interface ReleaseDemoAnswerInput {
	draftId: string;
	user: ChatUser;
}

/**
 * Publishes the draft for `user`: records it as `publishing` by their GitHub login, then dispatches release-demo.yml
 * with `mode: publish`, which copies the draft to its public path and reports `published` to the webhook. No model
 * is involved. 「公開する」 on the card and the conversation's publish do the same.
 *
 * Only a `drafted` draft can be published. The record comes first, so that two presses at once dispatch once; if
 * the dispatch fails, the draft is `drafted` again and the reason returned.
 *
 * @param locale The language of the reasons.
 * @throws If D1 fails, or the dispatch fails for a reason other than GitHub refusing it (the draft is `drafted`
 *   again then too).
 * @feature release_demo
 */
export function publishReleaseDemo(
	deps: ReleaseDemoDeskDeps,
	input: ReleaseDemoAnswerInput,
	locale: Locale,
): Promise<ReleaseDemoAnswerOutcome> {
	return answerAndDispatch(deps, input, locale, {
		from: ["drafted"],
		to: "publishing",
		inputs: (demo) => ({ mode: "publish", draft_id: demo.draftId }),
	});
}

/**
 * Discards the draft for `user`: records it as `discarding` by their GitHub login, then dispatches release-demo.yml
 * with `mode: discard`, which deletes the draft's files and reports `discarded`. No model is involved. 「出さない」 on
 * the card and the conversation's discard do the same.
 *
 * A `drafted` draft, or one waiting for what to change (`remaking`), can be discarded.
 *
 * @param locale The language of the reasons.
 * @throws As {@link publishReleaseDemo}.
 * @feature release_demo
 */
export function discardReleaseDemo(
	deps: ReleaseDemoDeskDeps,
	input: ReleaseDemoAnswerInput,
	locale: Locale,
): Promise<ReleaseDemoAnswerOutcome> {
	return answerAndDispatch(deps, input, locale, {
		from: ["drafted", "remaking"],
		to: "discarding",
		inputs: (demo) => ({ mode: "discard", draft_id: demo.draftId }),
	});
}

/**
 * Asks for what to change in the draft for `user`: records it as `remaking` by their GitHub login, to wait for the
 * instructions in the card's thread. Nothing is dispatched. No model is involved.
 *
 * @param locale The language of the reasons.
 * @throws If D1 fails.
 */
export function askToRemakeReleaseDemo(
	deps: ReleaseDemoDeskDeps,
	input: ReleaseDemoAnswerInput,
	locale: Locale,
): Promise<ReleaseDemoAnswerOutcome> {
	return decide(deps, input, locale, ["drafted"], "remaking");
}

/**
 * Remakes the draft for `user` with `instructions`: records it as `regenerating` by their GitHub login, then
 * dispatches release-demo.yml with `mode: draft`, the draft's id and range and the instructions, which writes a new
 * script from the old one and reports the new draft (`drafted`, naming this one as its `previous_draft_id`). The
 * conversation's remake does this, with the instructions the model read from the thread.
 *
 * A `drafted` draft, or one waiting for what to change (`remaking`), can be remade.
 *
 * @param locale The language of the reasons.
 * @throws As {@link publishReleaseDemo}.
 * @feature release_demo
 */
export function remakeReleaseDemo(
	deps: ReleaseDemoDeskDeps,
	input: ReleaseDemoAnswerInput & { instructions: string },
	locale: Locale,
): Promise<ReleaseDemoAnswerOutcome> {
	return answerAndDispatch(deps, input, locale, {
		from: ["drafted", "remaking"],
		to: "regenerating",
		inputs: (demo) => ({
			mode: "draft",
			draft_id: demo.draftId,
			instructions: input.instructions,
			base: demo.range.base,
			head: demo.range.head,
		}),
	});
}

/**
 * Dispatches release-demo.yml on `repo` with `mode: draft` for the range `base..head` (either may be empty, for the
 * workflow to take the latest release and the one before it), which reports a new draft to the webhook. Nothing is
 * recorded until it does.
 *
 * @returns `dispatched`, or the reason in `locale` it could not be (no caller workflow, or GitHub refused).
 * @throws If the dispatch fails for a reason other than GitHub refusing it.
 * @feature release_demo
 */
export async function createReleaseDemo(
	github: Pick<GitHubOperations, "dispatchWorkflow">,
	input: { repo: RepoName; base: string; head: string },
	locale: Locale,
): Promise<{ kind: "dispatched" } | { kind: "failed"; reason: string }> {
	const dispatched = await dispatch(
		github,
		input.repo,
		{ mode: "draft", base: input.base, head: input.head },
		locale,
	);
	return dispatched === null
		? { kind: "dispatched" }
		: { kind: "failed", reason: dispatched };
}

/**
 * Dispatches release-demo.yml with `mode: discard` for a draft replaced by its remake, which nobody answers any more.
 * The predecessor must already be `discarding`. A failure is logged, as nobody waits on it; the draft stays
 * `discarding`, and its files stay where they are until someone discards it by hand.
 */
export async function discardReplacedReleaseDemo(
	github: Pick<GitHubOperations, "dispatchWorkflow">,
	demo: ReleaseDemoRecord,
	locale: Locale,
): Promise<void> {
	try {
		const reason = await dispatch(
			github,
			demo.repo,
			{ mode: "discard", draft_id: demo.draftId },
			locale,
		);
		if (reason !== null) {
			console.warn(
				`discarding the replaced draft ${demo.draftId} of ${demo.repo} failed: ${reason}`,
			);
		}
	} catch (error) {
		console.error(
			`discarding the replaced draft ${demo.draftId} of ${demo.repo} failed`,
			error,
		);
	}
}

async function answerAndDispatch(
	deps: ReleaseDemoDeskDeps,
	input: ReleaseDemoAnswerInput,
	locale: Locale,
	answer: {
		from: readonly ReleaseDemoStatus[];
		to: ReleaseDemoDecision;
		inputs: (demo: ReleaseDemoRecord) => Record<string, string>;
	},
): Promise<ReleaseDemoAnswerOutcome> {
	const decided = await decide(deps, input, locale, answer.from, answer.to);
	if (decided.kind !== "answered") {
		return decided;
	}
	const { demo } = decided;
	// The status it moved from is not returned by the update, so it is taken back to drafted: remaking only waits for
	// a reply, which can be given again.
	let reason: string | null;
	try {
		reason = await dispatch(
			deps.github,
			demo.repo,
			answer.inputs(demo),
			locale,
		);
	} catch (error) {
		await deps.store.reopen(demo.draftId, answer.to);
		throw error;
	}
	if (reason !== null) {
		await deps.store.reopen(demo.draftId, answer.to);
		return { kind: "failed", reason };
	}
	return decided;
}

async function decide(
	deps: ReleaseDemoDeskDeps,
	input: ReleaseDemoAnswerInput,
	locale: Locale,
	from: readonly ReleaseDemoStatus[],
	to: ReleaseDemoDecision,
): Promise<ReleaseDemoAnswerOutcome> {
	const words = releaseDemoWords(locale);
	const registered = await checkRegistered(deps.users, input.user, locale);
	if (!registered.ok) {
		return { kind: "refused", reason: registered.reason };
	}
	const demo = await deps.store.decide({
		draftId: input.draftId,
		from,
		to,
		decidedBy: registered.user.githubLogin,
	});
	if (demo !== null) {
		return { kind: "answered", demo };
	}
	const current = await deps.store.find(input.draftId);
	return current === null
		? { kind: "refused", reason: words.notFound }
		: { kind: "closed", demo: current };
}

/**
 * Dispatches release-demo.yml on `repo` with `inputs`.
 *
 * @returns `null` once dispatched, or the reason in `locale` it was not: the repo has no caller, or GitHub refused.
 * @throws If the dispatch fails otherwise.
 */
async function dispatch(
	github: Pick<GitHubOperations, "dispatchWorkflow">,
	repo: RepoName,
	inputs: Record<string, string>,
	locale: Locale,
): Promise<string | null> {
	const words = releaseDemoWords(locale);
	try {
		const result = await github.dispatchWorkflow({
			repo,
			workflow: RELEASE_DEMO_WORKFLOW,
			inputs,
		});
		return result === "no_workflow" ? words.noWorkflow(repo) : null;
	} catch (error) {
		if (error instanceof GitHubError) {
			console.warn(
				`dispatching ${RELEASE_DEMO_WORKFLOW} on ${repo} failed: ${error.message}`,
			);
			return words.dispatchFailed(error.inLocale(locale).reason);
		}
		throw error;
	}
}
