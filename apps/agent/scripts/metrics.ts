/**
 * Summarizes what each request cost and how often it needed the user: `make metrics ARGS="--remote --since 2026-11-01"`.
 *
 * Options:
 * - `--local` (default) / `--remote`: read the local D1 database of `make dev`, or the deployed one.
 * - `--since <date>`: the first day of the period (default: 30 days before `--until`). A date without a time is
 *   the start of that day in the local time zone; a full ISO timestamp is taken as is.
 * - `--until <date>`: the last day of the period, inclusive (default: now).
 * - `--days <n>`: the period's length in days, ending at `--until`; cannot be combined with `--since`.
 * - `--json`: prints the {@link MetricsReport} as JSON instead of the tables.
 *
 * It reads `llm_usage`, `request_events`, `issue_links` and `threads` through `wrangler d1 execute`, takes the
 * requests that started in the period, and prints a row per request and a summary of all of them. A request is
 * reported as it stood at the end of the period: what was recorded after it is left out. It exits non-zero when
 * an option is wrong or wrangler fails.
 *
 * Run with plain `node`: it imports nothing but Node's modules, so the exports below (used by metrics.test.ts)
 * live in this one file.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";

/** Where the LLM tokens of a request were spent, as `llm_usage.source` stores it. */
export type UsageSource = "conversation" | "planner" | "issue-worker";

/**
 * Every `llm_usage.source`: those of the requests, and `proposer`, `investigator` (the answers to `ask_repo`) and
 * `mail` (the triage of mail and the replies written to it), whose calls belong to no request.
 */
export type RecordedSource = UsageSource | "proposer" | "investigator" | "mail";

const SOURCES: readonly UsageSource[] = [
	"conversation",
	"planner",
	"issue-worker",
];

const RECORDED_SOURCES: readonly RecordedSource[] = [
	...SOURCES,
	"proposer",
	"investigator",
	"mail",
];

/** A row of `llm_usage`, as {@link metricsQueries}' `usage` selects it. */
export interface UsageRow {
	source: RecordedSource;
	thread_id: string | null;
	repo: string | null;
	issue_number: number | null;
	cost_usd: number | null;
	recorded_at: number;
}

/** A row of `request_events`, as {@link metricsQueries}' `events` selects it. */
export interface EventRow {
	thread_id: string;
	repo: string;
	issue_number: number | null;
	kind: string;
	/** The child issue the event was about (`detail.child_issue_number`), if it names one. */
	child_issue_number?: number | null;
	recorded_at: number;
}

/** A row of `issue_links`: a child issue and the parent issue of its request. */
export interface LinkRow {
	repo: string;
	issue_number: number;
	parent_issue_number: number;
	thread_id: string;
}

/** A row of `threads` with a parent issue. */
export interface ThreadRow {
	thread_id: string;
	repo: string;
	issue_number: number;
}

/** Everything {@link aggregateMetrics} reads, one array per query of {@link metricsQueries}. */
export interface MetricsRows {
	usage: UsageRow[];
	events: EventRow[];
	links: LinkRow[];
	threads: ThreadRow[];
}

/** The period of the report in Unix epoch milliseconds: `since` inclusive, `until` exclusive. */
export interface Period {
	since: number;
	until: number;
}

/** One request's numbers, as of the end of the period. */
export interface RequestMetrics {
	/** `owner/repo#123` for a request with a parent issue; `thread:<thread ID>@<start>` for one cancelled before it. */
	key: string;
	threadId: string | null;
	repo: string | null;
	/** The parent issue; `null` for a request cancelled before it was created. */
	issueNumber: number | null;
	/** When the first record of the request was made, in Unix epoch milliseconds. */
	startedAt: number;
	status: "completed" | "cancelled" | "open";
	/** The sum of the known costs in US dollars; a lower bound when `unpricedRecords` is not 0. */
	costUsd: number;
	costBySource: Record<UsageSource, number>;
	/** How many `llm_usage` rows of the request have no cost because their model's price was not known. */
	unpricedRecords: number;
	questions: number;
	reminders: number;
	decisions: number;
	replans: number;
	retries: number;
	completedAt: number | null;
	/** From `startedAt` to `completedAt`; `null` unless completed. */
	durationMs: number | null;
}

/** The total and the median of one number over the requests. */
export interface Stat {
	total: number;
	/** `null` when there is nothing to take the median of. */
	median: number | null;
}

