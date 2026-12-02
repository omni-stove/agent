import { dictionary } from "../i18n/locale";

/** The counts a comparison of a project's errors around a merge reports; `length` is already written out. */
export interface ErrorComparison {
	project: string;
	length: string;
	after: number;
	before: number;
}

function enErrors(count: number): string {
	return count === 1 ? "1 error" : `${count} errors`;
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
 *   sentryWords(locale).noNewIssues;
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
			`merge 前後のエラーを比べられませんでした（${reason}）。`,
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
			const head = `Sentry（${counts.project}）: merge から ${counts.length}のエラーは ${counts.after} 件で、直前の同じ長さの期間（${counts.before} 件）`;
			if (change === 0) {
				return `${head}と同じでした。`;
			}
			const verb = change > 0 ? "増えました" : "減りました";
			const percent =
				rate === null ? "" : `（${change > 0 ? "+" : "-"}${rate}%）`;
			return `${head}より ${Math.abs(change)} 件${verb}${percent}。`;
		},
		noNewIssues: "merge 後に初めて出た issue はありません。",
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
			`Could not compare the errors before and after the merge (${reason}).`,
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
			const head = `Sentry (${counts.project}): ${enErrors(counts.after)} in the ${counts.length} since the merge`;
			const before = `${counts.before} in the same length of time just before it`;
			if (change === 0) {
				return `${head}, the same as the ${before}.`;
			}
			const percent =
				rate === null ? "" : ` (${change > 0 ? "+" : "-"}${rate}%)`;
			return `${head}, ${Math.abs(change)} ${change > 0 ? "more" : "fewer"} than the ${before}${percent}.`;
		},
		noNewIssues: "No issue was first seen after the merge.",
		newIssuesHeading: "Issues first seen after the merge:",
		untitled: "Untitled",
		events: (count: number) => ` (${plural(count, "event", "events")})`,
	},
});
