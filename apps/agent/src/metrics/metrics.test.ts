import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type {
	ConversationUsage,
	LlmUsage,
	RequestEvent,
	WorkflowUsage,
} from "../types";
import {
	D1RequestEventLog,
	D1UsageLedger,
	requestEventLogFor,
	usageLedgerFor,
} from "./ledger";

let db: D1Database;
let sqlite: DatabaseSync;

beforeEach(() => {
	({ db, sqlite } = fakeD1());
});

afterEach(() => {
	vi.restoreAllMocks();
});

const tokens = {
	model: "claude-sonnet-5-5",
	inputTokens: 1200,
	outputTokens: 300,
	cacheReadTokens: 5000,
	cacheWriteTokens: 0,
	costUsd: 0.0123,
};

const conversation: ConversationUsage = {
	...tokens,
	source: "conversation",
	threadId: "slack:C1:1.0",
	repo: "omni-stove/agent",
	issueNumber: 3,
};

const workerRun: WorkflowUsage = {
	...tokens,
	source: "issue-worker",
	threadId: null,
	repo: "omni-stove/agent",
	issueNumber: 4,
	runId: "501",
	costUsd: null,
};

const retried: RequestEvent = {
	threadId: "slack:C1:1.0",
	repo: "omni-stove/agent",
	issueNumber: 3,
	kind: "retried",
};

/** A D1 whose every statement fails, as when the database is unreachable. */
const brokenDb = {
	prepare: () => ({
		bind: () => ({
			run: async () => {
				throw new Error("D1 is down");
			},
		}),
	}),
} as unknown as D1Database;

function usageRows() {
	return sqlite.prepare("SELECT * FROM llm_usage ORDER BY id").all();
}

function eventRows() {
	return sqlite.prepare("SELECT * FROM request_events ORDER BY id").all();
}

function silenceErrors() {
	return vi.spyOn(console, "error").mockImplementation(() => {});
}

describe("D1UsageLedger", () => {
	it("会話とワークフローの使用量を記録時刻つきで残す", async () => {
		let now = 1_000;
		const ledger = new D1UsageLedger(db, () => now);
		await ledger.record(conversation);
		now = 2_000;
		await ledger.record(workerRun);
		expect(usageRows()).toEqual([
			{
				id: 1,
				source: "conversation",
				thread_id: "slack:C1:1.0",
				repo: "omni-stove/agent",
				issue_number: 3,
				model: "claude-sonnet-5-5",
				input_tokens: 1200,
				output_tokens: 300,
				cache_read_tokens: 5000,
				cache_write_tokens: 0,
				cost_usd: 0.0123,
				run_id: null,
				run_attempt: null,
				recorded_at: 1_000,
			},
			{
				id: 2,
				source: "issue-worker",
				thread_id: null,
				repo: "omni-stove/agent",
				issue_number: 4,
				model: "claude-sonnet-5-5",
				input_tokens: 1200,
				output_tokens: 300,
				cache_read_tokens: 5000,
				cache_write_tokens: 0,
				cost_usd: null,
				run_id: "501",
				run_attempt: null,
				recorded_at: 2_000,
			},
		]);
	});

	it("同じ run の同じ attempt は2度目を記録せず、別の attempt と attempt の無い行は記録する", async () => {
		const ledger = new D1UsageLedger(db);
		await ledger.record({ ...workerRun, runAttempt: 1 });
		await ledger.record({ ...workerRun, runAttempt: 1 });
		await ledger.record({ ...workerRun, runAttempt: 2 });
		await ledger.record(workerRun);
		await ledger.record(workerRun);
		expect(usageRows().map((row) => [row.run_id, row.run_attempt])).toEqual([
			["501", 1],
			["501", 2],
			["501", null],
			["501", null],
		]);
	});

	it("親 Issue のない会話も記録する", async () => {
		const ledger = new D1UsageLedger(db);
		await ledger.record({ ...conversation, repo: null, issueNumber: null });
		expect(usageRows()).toMatchObject([{ repo: null, issue_number: null }]);
	});

	it("D1 が失敗しても reject せず、ログに出す", async () => {
		const error = silenceErrors();
		const recording = new D1UsageLedger(brokenDb).record(workerRun);
		await expect(recording).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("omni-stove/agent#4 run 501"),
			expect.any(Error),
		);
	});

	it.each<[string, Partial<LlmUsage>]>([
		["小数のトークン数", { inputTokens: 1.5 }],
		["負のトークン数", { outputTokens: -1 }],
		["NaN のトークン数", { cacheReadTokens: Number.NaN }],
		["負の費用", { costUsd: -0.1 }],
		["無限大の費用", { costUsd: Number.POSITIVE_INFINITY }],
		["空のモデル名", { model: "" }],
	])("%s は記録せず、ログに出す", async (_, change) => {
		const error = silenceErrors();
		const usage = { ...workerRun, ...change } as LlmUsage;
		await new D1UsageLedger(db).record(usage);
		expect(usageRows()).toEqual([]);
		expect(error).toHaveBeenCalledOnce();
	});
});

describe("D1RequestEventLog", () => {
	it("出来事を detail の JSON と記録時刻つきで残す", async () => {
		let now = 1_000;
		const log = new D1RequestEventLog(db, () => now);
		await log.record({
			threadId: "slack:C1:1.0",
			repo: "omni-stove/agent",
			issueNumber: 3,
			kind: "question_asked",
			detail: { questions: 2, ids: ["q1", "q2"] },
		});
		now = 2_000;
		await log.record({
			threadId: "slack:C1:1.0",
			repo: "omni-stove/agent",
			issueNumber: null,
			kind: "cancelled",
		});
		expect(eventRows()).toEqual([
			{
				id: 1,
				thread_id: "slack:C1:1.0",
				repo: "omni-stove/agent",
				issue_number: 3,
				kind: "question_asked",
				detail: '{"questions":2,"ids":["q1","q2"]}',
				recorded_at: 1_000,
			},
			{
				id: 2,
				thread_id: "slack:C1:1.0",
				repo: "omni-stove/agent",
				issue_number: null,
				kind: "cancelled",
				detail: "{}",
				recorded_at: 2_000,
			},
		]);
	});

	it("D1 が失敗しても reject せず、ログに出す", async () => {
		const error = silenceErrors();
		const recording = new D1RequestEventLog(brokenDb).record(retried);
		await expect(recording).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("retried of slack:C1:1.0"),
			expect.any(Error),
		);
	});

	it("JSON にできない detail は記録せず、ログに出す", async () => {
		const error = silenceErrors();
		const detail = { pr: 10n } as unknown as RequestEvent["detail"];
		await new D1RequestEventLog(db).record({ ...retried, detail });
		expect(eventRows()).toEqual([]);
		expect(error).toHaveBeenCalledOnce();
	});
});

it("Env の DB から記録先を作る", async () => {
	const env = { DB: db };
	await usageLedgerFor(env).record(conversation);
	await requestEventLogFor(env).record(retried);
	expect(usageRows()).toMatchObject([{ source: "conversation" }]);
	expect(eventRows()).toMatchObject([{ kind: "retried" }]);
});
