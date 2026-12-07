import { dictionary } from "../i18n/locale";

/** The counts a comparison of a project's errors around a merge reports; `length` is already written out. */
export interface ErrorComparison {
	length: string;
	after: number;
	before: number;
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

/**
 * The words of Sentry's failure reasons (`sentryFailureReason`) and of the comparison of a project's errors since
 * a merge (`compareErrorsSinceMerge`). A comparison's change is given as how many more (positive) or fewer
 * (negative) errors there were, and `rate` as the change's percentage or `null` when there were none before.
 *
 * @example
 *   sentryWords(locale).newIssuesHeading;
 */
export const sentryWords = dictionary({
	ja: {
		notConfigured:
			"Sentry はまだ設定されていません（SENTRY_TOKEN が未設定です）",
		unreachable: "Sentry に接続できませんでした",
		invalidResponse: (status: number) =>
			`Sentry の API が応答しませんでした（${status}）`,
		rateLimited: "Sentry の API の呼び出し回数の上限に達しました",
		unauthorized: "Sentry が SENTRY_TOKEN を受け付けませんでした",
		forbidden:
			"agent の Sentry token ではこの organization か project を読めません",
		notFound: "Sentry に見つかりませんでした",
		other: (status: number, detail: string | undefined) =>
			`Sentry から読めませんでした（${status}${detail === undefined ? "" : `: ${detail}`}）`,
		tooSoon: "まだ比べられるほど時間がたっていません",
		uncompared: (reason: string) =>
			`merge 前後のエラーを比べられず（${reason}）`,
		unreadable: "Sentry の応答を読めませんでした",
		projectNotFound: (project: string) =>
			`Sentry に project ${project} が見つかりませんでした`,
		length: (days: number, hours: number) =>
			days === 0
				? `${hours} 時間`
				: hours === 0
					? `${days} 日`
					: `${days} 日 ${hours} 時間`,
		comparison: (
			counts: ErrorComparison,
			change: number,
			rate: number | null,
		) => {
			const percent =
				rate === null || change === 0
					? ""
					: `（${change > 0 ? "+" : "-"}${rate}%）`;
			return `Sentry: merge 前後 ${counts.length}のエラー ${counts.before} → ${counts.after} 件${percent}`;
		},
		newIssuesHeading: "merge 後に初めて出た issue:",
		untitled: "無題",
		events: (count: number) => `（${count} 件）`,
	},
	en: {
		notConfigured: "Sentry is not set up yet (SENTRY_TOKEN is not set)",
		unreachable: "Could not connect to Sentry",
		invalidResponse: (status: number) =>
			`Sentry's API did not respond properly (${status})`,
		rateLimited: "Reached the rate limit of Sentry's API",
		unauthorized: "Sentry did not accept SENTRY_TOKEN",
		forbidden:
			"The agent's Sentry token cannot read this organization or project",
		notFound: "Not found in Sentry",
		other: (status: number, detail: string | undefined) =>
			`Could not read from Sentry (${status}${detail === undefined ? "" : `: ${detail}`})`,
		tooSoon: "Not enough time has passed since the merge to compare",
		uncompared: (reason: string) =>
			`Could not compare the errors around the merge (${reason})`,
		unreadable: "Could not read Sentry's response",
		projectNotFound: (project: string) =>
			`Project ${project} was not found in Sentry`,
		length: (days: number, hours: number) =>
			days === 0
				? plural(hours, "hour", "hours")
				: hours === 0
					? plural(days, "day", "days")
					: `${plural(days, "day", "days")} ${plural(hours, "hour", "hours")}`,
		comparison: (
			counts: ErrorComparison,
			change: number,
			rate: number | null,
		) => {
			const percent =
				rate === null || change === 0
					? ""
					: ` (${change > 0 ? "+" : "-"}${rate}%)`;
			return `Sentry: errors in the ${counts.length} before and after the merge: ${counts.before} → ${counts.after}${percent}`;
		},
		newIssuesHeading: "Issues first seen after the merge:",
		untitled: "Untitled",
		events: (count: number) => ` (${plural(count, "event", "events")})`,
	},
});
