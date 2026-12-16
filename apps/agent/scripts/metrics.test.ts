import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../src/d1.test-helper";
import { D1RequestEventLog, D1UsageLedger } from "../src/metrics/ledger";
import type { RepoName, RequestEventKind, UsageSource } from "../src/types";
import {
	aggregateMetrics,
	checkRows,
	duration,
	formatMetrics,
	type MetricsRows,
	median,
	metricsQueries,
	parseMetricsArgs,
	rowsFromWrangler,
} from "./metrics";

const M = 60_000;
const BASE = Date.UTC(2026, 10, 1);
const PERIOD = { since: BASE, until: BASE + 10 * 1440 * M };
const REPO = "omni-stove/agent" as RepoName;
const T1 = "slack:C1:1.0";
const T2 = "slack:C1:2.0";

let sqlite: DatabaseSync;
let clock = 0;
let usageLedger: D1UsageLedger;
let eventLog: D1RequestEventLog;

beforeEach(() => {
	let db: D1Database;
	({ db, sqlite } = fakeD1());
	usageLedger = new D1UsageLedger(db, () => clock);
	eventLog = new D1RequestEventLog(db, () => clock);
});

const at = (minutes: number) => {
	clock = BASE + minutes * M;
};

async function usage(
	minutes: number,
	source: Exclude<
		UsageSource,
		"proposer" | "release-demo" | "investigator" | "mail"
	>,
	where: {
		threadId?: string | null;
		repo?: string | null;
		issueNumber?: number | null;
	},
	costUsd: number | null,
) {
	at(minutes);
	const tokens = {
		model: "claude-sonnet-5-5",
		inputTokens: 1,
		outputTokens: 1,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		costUsd,
	};
	if (source === "conversation") {
		await usageLedger.record({
			...tokens,
			source,
			threadId: where.threadId ?? T1,
			repo: (where.repo ?? null) as RepoName | null,
			issueNumber: where.issueNumber ?? null,
		});
	} else {
		await usageLedger.record({
			...tokens,
			source,
			threadId: where.threadId ?? null,
			repo: (where.repo ?? REPO) as RepoName,
			issueNumber: where.issueNumber ?? 1,
			runId: String(1000 + minutes),
		});
	}
}

async function proposerRun(minutes: number, costUsd: number | null) {
	at(minutes);
	await usageLedger.record({
		model: "claude-sonnet-5-5",
		inputTokens: 1,
		outputTokens: 1,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		costUsd,
		source: "proposer",
		threadId: null,
		repo: REPO,
		issueNumber: null,
		runId: String(2000 + minutes),
	});
}

async function event(
	minutes: number,
	kind: RequestEventKind,
	issueNumber: number | null,
	threadId = T1,
) {
	at(minutes);
	await eventLog.record({ threadId, repo: REPO, issueNumber, kind });
}

function read(until = PERIOD.until): MetricsRows {
	const queries = metricsQueries(until);
	const all = (sql: string) =>
		sqlite.prepare(sql).all() as Record<string, unknown>[];
	return checkRows({
		usage: all(queries.usage),
		events: all(queries.events),
		links: all(queries.links),
		threads: all(queries.threads),
	});
}

/**
 * A thread with three requests in turn: #10 (completed, with a child issue run by the worker), one cancelled
 * before it had an issue, and #20 (still open at the end of the period); and a second thread that only talked.
 */
async function seedThread() {
	sqlite
		.prepare(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, ?, 20, 0, 0)",
		)
		.run(T1, REPO);
	sqlite
		.prepare(
			"INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES (?, 11, ?, 10, 'child', 0), (?, 12, ?, 10, 'child', 0)",
		)
		.run(REPO, T1, REPO, T1);

	await usage(0, "conversation", { repo: REPO }, 0.01);
	await usage(1, "conversation", { repo: REPO, issueNumber: 10 }, 0.02);
	const shouting = { repo: "Omni-Stove/Agent", issueNumber: 10 };
	await usage(2, "planner", shouting, 0.1);
	await event(3, "question_asked", 10);
	await event(4, "reminder_sent", 10);
	await event(5, "reminder_sent", 10);
	await event(6, "decision_asked", 10);
	await usage(7, "issue-worker", { issueNumber: 11 }, 0.5);
	await event(8, "retried", 10);
	await event(9, "replanned", 10);
	await usage(10, "issue-worker", { issueNumber: 12 }, null);
	await event(60, "completed", 10);

	await usage(100, "conversation", { repo: REPO }, 0.03);
	await event(101, "cancelled", null);

	await usage(200, "conversation", { repo: REPO }, 0.04);
	await usage(201, "conversation", { repo: REPO, issueNumber: 20 }, 0.05);

	await usage(300, "conversation", { threadId: T2 }, 0.07);
}