/** All requests of the period together. */
export interface MetricsSummary {
	requests: number;
	completed: number;
	cancelled: number;
	open: number;
	costUsd: Stat;
	costBySource: Record<UsageSource, number>;
	/** The total cost divided by the number of requests; `null` without requests. */
	averageCostUsd: number | null;
	questions: Stat;
	reminders: Stat;
	decisions: Stat;
	replans: Stat;
	retries: Stat;
	/** The share of requests replanned at least once, from 0 to 1; `null` without requests. */
	replanRate: number | null;
	/** The share of requests with at least one retried worker run, from 0 to 1; `null` without requests. */
	retryRate: number | null;
	/** Over the completed requests only. */
	durationMs: Stat;
	unpricedRecords: number;
	/** Conversation turns in the period that belong to no request (e.g. registering a user). */
	outsideRequests: { threads: number; costUsd: number };
	/** The proposer's runs in the period, which belong to no request. */
	proposer: OutsideRuns;
	/** The investigator's runs in the period, which answer the questions asked of a repo (`ask_repo`); as `proposer`. */
	investigator: OutsideRuns;
	/** The calls in the period that triaged mail or wrote replies to it, which belong to no request; as `proposer`. */
	mail: OutsideRuns;
}

/**
 * A workflow's runs in the period that belong to no request: their `llm_usage` rows, the sum of their known costs,
 * and how many of the rows have no cost because their model's price was not known.
 */
export interface OutsideRuns {
	records: number;
	costUsd: number;
	unpricedRecords: number;
}

/** What `make metrics` reports, and prints as is with `--json`. */
export interface MetricsReport {
	target: "local" | "remote";
	since: string;
	until: string;
	requests: RequestMetrics[];
	summary: MetricsSummary;
}

/**
 * Returns the SQL that reads what {@link aggregateMetrics} needs, for records made before `until`.
 *
 * Records before the period are read as well, because a request that started before it is told apart from one
 * that started in it only by its first record.
 *
 * @throws If `until` is not a safe integer (it is written into the SQL, as `wrangler d1 execute` takes no
 *   parameters).
 */
export function metricsQueries(
	until: number,
): Record<keyof MetricsRows, string> {
	if (!Number.isSafeInteger(until)) {
		throw new Error(`until is not epoch milliseconds: ${until}`);
	}
	return {
		usage: `SELECT source, thread_id, repo, issue_number, cost_usd, recorded_at FROM llm_usage WHERE recorded_at < ${until} ORDER BY recorded_at, id`,
		events: `SELECT thread_id, repo, issue_number, kind, json_extract(detail, '$.child_issue_number') AS child_issue_number, recorded_at FROM request_events WHERE recorded_at < ${until} ORDER BY recorded_at, id`,
		links:
			"SELECT repo, issue_number, parent_issue_number, thread_id FROM issue_links",
		threads:
			"SELECT thread_id, repo, issue_number FROM threads WHERE issue_number IS NOT NULL",
	};
}

/** A usage row or an event, placed in a request. */
interface Entry {
	time: number;
	threadId: string | null;
	repo: string | null;
	parent: number | null;
	usage?: RequestUsageRow;
	event?: EventRow;
}

const issueKey = (repo: string, issue: number) =>
	`${repo.toLowerCase()}#${issue}`;

/**
 * Groups the rows into requests and sums them up.
 *
 * A request is a parent issue: a workflow run on a child issue counts toward its parent through `issue_links`, and
 * a run without a thread is given the thread that links to its issue. A thread's records made before its request
 * had an issue (conversation turns, a cancellation) go to the thread's next request, as do conversation turns
 * recorded after their request completed or was cancelled; those up to a cancellation
 * without an issue make a request of their own, and conversation turns after the thread's last request belong to
 * no request. Only requests whose first record falls in `period` are reported; a request's records from before the
 * period still count toward it. The proposer's and the investigator's runs and the calls on mail belong to no request;
 * those in `period` are summed apart, in the summary's `proposer`, `investigator` and `mail`.
 *
 * @param rows Records made before `period.until` ({@link metricsQueries}).
 */
