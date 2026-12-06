import type { Locale } from "../i18n/locale";
import { plannerWords } from "./messages";
import type { PlannerWebhook } from "./types";

/**
 * Builds the message posted to the thread when the planner's result arrives (the webhook's body), in Markdown.
 *
 * - succeeded: the plan's title, `gist` (or, without one, how the request was read and when it is done), a
 *   link to the parent issue, and either the filed issues, a pointer to the question card, or a note that
 *   nothing was filed yet.
 * - failed: the planner's reason and the run's URL, with the parent issue's link.
 * - either way, the materials that went over the size limit, and how much of each the planner got.
 *
 * The questions themselves are not listed: they go on the card ({@link questionCard}).
 *
 * @param options `delegated`: the requester left every question to the agent, so the questions were answered
 *   with the recommended options instead of being asked. `gist`: the plan summarized for the requester
 *   (`planGist` in ./gist), posted in place of the goal and done_when.
 * @param locale The thread's language, which the message's own words are in.
 */
export function plannerSummary(
	webhook: PlannerWebhook,
	options: { delegated?: boolean; gist?: string | null },
	locale: Locale,
): string {
	const words = plannerWords(locale);
	const parentUrl =
		webhook.filed?.parent.url ??
		`https://github.com/${webhook.repo}/issues/${webhook.issue}`;
	const parent = words.parent(`[#${webhook.issue}](${parentUrl})`);
	const blocks: string[] = [];
	const { result } = webhook;
	if (webhook.status === "failed" || result === null) {
		const reason = webhook.error.trim() || words.noReason;
		blocks.push(
			[
				words.failed,
				words.reason(reason),
				`[${words.runLog}](${webhook.run_url})`,
				parent,
			].join("\n"),
		);
	} else {
		const plan =
			options.gist == null
				? [result.goal.trim(), words.doneWhen(result.done_when.trim())]
				: [options.gist];
		blocks.push([`**${result.title}**`, ...plan, parent].join("\n"));
		const next = nextStep(webhook, result, options.delegated === true, locale);
		if (next !== null) {
			blocks.push(next);
		}
	}
	if (webhook.truncated_references.length > 0) {
		blocks.push(
			[
				words.truncatedHeading,
				...webhook.truncated_references.map((reference) =>
					words.truncated(
						reference.title,
						reference.action === "truncated",
						formatBytes(reference.bytes),
					),
				),
			].join("\n"),
		);
	}
	return blocks.join("\n\n");
}

function nextStep(
	webhook: PlannerWebhook,
	result: NonNullable<PlannerWebhook["result"]>,
	delegated: boolean,
	locale: Locale,
): string | null {
	const words = plannerWords(locale);
	const { filed } = webhook;
	if (filed !== null) {
		if (filed.issues.length === 0) {
			return words.noChildren;
		}
		const titles = new Map(result.issues.map((issue) => [issue.key, issue]));
		return [
			words.filedHeading,
			...filed.issues.map((issue) => {
				const planned = titles.get(issue.key);
				const title = planned === undefined ? issue.key : planned.title;
				return `• [#${issue.number}](${issue.url}) ${title}`;
			}),
		].join("\n");
	}
	if (result.questions.length > 0 && delegated) {
		return words.delegated(result.questions.length);
	}
	// The question card follows, and says itself what is open.
	if (result.questions.length > 0) {
		return null;
	}
	return words.notFiled;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
