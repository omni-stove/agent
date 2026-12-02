import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { SentryProject } from "../types";
import { type SentryApi, SentryApiError, sentryFailureReason } from "./api";

const HOUR_MS = 60 * 60 * 1000;
const NEW_ISSUE_LIMIT = 3;

const TOO_SOON = "まだ比べられるほど時間がたっていません";
const UNCOMPARED = "merge 前後のエラーを比べられませんでした";

interface SentryEventsCount {
	data?: { "count()"?: unknown }[];
}

interface SentryIssueSummary {
	title?: string;
	permalink?: string;
	shortId?: string;
	count?: string | number;
}

/**
 * Compares the error events of a Sentry project since a merge with those of the period of the same length just
 * before it, for the short note shown beside the card of a finished task.
 *
 * @param deps `api` is the Sentry API with `SENTRY_TOKEN`.
 * @param input `project` by its slugs, `mergedAt` the first merge of the task, `now` the end of the period.
 * @returns Markdown: the two counts and how they changed, with up to three issues first seen since the merge
 *   (most events first) as links. 「まだ比べられるほど時間がたっていません」 when less than an hour has passed since the merge. When
 *   Sentry is not set up or fails, one sentence saying why the counts could not be compared. Never throws for
 *   Sentry's failures.
 * @param locale The thread's language, which the Markdown is written in.
 */
export async function compareErrorsSinceMerge(
	deps: { api: SentryApi },
	input: { project: SentryProject; mergedAt: Date; now: Date },
	locale: Locale = DEFAULT_LOCALE,
): Promise<string> {
	const { project, mergedAt, now } = input;
	const length = now.getTime() - mergedAt.getTime();
	if (!(length >= HOUR_MS)) {
		return TOO_SOON;
	}
	const before = new Date(mergedAt.getTime() - length);
	const org = encodeURIComponent(project.org);
	try {
		const { id: projectId } = await deps.api.get<{ id?: unknown }>(
			`projects/${org}/${encodeURIComponent(project.project)}/`,
		);
		if (typeof projectId !== "string" && typeof projectId !== "number") {
			throw new SentryApiError("invalidResponse", 200, undefined);
		}
		const [afterCount, beforeCount, newIssues] = await Promise.all([
			countErrors(deps.api, org, String(projectId), mergedAt, now),
			countErrors(deps.api, org, String(projectId), before, mergedAt),
			deps.api.get<SentryIssueSummary[]>(`organizations/${org}/issues/`, {
				project: String(projectId),
				query: `issue.category:error firstSeen:>=${mergedAt.toISOString()}`,
				start: mergedAt.toISOString(),
				end: now.toISOString(),
				sort: "freq",
				limit: String(NEW_ISSUE_LIMIT),
			}),
		]);
		return render({
			project,
			length,
			afterCount,
			beforeCount,
			newIssues: Array.isArray(newIssues)
				? newIssues.slice(0, NEW_ISSUE_LIMIT)
				: [],
		});
	} catch (error) {
		if (!(error instanceof SentryApiError)) {
			console.error("Sentry regression check failed", error);
			return `${UNCOMPARED}（Sentry の応答を読めませんでした）。`;
		}
		const reason =
			error.failure === "notFound"
				? `Sentry に project ${project.org}/${project.project} が見つかりませんでした`
				: sentryFailureReason(error, locale);
		return `${UNCOMPARED}（${reason}）。`;
	}
}

async function countErrors(
	api: SentryApi,
	org: string,
	projectId: string,
	start: Date,
	end: Date,
): Promise<number> {
	const answer = await api.get<SentryEventsCount>(
		`organizations/${org}/events/`,
		{
			dataset: "errors",
			field: "count()",
			query: "event.type:error",
			project: projectId,
			start: start.toISOString(),
			end: end.toISOString(),
		},
	);
	const count = Number(answer?.data?.[0]?.["count()"] ?? 0);
	if (!Number.isFinite(count)) {
		throw new SentryApiError("invalidResponse", 200, undefined);
	}
	return count;
}

function render(result: {
	project: SentryProject;
	length: number;
	afterCount: number;
	beforeCount: number;
	newIssues: SentryIssueSummary[];
}): string {
	const { project, length, afterCount, beforeCount, newIssues } = result;
	const head = `Sentry（${project.org}/${project.project}）: merge から ${formatLength(length)}のエラーは ${afterCount} 件で、直前の同じ長さの期間（${beforeCount} 件）`;
	const diff = afterCount - beforeCount;
	let comparison: string;
	if (diff === 0) {
		comparison = `${head}と同じでした。`;
	} else {
		const verb = diff > 0 ? "増えました" : "減りました";
		const rate =
			beforeCount === 0
				? ""
				: `（${diff > 0 ? "+" : "-"}${Math.round((Math.abs(diff) / beforeCount) * 100)}%）`;
		comparison = `${head}より ${Math.abs(diff)} 件${verb}${rate}。`;
	}
	if (newIssues.length === 0) {
		return `${comparison}\nmerge 後に初めて出た issue はありません。`;
	}
	const items = newIssues.map((issue) => {
		const title = linkText(issue.title?.trim() || issue.shortId || "無題");
		const events = Number(issue.count);
		const count =
			issue.count === undefined || !Number.isFinite(events)
				? ""
				: `（${events} 件）`;
		return isHttpsUrl(issue.permalink)
			? `- [${title}](${issue.permalink})${count}`
			: `- ${title}${count}`;
	});
	return `${comparison}\nmerge 後に初めて出た issue:\n${items.join("\n")}`;
}

/** Formats `ms` (at least an hour) as whole hours under a day, else as days and hours. */
function formatLength(ms: number): string {
	const hours = Math.floor(ms / HOUR_MS);
	if (hours < 24) {
		return `${hours} 時間`;
	}
	const days = Math.floor(hours / 24);
	const rest = hours % 24;
	return rest === 0 ? `${days} 日` : `${days} 日 ${rest} 時間`;
}

// The permalink goes into the link as is, so one with spaces or parentheses, which would end it, is not linked.
function isHttpsUrl(value: string | undefined): value is string {
	return value !== undefined && /^https:\/\/[^\s()<>]+$/.test(value);
}

/** Escapes what would end or break a Markdown link's text. */
function linkText(text: string): string {
	return text.replace(/\s+/g, " ").replace(/[\\[\]*_`<>]/g, "\\$&");
}