export function aggregateMetrics(
	rows: MetricsRows,
	period: Period,
): { requests: RequestMetrics[]; summary: MetricsSummary } {
	const requestUsage: RequestUsageRow[] = [];
	const proposerUsage: UsageRow[] = [];
	const investigatorUsage: UsageRow[] = [];
	const mailUsage: UsageRow[] = [];
	for (const usage of rows.usage) {
		if (isRequestUsage(usage)) {
			requestUsage.push(usage);
		} else if (
			usage.recorded_at >= period.since &&
			usage.recorded_at < period.until
		) {
			if (usage.source === "proposer") {
				proposerUsage.push(usage);
			} else if (usage.source === "investigator") {
				investigatorUsage.push(usage);
			} else if (usage.source === "mail") {
				mailUsage.push(usage);
			}
		}
	}
	const parentOf = new Map<string, number>();
	const threadOf = new Map<string, string>();
	// `issue_links` rows are deleted by a replan, so the events that name a child issue keep the mapping.
	for (const event of rows.events) {
		if (
			event.issue_number !== null &&
			typeof event.child_issue_number === "number"
		) {
			parentOf.set(
				issueKey(event.repo, event.child_issue_number),
				event.issue_number,
			);
		}
	}
	for (const link of rows.links) {
		parentOf.set(
			issueKey(link.repo, link.issue_number),
			link.parent_issue_number,
		);
		threadOf.set(issueKey(link.repo, link.issue_number), link.thread_id);
		threadOf.set(issueKey(link.repo, link.parent_issue_number), link.thread_id);
	}
	// `threads` keeps only a thread's latest request, so the events and turns that name an issue fill in the rest.
	for (const thread of rows.threads) {
		threadOf.set(issueKey(thread.repo, thread.issue_number), thread.thread_id);
	}
	for (const row of [...rows.events, ...requestUsage]) {
		if (
			row.thread_id !== null &&
			row.repo !== null &&
			row.issue_number !== null
		) {
			const key = issueKey(row.repo, row.issue_number);
			if (!threadOf.has(key)) {
				threadOf.set(key, row.thread_id);
			}
		}
	}

	// The recorder tags a conversation turn with the thread's latest request even after it ended, so a turn after
	// that request's end is about the next request, not this one.
	const endedAt = new Map<string, number>();
	for (const event of rows.events) {
		if (
			event.issue_number !== null &&
			(event.kind === "completed" || event.kind === "cancelled")
		) {
			const key = issueKey(event.repo, event.issue_number);
			endedAt.set(
				key,
				Math.min(endedAt.get(key) ?? event.recorded_at, event.recorded_at),
			);
		}
	}

	const entries: Entry[] = [];
	for (const usage of requestUsage) {
		let parent = usage.issue_number;
		if (
			usage.source === "conversation" &&
			usage.repo !== null &&
			parent !== null &&
			usage.recorded_at >
				(endedAt.get(issueKey(usage.repo, parent)) ?? Infinity)
		) {
			parent = null;
		}
		if (
			usage.source !== "conversation" &&
			usage.repo !== null &&
			parent !== null
		) {
			parent = parentOf.get(issueKey(usage.repo, parent)) ?? parent;
		}
		const threadId =
			usage.thread_id ??
			(usage.repo !== null && parent !== null
				? (threadOf.get(issueKey(usage.repo, parent)) ?? null)
				: null);
		entries.push({
			time: usage.recorded_at,
			threadId,
			repo: usage.repo,
			parent: usage.repo === null ? null : parent,
			usage,
		});
	}
	for (const event of rows.events) {
		entries.push({
			time: event.recorded_at,
			threadId: event.thread_id,
			repo: event.repo,
			parent: event.issue_number,
			event,
		});
	}
	entries.sort((a, b) => a.time - b.time);

	const groups = new Map<string, Entry[]>();
	const add = (key: string, entry: Entry) => {
		const group = groups.get(key);
		if (group === undefined) {
			groups.set(key, [entry]);
		} else {
			group.push(entry);
		}
	};
	const withoutIssue = new Map<string, Entry[]>();
	const outside: Entry[] = [];
	for (const entry of entries) {
		if (entry.repo !== null && entry.parent !== null) {
			add(issueKey(entry.repo, entry.parent), entry);
		} else if (entry.threadId !== null) {
			const pending = withoutIssue.get(entry.threadId) ?? [];
			pending.push(entry);
			withoutIssue.set(entry.threadId, pending);
		} else {
			outside.push(entry);
		}
	}

	const startsByThread = new Map<string, { key: string; start: number }[]>();
	for (const [key, group] of groups) {
		const threadId = group.find((entry) => entry.threadId !== null)?.threadId;
		if (threadId === undefined || threadId === null) {
			continue;
		}
		const starts = startsByThread.get(threadId) ?? [];
		starts.push({ key, start: group[0]?.time ?? 0 });
		startsByThread.set(threadId, starts);
	}
	for (const [threadId, pending] of withoutIssue) {
		const starts = (startsByThread.get(threadId) ?? []).sort(
			(a, b) => a.start - b.start,
		);
		const nextRequest = (time: number) =>
			starts.find((each) => each.start >= time)?.key ?? null;
		let segment: Entry[] = [];
		let segmentTarget: string | null = null;
		const flush = (key: string | null) => {
			const first = segment[0];
			if (first === undefined) {
				return;
			}
			const own =
				key === null && segment.some((entry) => entry.event !== undefined)
					? `thread:${threadId}@${first.time}`
					: key;
			for (const entry of segment) {
				if (own === null) {
					outside.push(entry);
				} else {
					add(own, entry);
				}
			}
			segment = [];
		};
		for (const entry of pending) {
			const target = nextRequest(entry.time);
			if (target !== segmentTarget) {
				flush(segmentTarget);
				segmentTarget = target;
			}
			segment.push(entry);
			if (entry.event?.kind === "cancelled") {
				flush(null);
			}
		}
		flush(segmentTarget);
	}

	const requests: RequestMetrics[] = [];
	for (const [key, group] of groups) {
		const metrics = summarizeRequest(key, group);
		if (metrics.startedAt >= period.since && metrics.startedAt < period.until) {
			requests.push(metrics);
		}
	}
	requests.sort((a, b) => a.startedAt - b.startedAt);

	const outsideInPeriod = outside.filter(
		(entry) =>
			entry.usage !== undefined &&
			entry.time >= period.since &&
			entry.time < period.until,
	);
	return {
		requests,
		summary: summarize(
			requests,
			{
				threads: new Set(outsideInPeriod.map((entry) => entry.threadId)).size,
				costUsd: sum(
					outsideInPeriod.map((entry) => entry.usage?.cost_usd ?? 0),
				),
			},
			outsideRuns(proposerUsage),
			outsideRuns(investigatorUsage),
			outsideRuns(mailUsage),
		),
	};
}

