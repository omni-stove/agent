import { dictionary } from "../i18n/locale";
import type { PullRequestCondition } from "./status";

/** A JST moment as read from a shifted Date's UTC fields: `month` 1–12, `weekday` 0 (Sunday)–6. */
export interface JstMoment {
	month: number;
	day: number;
	weekday: number;
	hour: number;
	minutes: string;
}

const JA_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

function enPulls(count: number): string {
	return count === 1 ? "1 pull request" : `${count} pull requests`;
}

/**
 * The words of the pull request cards (`pullRequestsCard`, `mergedPullRequestsCard`, `stalledPullRequestCard`),
 * of what pressing 「修正をやり直す」 tells (`handleRefixAction`), and of the reasons `refixPullRequest` returns.
 *
 * @example
 *   pullsWords(locale).noOpen("acme/app");
 */
export const pullsWords = dictionary({
	ja: {
		conditions: {
			conflict: "🔴 コンフリクトで止まっている",
			fix_gave_up: "🔴 自動修正で直らず止まっている",
			refixing: "🔄 修正をやり直している",
			ci_failing: "🟠 CI が失敗（自動修正を待っている）",
			ci_running: "⏳ CI 実行中",
			changes_requested: "🟠 変更を求められている",
			draft: "📝 draft",
			approved: "✅ 承認済み",
			review_waiting: "👀 レビュー待ち",
		} satisfies Record<PullRequestCondition, string>,
		noOpen: (repo: string) => `${repo} に open な PR はありません`,
		omitted: (count: number) => `ほか ${count} 件は更新が古いため省きました`,
		mergedLink: (period: "daily" | "weekly", count: number) =>
			`${period === "weekly" ? "今週の merge" : "前回からの merge"}（${count} 件）`,
		moment: (at: JstMoment) =>
			`${at.month}/${at.day}（${JA_WEEKDAYS[at.weekday]}）${at.hour}:${at.minutes}`,
		range: (from: string, to: string) => `${from} 〜 ${to}`,
		noGist: "内容の要約は作れませんでした",
		autofixFailed: (pull: string) => `自動修正できず: ${pull}`,
		conflicting: (pull: string) => `base とコンフリクト: ${pull}`,
		refix: "修正をやり直す",
		refixTitled: (title: string) => `修正をやり直す: ${title}`,
		unregistered:
			"登録されていないため修正をやり直せません。スレッドで agent に GitHub のユーザー名を伝えて連携してください",
		refixFailed: (pull: number, reason: string) =>
			`PR #${pull} の修正をやり直せませんでした: ${reason}`,
		refixStarted: (pull: number, by: string, url: string) =>
			`🔄 PR #${pull} の修正をやり直します（${by}）: ${url}`,
		otherRepo: (pull: string, repo: string) =>
			`${pull} はこのチャンネルの repo（${repo}）の PR ではないため、やり直せません`,
		closed: (pull: string) => `${pull} はもう閉じています`,
		fork: (pull: string) =>
			`${pull} のブランチは fork にあり、agent からは直せません`,
		refixing: (pull: string) =>
			`${pull} はもう修正をやり直しています。終わるまで待ってください`,
		notStuck: (pull: string, condition: string) =>
			`${pull} は今は止まっていません（${condition}）`,
		fixOtherRepo: (pull: string, repo: string) =>
			`${pull} はこのチャンネルの repo（${repo}）の PR ではないため、直せません`,
		fixRunning: (pull: string, workflow: string, url: string) =>
			`${pull} では ${workflow} が実行中です（${url}）。終わってから頼んでください`,
		fixAwaitingStart: (pull: string, workflow: string) =>
			`${pull} は ${workflow} の起動を待っています。終わってから頼んでください`,
		fixStarted: (pull: string, url: string) =>
			`🔄 ${pull} を指示どおりに直します: ${url}`,
	},
	en: {
		conditions: {
			conflict: "🔴 Stuck on a conflict",
			fix_gave_up: "🔴 Stuck: autofix could not fix it",
			refixing: "🔄 Redoing the fix",
			ci_failing: "🟠 CI failing (waiting for autofix)",
			ci_running: "⏳ CI running",
			changes_requested: "🟠 Changes requested",
			draft: "📝 Draft",
			approved: "✅ Approved",
			review_waiting: "👀 Waiting for review",
		},
		noOpen: (repo: string) => `${repo} has no open pull requests`,
		omitted: (count: number) =>
			`${count === 1 ? "1 more was" : `${count} more were`} left out as not recently updated`,
		mergedLink: (period: "daily" | "weekly", count: number) =>
			`${enPulls(count)} merged ${period === "weekly" ? "this week" : "since the last post"}`,
		moment: (at: JstMoment) =>
			`${EN_WEEKDAYS[at.weekday]}, ${EN_MONTHS[at.month - 1]} ${at.day}, ${at.hour}:${at.minutes} JST`,
		range: (from: string, to: string) => `${from} – ${to}`,
		noGist: "Could not summarize what changed",
		autofixFailed: (pull: string) => `Autofix failed: ${pull}`,
		conflicting: (pull: string) => `Conflicts with its base: ${pull}`,
		refix: "Redo the fix",
		refixTitled: (title: string) => `Redo the fix: ${title}`,
		unregistered:
			"You are not registered, so you cannot redo the fix. Tell the agent your GitHub username in the thread to link it",
		refixFailed: (pull: number, reason: string) =>
			`Could not redo the fix of PR #${pull}: ${reason}`,
		refixStarted: (pull: number, by: string, url: string) =>
			`🔄 Redoing the fix of PR #${pull} (${by}): ${url}`,
		otherRepo: (pull: string, repo: string) =>
			`${pull} is not a pull request of this channel's repo (${repo}), so its fix cannot be redone`,
		closed: (pull: string) => `${pull} is already closed`,
		fork: (pull: string) =>
			`${pull} has its branch in a fork, which the agent cannot fix`,
		refixing: (pull: string) =>
			`${pull} is already redoing its fix. Wait until it finishes`,
		notStuck: (pull: string, condition: string) =>
			`${pull} is not stuck now (${condition})`,
		fixOtherRepo: (pull: string, repo: string) =>
			`${pull} is not a pull request of this channel's repo (${repo}), so it cannot be fixed`,
		fixRunning: (pull: string, workflow: string, url: string) =>
			`${workflow} is running on ${pull} (${url}). Ask again once it finishes`,
		fixAwaitingStart: (pull: string, workflow: string) =>
			`${pull} is waiting for ${workflow} to start. Ask again once it finishes`,
		fixStarted: (pull: string, url: string) =>
			`🔄 Fixing ${pull} as asked: ${url}`,
	},
});