describe("aggregateMetrics", () => {
	it("splits a thread into its requests and sums each one", async () => {
		await seedThread();

		const { requests } = aggregateMetrics(read(), PERIOD);

		expect(requests.map((request) => request.key)).toEqual([
			"omni-stove/agent#10",
			`thread:${T1}@${BASE + 100 * M}`,
			"omni-stove/agent#20",
		]);
		const [first, cancelled, open] = requests;
		expect(first).toMatchObject({
			threadId: T1,
			repo: REPO,
			issueNumber: 10,
			startedAt: BASE,
			status: "completed",
			unpricedRecords: 1,
			questions: 1,
			reminders: 2,
			decisions: 1,
			replans: 1,
			retries: 1,
			completedAt: BASE + 60 * M,
			durationMs: 60 * M,
		});
		expect(first?.costUsd).toBeCloseTo(0.63);
		expect(first?.costBySource.conversation).toBeCloseTo(0.03);
		expect(first?.costBySource.planner).toBeCloseTo(0.1);
		expect(first?.costBySource["issue-worker"]).toBeCloseTo(0.5);
		expect(cancelled).toMatchObject({
			repo: REPO,
			issueNumber: null,
			status: "cancelled",
			durationMs: null,
		});
		expect(cancelled?.costUsd).toBeCloseTo(0.03);
		expect(open).toMatchObject({
			issueNumber: 20,
			startedAt: BASE + 200 * M,
			status: "open",
		});
		expect(open?.costUsd).toBeCloseTo(0.09);
	});

	it("sums up the requests with medians, rates and the turns outside any request", async () => {
		await seedThread();

		const { summary } = aggregateMetrics(read(), PERIOD);

		expect(summary).toMatchObject({
			requests: 3,
			completed: 1,
			cancelled: 1,
			open: 1,
			questions: { total: 1, median: 0 },
			reminders: { total: 2, median: 0 },
			decisions: { total: 1, median: 0 },
			replans: { total: 1, median: 0 },
			retries: { total: 1, median: 0 },
			durationMs: { total: 60 * M, median: 60 * M },
			unpricedRecords: 1,
			outsideRequests: { threads: 1 },
		});
		expect(summary.costUsd.total).toBeCloseTo(0.75);
		expect(summary.costUsd.median).toBeCloseTo(0.09);
		expect(summary.averageCostUsd).toBeCloseTo(0.25);
		expect(summary.replanRate).toBeCloseTo(1 / 3);
		expect(summary.retryRate).toBeCloseTo(1 / 3);
		expect(summary.costBySource.planner).toBeCloseTo(0.1);
		expect(summary.outsideRequests.costUsd).toBeCloseTo(0.07);
	});

	it("leaves out a request that started before the period, even with records in it", async () => {
		await event(-5, "question_asked", 1, T2);
		await usage(5, "issue-worker", { issueNumber: 1 }, 0.2);

		const { requests, summary } = aggregateMetrics(read(), PERIOD);

		expect(requests).toEqual([]);
		expect(summary).toMatchObject({
			requests: 0,
			averageCostUsd: null,
			replanRate: null,
			retryRate: null,
			durationMs: { total: 0, median: null },
		});
	});

	it("reports a request as it stood at the end of the period", async () => {
		await event(0, "question_asked", 7);
		await event((PERIOD.until - BASE) / M + 1, "completed", 7);

		const { requests } = aggregateMetrics(read(), PERIOD);

		expect(requests).toMatchObject([
			{ key: "omni-stove/agent#7", status: "open", completedAt: null },
		]);
	});

	it("counts a workflow run whose thread is unknown as a request of its issue", async () => {
		await usage(0, "planner", { repo: "octo/cat", issueNumber: 3 }, 0.4);

		const { requests } = aggregateMetrics(read(), PERIOD);

		expect(requests).toMatchObject([
			{ key: "octo/cat#3", threadId: null, issueNumber: 3, status: "open" },
		]);
		expect(requests[0]?.costBySource.planner).toBeCloseTo(0.4);
	});

	it("sums the proposer's runs in the period apart from the requests", async () => {
		await seedThread();
		await proposerRun(-5, 9);
		await proposerRun(400, 0.2);
		await proposerRun(500, 0.3);
		await proposerRun(600, null);

		const { requests, summary } = aggregateMetrics(read(), PERIOD);

		expect(requests).toHaveLength(3);
		expect(summary.costUsd.total).toBeCloseTo(0.75);
		expect(summary.outsideRequests).toMatchObject({ threads: 1 });
		expect(summary.outsideRequests.costUsd).toBeCloseTo(0.07);
		expect(summary.proposer).toMatchObject({ records: 3, unpricedRecords: 1 });
		expect(summary.proposer.costUsd).toBeCloseTo(0.5);
		expect(
			formatMetrics({
				target: "remote",
				since: "a",
				until: "b",
				requests,
				summary,
			}),
		).toContain("依頼に紐づかない改善提案（proposer）: 3 件、$0.5000+");
	});

	it("sums the investigator's runs in the period apart from the requests and the proposer", async () => {
		await seedThread();
		await proposerRun(400, 0.2);
		const investigatorRun = async (minutes: number, costUsd: number | null) => {
			at(minutes);
			await usageLedger.record({
				model: "claude-sonnet-5-5",
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				costUsd,
				source: "investigator",
				threadId: T2,
				repo: REPO,
				issueNumber: null,
				runId: String(3000 + minutes),
			});
		};
		await investigatorRun(-5, 9);
		await investigatorRun(410, 0.25);
		await investigatorRun(420, null);

		const { requests, summary } = aggregateMetrics(read(), PERIOD);

		expect(requests).toHaveLength(3);
		expect(summary.costUsd.total).toBeCloseTo(0.75);
		expect(summary.outsideRequests.costUsd).toBeCloseTo(0.07);
		expect(summary.proposer).toMatchObject({ records: 1, unpricedRecords: 0 });
		expect(summary.investigator).toMatchObject({
			records: 2,
			unpricedRecords: 1,
		});
		expect(summary.investigator.costUsd).toBeCloseTo(0.25);
		expect(
			formatMetrics({
				target: "remote",
				since: "a",
				until: "b",
				requests,
				summary,
			}),
		).toContain(
			"依頼に紐づかない repo への質問（investigator）: 2 件、$0.2500+",
		);
	});

	it("sums the calls on mail in the period apart from the requests, with or without a thread", async () => {
		await seedThread();
		const mailCall = async (
			minutes: number,
			threadId: string | null,
			costUsd: number | null,
		) => {
			at(minutes);
			await usageLedger.record({
				model: "claude-sonnet-5-5",
				inputTokens: 1,
				outputTokens: 1,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				costUsd,
				source: "mail",
				threadId,
				repo: REPO,
				issueNumber: null,
			});
		};
		await mailCall(-5, null, 9);
		await mailCall(410, null, 0.1);
		await mailCall(420, T2, 0.2);
		await mailCall(430, T2, null);

		const { requests, summary } = aggregateMetrics(read(), PERIOD);

		expect(requests).toHaveLength(3);
		expect(summary.costUsd.total).toBeCloseTo(0.75);
		expect(summary.outsideRequests.costUsd).toBeCloseTo(0.07);
		expect(summary.mail).toMatchObject({ records: 3, unpricedRecords: 1 });
		expect(summary.mail.costUsd).toBeCloseTo(0.3);
		expect(
			formatMetrics({
				target: "remote",
				since: "a",
				until: "b",
				requests,
				summary,
			}),
		).toContain("依頼に紐づかないメールの仕分けと返信（mail）: 3 件、$0.3000+");
	});
});