function outsideRuns(usage: readonly UsageRow[]): OutsideRuns {
	return {
		records: usage.length,
		costUsd: sum(usage.map((row) => row.cost_usd ?? 0)),
		unpricedRecords: usage.filter((row) => row.cost_usd === null).length,
	};
}

/** A row of `llm_usage` spent on a request. */
type RequestUsageRow = UsageRow & { source: UsageSource };

function isRequestUsage(usage: UsageRow): usage is RequestUsageRow {
	return (
		usage.source !== "proposer" &&
		usage.source !== "investigator" &&
		usage.source !== "mail"
	);
}

function summarizeRequest(
	key: string,
	group: readonly Entry[],
): RequestMetrics {
	const costBySource: Record<UsageSource, number> = {
		conversation: 0,
		planner: 0,
		"issue-worker": 0,
	};
	let unpricedRecords = 0;
	const counts = new Map<string, number>();
	let completedAt: number | null = null;
	let cancelled = false;
	for (const entry of group) {
		if (entry.usage !== undefined) {
			if (entry.usage.cost_usd === null) {
				unpricedRecords += 1;
			} else {
				costBySource[entry.usage.source] += entry.usage.cost_usd;
			}
		}
		if (entry.event !== undefined) {
			const kind = entry.event.kind;
			counts.set(kind, (counts.get(kind) ?? 0) + 1);
			if (kind === "completed") {
				completedAt = Math.min(completedAt ?? entry.time, entry.time);
			}
			if (kind === "cancelled") {
				cancelled = true;
			}
		}
	}
	const startedAt = Math.min(...group.map((entry) => entry.time));
	const named = group.find(
		(entry) => entry.repo !== null && entry.parent !== null,
	);
	return {
		key,
		threadId: group.find((entry) => entry.threadId !== null)?.threadId ?? null,
		repo:
			named?.repo ?? group.find((entry) => entry.repo !== null)?.repo ?? null,
		issueNumber: named?.parent ?? null,
		startedAt,
		status:
			completedAt !== null ? "completed" : cancelled ? "cancelled" : "open",
		costUsd: sum(Object.values(costBySource)),
		costBySource,
		unpricedRecords,
		questions: counts.get("question_asked") ?? 0,
		reminders: counts.get("reminder_sent") ?? 0,
		decisions: counts.get("decision_asked") ?? 0,
		replans: counts.get("replanned") ?? 0,
		retries: counts.get("retried") ?? 0,
		completedAt,
		durationMs: completedAt === null ? null : completedAt - startedAt,
	};
}

