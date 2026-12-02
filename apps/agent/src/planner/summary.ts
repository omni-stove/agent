import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { PlannerWebhook } from "./types";

/**
 * Builds the message posted to the thread when the planner's result arrives (the webhook's body), in Markdown.
 *
 * - succeeded: the plan's title, `gist` (or, without one, how the request was read and when it is done), a
 *   link to the parent issue, and either the filed issues, a pointer to the question card, or a note that
 *   nothing was filed yet.
 * - failed: the planner's reason and the run's URL, with the parent issue's link.
 * - either way, the materials that went over the size limit, as 「この範囲だけ渡します」.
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
	options: { delegated?: boolean; gist?: string | null } = {},
	locale: Locale = DEFAULT_LOCALE,
): string {
	const parentUrl =
		webhook.filed?.parent.url ??
		`https://github.com/${webhook.repo}/issues/${webhook.issue}`;
	const parent = `親 Issue: [#${webhook.issue}](${parentUrl})`;
	const blocks: string[] = [];
	const { result } = webhook;
	if (webhook.status === "failed" || result === null) {
		const reason = webhook.error.trim() || "理由は返ってきませんでした";
		blocks.push(
			[
				"計画を立てられませんでした。",
				`理由: ${reason}`,
				`[実行の記録](${webhook.run_url})`,
				parent,
			].join("\n"),
		);
	} else {
		const plan =
			options.gist == null
				? [result.goal.trim(), `完了条件: ${result.done_when.trim()}`]
				: [options.gist];
		blocks.push([`**${result.title}**`, ...plan, parent].join("\n"));
		blocks.push(nextStep(webhook, result, options.delegated === true));
	}
	if (webhook.truncated_references.length > 0) {
		blocks.push(
			[
				"判断材料が大きすぎたため、planner にはこの範囲だけ渡します:",
				...webhook.truncated_references.map(
					(reference) =>
						`• ${reference.title}: ${
							reference.action === "truncated"
								? "途中までを渡しました"
								: "渡していません"
						}（元の大きさ ${formatBytes(reference.bytes)}）`,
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
): string {
	const { filed } = webhook;
	if (filed !== null) {
		if (filed.issues.length === 0) {
			return "子 Issue は作らず、親 Issue で進めます。";
		}
		const titles = new Map(result.issues.map((issue) => [issue.key, issue]));
		return [
			"こう進めます:",
			...filed.issues.map((issue) => {
				const planned = titles.get(issue.key);
				const title = planned === undefined ? issue.key : planned.title;
				return `• [#${issue.number}](${issue.url}) ${title}`;
			}),
		].join("\n");
	}
	if (result.questions.length > 0 && delegated) {
		return `未決の点が ${result.questions.length} 件ありましたが、全部任されているので推奨案で答えました。`;
	}
	if (result.questions.length > 0) {
		return `決めてほしい点が ${result.questions.length} 件あります。下のカードで答えてください。回答がそろうまで起票しません。`;
	}
	return "まだ起票していません。";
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
