import type { ChatChannel } from "../channels/resolver";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import type { GitHubOperations, RepoName } from "../types";
import { investigationWords } from "./messages";
import type { InvestigationRecord, InvestigationStore } from "./store";

/** The caller workflow omni-stove/.github's `install.sh --investigator` writes, which the agent dispatches. */
export const INVESTIGATOR_WORKFLOW = "investigator.yml";

/** The most characters of a question, which goes to investigator.yml as a `workflow_dispatch` input. */
export const MAX_QUESTION_LENGTH = 10_000;

/** Returns the page listing `repo`'s investigator.yml runs, where the run of a question just dispatched shows up. */
export function investigatorRunsUrl(repo: RepoName): string {
	return `https://github.com/${repo}/actions/workflows/${INVESTIGATOR_WORKFLOW}`;
}

/** Returns a new id for a question: 32 lowercase hex digits, as `investigations.id` requires. */
export function newInvestigationId(): string {
	return crypto.randomUUID().replaceAll("-", "");
}

/** What asking a repo came to. */
export type AskRepoOutcome =
	| { kind: "dispatched"; investigation: InvestigationRecord; runsUrl: string }
	| { kind: "failed"; reason: string };

/**
 * Records `question` as asked of `repo` in the thread, then dispatches the repo's investigator.yml
 * (`workflow_dispatch`) with the inputs `question` and `investigation-id`, whose answer comes back to
 * `POST /webhooks/investigations` and is posted in the thread. No model is involved.
 *
 * The question is recorded first, so that a result that comes back at once finds it. If the dispatch does not go
 * through, the record is deleted again (`forget`), so that the question is not reported as unanswered later.
 *
 * @param input `requestedBy` is the GitHub login of who asked; `locale` the thread's language, which the reason of a
 *   failure here and the answer later are written in.
 * @returns `dispatched` with the record and the runs' page ({@link investigatorRunsUrl}), or `failed` with the reason
 *   in `locale`: the repo has no investigator.yml caller (with how to add it), or GitHub refused the dispatch.
 * @throws If D1 fails, or the dispatch fails for a reason other than GitHub refusing it.
 */
export async function askRepo(
	deps: {
		store: Pick<InvestigationStore, "record" | "forget">;
		github: Pick<GitHubOperations, "dispatchWorkflow">;
	},
	input: {
		repo: RepoName;
		channel: ChatChannel;
		threadId: string;
		locale: Locale;
		requestedBy: string;
		question: string;
	},
): Promise<AskRepoOutcome> {
	const words = investigationWords(input.locale);
	const investigation = await deps.store.record({
		id: newInvestigationId(),
		repo: input.repo,
		channel: input.channel,
		threadId: input.threadId,
		locale: input.locale,
		requestedBy: input.requestedBy,
		question: input.question,
	});
	let dispatched: "dispatched" | "no_workflow";
	try {
		dispatched = await deps.github.dispatchWorkflow({
			repo: input.repo,
			workflow: INVESTIGATOR_WORKFLOW,
			inputs: {
				question: input.question,
				"investigation-id": investigation.id,
			},
		});
	} catch (error) {
		await forget(deps.store, investigation);
		if (error instanceof GitHubError) {
			console.warn(
				`dispatching ${INVESTIGATOR_WORKFLOW} on ${input.repo} failed: ${error.message}`,
			);
			return {
				kind: "failed",
				reason: words.dispatchFailed(error.inLocale(input.locale).reason),
			};
		}
		throw error;
	}
	if (dispatched === "no_workflow") {
		await forget(deps.store, investigation);
		console.warn(
			`${input.repo} has no ${INVESTIGATOR_WORKFLOW} caller that takes workflow_dispatch`,
		);
		return { kind: "failed", reason: words.noWorkflow(input.repo) };
	}
	return {
		kind: "dispatched",
		investigation,
		runsUrl: investigatorRunsUrl(input.repo),
	};
}

/** Deletes the record of a question that was not dispatched; a failure is logged, as the dispatch's reason matters more. */
async function forget(
	store: Pick<InvestigationStore, "forget">,
	investigation: InvestigationRecord,
): Promise<void> {
	try {
		await store.forget(investigation.id);
	} catch (error) {
		console.error(
			`the investigation ${investigation.id} of ${investigation.repo} was not dispatched but is still recorded; it will be reported as unanswered`,
			error,
		);
	}
}