function summarize(
	requests: readonly RequestMetrics[],
	outsideRequests: MetricsSummary["outsideRequests"],
	proposer: OutsideRuns,
	investigator: OutsideRuns,
	mail: OutsideRuns,
): MetricsSummary {
	const stat = (values: readonly number[]): Stat => ({
		total: sum(values),
		median: median(values),
	});
	const of = (pick: (request: RequestMetrics) => number) =>
		stat(requests.map(pick));
	const share = (pick: (request: RequestMetrics) => number) =>
		requests.length === 0
			? null
			: requests.filter((request) => pick(request) > 0).length /
				requests.length;
	const costUsd = of((request) => request.costUsd);
	const costBySource = Object.fromEntries(
		SOURCES.map((source) => [
			source,
			sum(requests.map((request) => request.costBySource[source])),
		]),
	) as Record<UsageSource, number>;
	const durations = requests.flatMap((request) =>
		request.durationMs === null ? [] : [request.durationMs],
	);
	const status = (value: RequestMetrics["status"]) =>
		requests.filter((request) => request.status === value).length;
	return {
		requests: requests.length,
		completed: status("completed"),
		cancelled: status("cancelled"),
		open: status("open"),
		costUsd,
		costBySource,
		averageCostUsd:
			requests.length === 0 ? null : costUsd.total / requests.length,
		questions: of((request) => request.questions),
		reminders: of((request) => request.reminders),
		decisions: of((request) => request.decisions),
		replans: of((request) => request.replans),
		retries: of((request) => request.retries),
		replanRate: share((request) => request.replans),
		retryRate: share((request) => request.retries),
		durationMs: stat(durations),
		unpricedRecords: sum(requests.map((request) => request.unpricedRecords)),
		outsideRequests,
		proposer,
		investigator,
		mail,
	};
}