describe("median", () => {
	it("takes the middle value, or the mean of the two middle ones", () => {
		expect(median([])).toBeNull();
		expect(median([5, 1, 3])).toBe(3);
		expect(median([4, 1, 3, 2])).toBe(2.5);
	});
});

describe("duration", () => {
	it("shows the two largest units", () => {
		expect(duration(45 * M)).toBe("45m");
		expect(duration(135 * M)).toBe("2h 15m");
		expect(duration((2 * 1440 + 3 * 60 + 7) * M)).toBe("2d 3h");
	});
});

describe("formatMetrics", () => {
	it("prints a row per request and the summary", async () => {
		await seedThread();
		const { requests, summary } = aggregateMetrics(read(), PERIOD);

		const text = formatMetrics(
			{
				target: "local",
				since: "2026-11-01",
				until: "2026-11-11",
				requests,
				summary,
			},
			(epochMs) => String((epochMs - BASE) / M),
		);

		expect(text).toContain("（local、2026-11-01 〜 2026-11-11）");
		expect(text).toMatch(
			/\| omni-stove\/agent#10 +\| 0 +\| 完了 +\| +\$0\.6300\+ \| +\$0\.0300 \| +\$0\.1000 \| +\$0\.5000 \| +1 \| +2 \| +1 \| +1 \| +1 \| +1h 0m \|/,
		);
		expect(text).toMatch(
			/\| omni-stove\/agent（Issue 無し） +\| 100 +\| 取り消し +\|/,
		);
		expect(text).toMatch(/\| 完了までの時間 +\| +1h 0m \| +1h 0m \|/);
		expect(text).toContain("依頼: 3 件（完了 1・取り消し 1・進行中 1）");
		expect(text).toContain("1依頼あたりの平均コスト: $0.2500");
		expect(text).toContain("replan 率: 33%");
		expect(text).toContain("依頼に紐づかない会話: 1 スレッド、$0.0700");
		expect(text).toContain("料金の分からないモデルの記録 1 件");
	});

	it("says so when no request started in the period", () => {
		const { requests, summary } = aggregateMetrics(
			{ usage: [], events: [], links: [], threads: [] },
			PERIOD,
		);

		const text = formatMetrics({
			target: "remote",
			since: "a",
			until: "b",
			requests,
			summary,
		});

		expect(text).toContain("期間内に始まった依頼はない");
		expect(text).toContain("1依頼あたりの平均コスト: -");
	});
});