/** Returns the median of `values`, the mean of the two middle ones for an even count; `null` for none. */
export function median(values: readonly number[]): number | null {
	if (values.length === 0) {
		return null;
	}
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	const upper = sorted[middle] as number;
	return sorted.length % 2 === 1
		? upper
		: ((sorted[middle - 1] as number) + upper) / 2;
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

/**
 * Formats a report for the terminal: a table with a row per request, then the summary as a table of totals and
 * medians followed by the rates and averages. The tables are Markdown, so they also paste into an issue.
 *
 * @param formatTime Formats a request's start; defaults to the local time zone's `YYYY-MM-DD HH:mm`.
 */
export function formatMetrics(
	report: MetricsReport,
	formatTime: (epochMs: number) => string = localTime,
): string {
	const { requests, summary } = report;
	const costCell = (cost: number, unpriced: number) =>
		unpriced > 0 ? `${dollars(cost)}+` : dollars(cost);
	const statusLabel = {
		completed: "完了",
		cancelled: "取り消し",
		open: "進行中",
	};
	const requestRows = requests.map((request) => [
		request.issueNumber === null
			? `${request.repo ?? "-"}（Issue 無し）`
			: `${request.repo}#${request.issueNumber}`,
		formatTime(request.startedAt),
		statusLabel[request.status],
		costCell(request.costUsd, request.unpricedRecords),
		dollars(request.costBySource.conversation),
		dollars(request.costBySource.planner),
		dollars(request.costBySource["issue-worker"]),
		String(request.questions),
		String(request.reminders),
		String(request.decisions),
		String(request.replans),
		String(request.retries),
		request.durationMs === null ? "-" : duration(request.durationMs),
	]);
	const statRow = (
		label: string,
		value: Stat,
		format: (n: number) => string = String,
	) => [
		label,
		format(value.total),
		value.median === null ? "-" : format(value.median),
	];
	const percent = (rate: number | null) =>
		rate === null ? "-" : `${Math.round(rate * 100)}%`;
	const average = summary.averageCostUsd;
	const bySource = summary.costBySource;
	const notes = [
		`- 依頼: ${summary.requests} 件（完了 ${summary.completed}・取り消し ${summary.cancelled}・進行中 ${summary.open}）`,
		`- 1依頼あたりの平均コスト: ${average === null ? "-" : dollars(average)}`,
		`- 発生元別のコスト: 会話 ${dollars(bySource.conversation)}・planner ${dollars(bySource.planner)}・issue-worker ${dollars(bySource["issue-worker"])}`,
		`- replan 率: ${percent(summary.replanRate)}（replan した依頼の割合）`,
		`- retry 率: ${percent(summary.retryRate)}（worker を retry した依頼の割合）`,
		`- 依頼に紐づかない会話: ${summary.outsideRequests.threads} スレッド、${dollars(summary.outsideRequests.costUsd)}`,
		`- 依頼に紐づかない改善提案（proposer）: ${summary.proposer.records} 件、${costCell(summary.proposer.costUsd, summary.proposer.unpricedRecords)}`,
		`- 依頼に紐づかない repo への質問（investigator）: ${summary.investigator.records} 件、${costCell(summary.investigator.costUsd, summary.investigator.unpricedRecords)}`,
		`- 依頼に紐づかないメールの仕分けと返信（mail）: ${summary.mail.records} 件、${costCell(summary.mail.costUsd, summary.mail.unpricedRecords)}`,
	];
	if (summary.unpricedRecords > 0) {
		notes.push(
			`- 料金の分からないモデルの記録 ${summary.unpricedRecords} 件はコストに入っていない（+ の付いたコストは下限。src/metrics/pricing.ts の料金表に足す）`,
		);
	}
	return [
		`# 依頼ごとのコストと人の負担（${report.target}、${report.since} 〜 ${report.until}）`,
		`## 依頼ごと（${requests.length} 件）`,
		requests.length === 0
			? "期間内に始まった依頼はない"
			: table(
					[
						"依頼",
						"開始",
						"状態",
						"コスト",
						"会話",
						"planner",
						"worker",
						"質問",
						"リマインダー",
						"判断",
						"replan",
						"retry",
						"完了まで",
					],
					requestRows,
					["l", "l", "l", "r", "r", "r", "r", "r", "r", "r", "r", "r", "r"],
				),
		"## 全体",
		table(
			["指標", "合計", "中央値"],
			[
				statRow("コスト", summary.costUsd, dollars),
				statRow("質問カード", summary.questions),
				statRow("リマインダー", summary.reminders),
				statRow("判断カード", summary.decisions),
				statRow("replan", summary.replans),
				statRow("retry", summary.retries),
				statRow("完了までの時間", summary.durationMs, duration),
			],
			["l", "r", "r"],
		),
		notes.join("\n"),
	]
		.join("\n\n")
		.concat("\n");
}

function dollars(cost: number): string {
	return `$${cost.toFixed(4)}`;
}

/** Formats milliseconds as the two largest units among days, hours and minutes, such as `2d 3h` or `45m`. */
export function duration(ms: number): string {
	const minutes = Math.floor(ms / 60_000);
	const days = Math.floor(minutes / 1440);
	const hours = Math.floor((minutes % 1440) / 60);
	const rest = minutes % 60;
	if (days > 0) {
		return `${days}d ${hours}h`;
	}
	if (hours > 0) {
		return `${hours}h ${rest}m`;
	}
	return `${rest}m`;
}

function localTime(epochMs: number): string {
	const date = new Date(epochMs);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** Renders a Markdown table padded so that the columns line up in a terminal, full-width characters counted as two. */
function table(
	header: readonly string[],
	rows: readonly (readonly string[])[],
	align: readonly ("l" | "r")[],
): string {
	const widths = header.map((cell, column) =>
		Math.max(
			3,
			displayWidth(cell),
			...rows.map((row) => displayWidth(row[column] ?? "")),
		),
	);
	const pad = (cell: string, column: number) => {
		const space = " ".repeat((widths[column] ?? 0) - displayWidth(cell));
		return align[column] === "r" ? `${space}${cell}` : `${cell}${space}`;
	};
	const line = (cells: readonly string[]) => {
		const padded = header.map((_, column) => pad(cells[column] ?? "", column));
		return `| ${padded.join(" | ")} |`;
	};
	const rules = widths.map((width, column) =>
		align[column] === "r" ? `${"-".repeat(width - 1)}:` : "-".repeat(width),
	);
	return [line(header), `| ${rules.join(" | ")} |`, ...rows.map(line)].join(
		"\n",
	);
}

function displayWidth(text: string): number {
	let width = 0;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		width +=
			(code >= 0x1100 && code <= 0x115f) ||
			(code >= 0x2e80 && code <= 0xa4cf) ||
			(code >= 0xac00 && code <= 0xd7a3) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xfe30 && code <= 0xfe4f) ||
			(code >= 0xff00 && code <= 0xff60) ||
			(code >= 0xffe0 && code <= 0xffe6)
				? 2
				: 1;
	}
	return width;
}

/** The command line of `make metrics`, parsed. */
export interface MetricsOptions {
	target: "local" | "remote";
	period: Period;
	json: boolean;
}

const DAY_MS = 86_400_000;

/**
 * Parses the command line (see the module's comment for the options).
 *
 * @param now The current time in Unix epoch milliseconds, the default end of the period.
 * @throws With a message for the user if an option is unknown, malformed or contradicts another.
 */
export function parseMetricsArgs(
	args: readonly string[],
	now: number,
): MetricsOptions {
	const { values, positionals } = parseArgs({
		args: [...args],
		options: {
			local: { type: "boolean" },
			remote: { type: "boolean" },
			since: { type: "string" },
			until: { type: "string" },
			days: { type: "string" },
			json: { type: "boolean" },
		},
		allowPositionals: true,
		strict: true,
	});
	if (positionals.length > 0) {
		throw new Error(
			`使えない引数です: ${positionals.join(" ")}。make metrics ARGS="--remote --since 2026-11-01" のようにオプションで指定してください`,
		);
	}
	if (values.local && values.remote) {
		throw new Error("--local と --remote はどちらか一方にしてください");
	}
	if (values.since !== undefined && values.days !== undefined) {
		throw new Error("--since と --days はどちらか一方にしてください");
	}
	const until =
		values.until === undefined ? now : parseTime(values.until, "until", true);
	let since: number;
	if (values.since !== undefined) {
		since = parseTime(values.since, "since", false);
	} else {
		const days = values.days === undefined ? 30 : Number(values.days);
		if (!Number.isSafeInteger(days) || days < 1) {
			throw new Error(`--days は1以上の整数にしてください: ${values.days}`);
		}
		since = until - days * DAY_MS;
	}
	if (since >= until) {
		throw new Error(
			`期間が空です: --since（${new Date(since).toISOString()}）が --until（${new Date(until).toISOString()}）より後になっています`,
		);
	}
	return {
		target: values.remote ? "remote" : "local",
		period: { since, until },
		json: values.json ?? false,
	};
}

/**
 * Reads `--since` or `--until`: `YYYY-MM-DD` is a day in the local time zone, its start for `since` and the start
 * of the next day for `until` (so the day is included); anything else must be a timestamp `Date.parse` accepts.
 */
function parseTime(text: string, name: string, endOfDay: boolean): number {
	const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
	if (day !== null) {
		const [year, month, date] = day.slice(1).map(Number) as [
			number,
			number,
			number,
		];
		const start = new Date(year, month - 1, date);
		if (start.getMonth() !== month - 1 || start.getDate() !== date) {
			throw new Error(`--${name} の日付がありません: ${text}`);
		}
		return endOfDay
			? new Date(year, month - 1, date + 1).getTime()
			: start.getTime();
	}
	const time = Date.parse(text);
	if (Number.isNaN(time)) {
		throw new Error(
			`--${name} は 2026-11-01 か 2026-11-01T09:00+09:00 のように書いてください: ${text}`,
		);
	}
	return time;
}

/**
 * Takes the rows out of what `wrangler d1 execute --json` printed for one statement.
 *
 * @throws If the output is not wrangler's JSON, or wrangler reported an error in it.
 */