describe("parseMetricsArgs", () => {
	const now = new Date(2026, 11, 1, 12).getTime();

	it("defaults to the local database and the last 30 days", () => {
		expect(parseMetricsArgs([], now)).toEqual({
			target: "local",
			period: { since: now - 30 * 1440 * M, until: now },
			json: false,
		});
	});

	it("reads the target, the days of the period inclusively and --json", () => {
		expect(
			parseMetricsArgs(
				[
					"--remote",
					"--since",
					"2026-11-01",
					"--until",
					"2026-11-30",
					"--json",
				],
				now,
			),
		).toEqual({
			target: "remote",
			period: {
				since: new Date(2026, 10, 1).getTime(),
				until: new Date(2026, 11, 1).getTime(),
			},
			json: true,
		});
	});

	it("counts --days back from --until and takes full timestamps as they are", () => {
		const text = "2026-11-20T09:00:00+09:00";
		const until = Date.parse(text);
		const args = ["--days", "7", "--until", text];
		expect(parseMetricsArgs(args, now).period).toEqual({
			since: until - 7 * 1440 * M,
			until,
		});
	});

	it.each<[string[], string]>([
		[["--local", "--remote"], "どちらか一方"],
		[["--since", "2026-11-01", "--days", "3"], "どちらか一方"],
		[["--days", "0"], "--days は1以上"],
		[["--since", "2026-02-30"], "日付がありません"],
		[["--since", "yesterday"], "--since は"],
		[["--since", "2026-12-02"], "期間が空です"],
		[["remote"], "使えない引数です"],
	])("rejects %j", (args, message) => {
		expect(() => parseMetricsArgs(args, now)).toThrow(message);
	});

	it("rejects an unknown option", () => {
		expect(() => parseMetricsArgs(["--verbose"], now)).toThrow();
	});
});

describe("rowsFromWrangler", () => {
	it("returns the rows of the statement, skipping a notice before the JSON", () => {
		const output = JSON.stringify([
			{ results: [{ thread_id: "t" }], success: true, meta: {} },
		]);
		expect(rowsFromWrangler(`update available\n${output}`)).toEqual([
			{ thread_id: "t" },
		]);
	});

	it("throws wrangler's own error", () => {
		expect(() =>
			rowsFromWrangler(
				JSON.stringify({ error: { text: "no such table: llm_usage" } }),
			),
		).toThrow("no such table: llm_usage");
	});

	it("throws on output that is not wrangler's JSON", () => {
		expect(() => rowsFromWrangler("Error: something")).toThrow("JSON");
		expect(() => rowsFromWrangler("[{}]")).toThrow("結果を返しませんでした");
	});
});

describe("checkRows", () => {
	const empty = { usage: [], events: [], links: [], threads: [] };

	it("throws on a row whose column is missing or of the wrong type", () => {
		expect(() =>
			checkRows({ ...empty, threads: [{ thread_id: "t", repo: "a/b" }] }),
		).toThrow("issue_number");
		expect(() =>
			checkRows({
				...empty,
				usage: [
					{
						source: "elsewhere",
						thread_id: null,
						repo: null,
						issue_number: null,
						cost_usd: null,
						recorded_at: 0,
					},
				],
			}),
		).toThrow("source");
	});
});