export function rowsFromWrangler(stdout: string): Record<string, unknown>[] {
	let parsed: unknown;
	try {
		// A notice such as wrangler's update banner can come before the JSON.
		parsed = JSON.parse(stdout.slice(Math.max(0, stdout.search(/^[[{]/m))));
	} catch {
		throw new Error(
			`wrangler の出力を JSON として読めませんでした: ${stdout.slice(0, 500)}`,
		);
	}
	if (!Array.isArray(parsed)) {
		const error = (parsed as { error?: { text?: unknown } } | null)?.error;
		throw new Error(
			typeof error?.text === "string"
				? error.text
				: `wrangler の出力が想定と違います: ${stdout.slice(0, 500)}`,
		);
	}
	const result = parsed[0] as { results?: unknown; success?: unknown };
	if (result?.success === false || !Array.isArray(result?.results)) {
		throw new Error(
			`wrangler がクエリの結果を返しませんでした: ${stdout.slice(0, 500)}`,
		);
	}
	return result.results as Record<string, unknown>[];
}

/**
 * Checks the shape of rows read through wrangler, so that a column renamed by a later migration stops the report
 * instead of silently counting zero.
 *
 * @throws If a row lacks a column or holds a value of the wrong type.
 */
export function checkRows(
	raw: Record<keyof MetricsRows, Record<string, unknown>[]>,
): MetricsRows {
	type Row = Record<string, unknown>;
	const text = (row: Row, column: string, nullable: boolean) => {
		const value = row[column];
		if (typeof value === "string" || (nullable && value === null)) {
			return value;
		}
		throw new Error(
			`${column} が文字列ではない行があります: ${JSON.stringify(row)}`,
		);
	};
	const number = (row: Row, column: string, nullable: boolean) => {
		const value = row[column];
		if (typeof value === "number" || (nullable && value === null)) {
			return value;
		}
		throw new Error(
			`${column} が数ではない行があります: ${JSON.stringify(row)}`,
		);
	};
	return {
		usage: raw.usage.map((row) => {
			const source = text(row, "source", false) as string;
			if (!(RECORDED_SOURCES as readonly string[]).includes(source)) {
				throw new Error(
					`知らない source の行があります: ${JSON.stringify(row)}`,
				);
			}
			return {
				source: source as RecordedSource,
				thread_id: text(row, "thread_id", true),
				repo: text(row, "repo", true),
				issue_number: number(row, "issue_number", true),
				cost_usd: number(row, "cost_usd", true),
				recorded_at: number(row, "recorded_at", false) as number,
			};
		}),
		events: raw.events.map((row) => ({
			thread_id: text(row, "thread_id", false) as string,
			repo: text(row, "repo", false) as string,
			issue_number: number(row, "issue_number", true),
			kind: text(row, "kind", false) as string,
			child_issue_number:
				row.child_issue_number === undefined
					? null
					: number(row, "child_issue_number", true),
			recorded_at: number(row, "recorded_at", false) as number,
		})),
		links: raw.links.map((row) => ({
			repo: text(row, "repo", false) as string,
			issue_number: number(row, "issue_number", false) as number,
			parent_issue_number: number(row, "parent_issue_number", false) as number,
			thread_id: text(row, "thread_id", false) as string,
		})),
		threads: raw.threads.map((row) => ({
			thread_id: text(row, "thread_id", false) as string,
			repo: text(row, "repo", false) as string,
			issue_number: number(row, "issue_number", false) as number,
		})),
	};
}

const appDir = join(import.meta.dirname, "..");

function queryD1(target: MetricsOptions["target"], sql: string) {
	const wrangler = spawnSync(
		"pnpm",
		[
			"exec",
			"wrangler",
			"d1",
			"execute",
			"DB",
			`--${target}`,
			"--json",
			"--command",
			sql,
		],
		// The whole history before --until is read, which can be far more than spawnSync's 1 MB default.
		{ cwd: appDir, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 },
	);
	if (wrangler.error !== undefined) {
		throw new Error(
			`wrangler を起動できませんでした: ${wrangler.error.message}`,
		);
	}
	if (wrangler.status !== 0) {
		let message = wrangler.stderr.trim();
		try {
			rowsFromWrangler(wrangler.stdout);
		} catch (error) {
			// With --json, wrangler prints its error to stdout as { "error": { "text": ... } }.
			message = error instanceof Error ? error.message : String(error);
		}
		const hint = /no such table/i.test(message)
			? target === "local"
				? "\nローカルの D1 にテーブルがありません。make db-migrate を実行してください"
				: "\n本番の D1 に migration が当たっていません"
			: "";
		throw new Error(
			`wrangler d1 execute が失敗しました（終了コード ${wrangler.status}）: ${message}${hint}`,
		);
	}
	return rowsFromWrangler(wrangler.stdout);
}

function main(): number {
	let options: MetricsOptions;
	try {
		options = parseMetricsArgs(process.argv.slice(2), Date.now());
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 2;
	}
	let rows: MetricsRows;
	try {
		const queries = metricsQueries(options.period.until);
		rows = checkRows({
			usage: queryD1(options.target, queries.usage),
			events: queryD1(options.target, queries.events),
			links: queryD1(options.target, queries.links),
			threads: queryD1(options.target, queries.threads),
		});
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
	const report: MetricsReport = {
		target: options.target,
		since: new Date(options.period.since).toISOString(),
		until: new Date(options.period.until).toISOString(),
		...aggregateMetrics(rows, options.period),
	};
	if (options.json) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		console.log(
			formatMetrics({
				...report,
				since: localTime(options.period.since),
				until: localTime(options.period.until),
			}),
		);
	}
	return 0;
}

// Not `import.meta.main`, which a test runner may set on the modules it loads.
if (process.argv[1] === import.meta.filename) {
	process.exitCode = main();
}
