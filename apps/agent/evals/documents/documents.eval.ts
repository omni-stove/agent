/**
 * The documents eval: runs every case in cases/ through `Conversation` on the real Anthropic API with fake
 * Notion and Google writers, scores the tool use deterministically (score.ts), has the LLM judge (judge.ts)
 * look for facts the written documents add to the posts and for points they drop, and writes the runs as JSON
 * and the report as text next to each other under evals/results/.
 *
 * Started by run.ts (`make eval-documents`) through vitest with evals/vitest.config.ts; the options come in the
 * `EVAL_DOCUMENTS_OPTIONS` environment variable. The test fails only when the eval cannot run (no API key, a
 * broken case file); failed cases are in the report.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	anthropicMessages,
	type MessagesClient,
} from "../../src/conversation/conversation";
import { DEFAULT_CONVERSATION_MODEL } from "../../src/tools";
import type { ModelId } from "../../src/types";
import { caseFixture } from "../conversation/fixture";
import { meteredMessages, modelPrice, usageCost } from "../conversation/usage";
import { type DocumentCase, loadCases } from "./case";
import { judgeDocuments, verdictFailures } from "./judge";
import { OPTIONS_ENV, parseDocumentEvalOptions } from "./options";
import {
	type DocumentEvalReport,
	type DocumentRunResult,
	formatDocumentReport,
} from "./report";
import { scoreToolUse, writtenDocuments } from "./score";

const RESULTS_DIR = join(import.meta.dirname, "../results");
// A whole run with --repeat on two models can take long; the API calls are bounded by the SDK's own timeout.
const EVAL_TIMEOUT_MS = 6 * 60 * 60 * 1000;

beforeAll(() => {
	// Every dependency of the conversation is a fake; this keeps a missed one from reaching anything but the API.
	const allowed = new URL(
		process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com",
	).origin;
	const realFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.origin !== allowed) {
			return Promise.reject(
				new Error(`eval から ${url.origin} への接続は止めています`),
			);
		}
		return realFetch(input, init);
	});
	// The conversation logs failed tools and API calls; the report keeps them per run instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterAll(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it(
	"ドキュメント作成の本文が投稿だけから書かれているかを採点する",
	async () => {
		const apiKey = process.env.ANTHROPIC_API_KEY;
		expect(apiKey, "ANTHROPIC_API_KEY が設定されていません").toBeTruthy();
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const options = parseDocumentEvalOptions(
			process.env[OPTIONS_ENV],
			join(RESULTS_DIR, `documents-${stamp}`),
		);
		const models: ModelId[] =
			options.models.length === 0
				? [DEFAULT_CONVERSATION_MODEL]
				: options.models;
		const named = (each: DocumentCase) =>
			options.cases.length === 0 ||
			options.cases.some((part) => each.id.includes(part));
		const ofKind = (each: DocumentCase) =>
			options.kinds.length === 0 || options.kinds.includes(each.kind);
		const cases = loadCases().filter((each) => named(each) && ofKind(each));
		expect(cases.length, "条件に合うケースがありません").toBeGreaterThan(0);

		const client = anthropicMessages(apiKey ?? "");
		const judgePrice =
			options.prices[options.judgeModel] ?? modelPrice(options.judgeModel);
		const jobs = models.flatMap((model) =>
			cases.flatMap((each) =>
				Array.from({ length: options.repeat }, (_, index) => ({
					model,
					each,
					attempt: index + 1,
				})),
			),
		);
		const startedAt = new Date().toISOString();
		const runs: DocumentRunResult[] = new Array(jobs.length);
		let next = 0;
		let done = 0;
		const worker = async () => {
			while (next < jobs.length) {
				const index = next++;
				const job = jobs[index];
				if (job === undefined) {
					return;
				}
				const result = await runCase(client, job, options.judgeModel);
				const price = options.prices[job.model] ?? modelPrice(job.model);
				result.cost = usageCost(result.usage, price);
				result.judgeCost = usageCost(result.judgeUsage, judgePrice);
				runs[index] = result;
				done += 1;
				const mark = { passed: "ok ", failed: "NG ", error: "ERR" }[
					result.status
				];
				console.log(
					`[${done}/${jobs.length}] ${mark} ${job.model} ${job.each.id} #${job.attempt}`,
				);
			}
		};
		const workers = Math.min(options.concurrency, jobs.length);
		await Promise.all(Array.from({ length: workers }, worker));

		const { output, ...shown } = options;
		const report: DocumentEvalReport = {
			eval: "documents",
			startedAt,
			finishedAt: new Date().toISOString(),
			options: { ...shown, models },
			runs,
		};
		mkdirSync(dirname(output), { recursive: true });
		writeFileSync(`${output}.json`, `${JSON.stringify(report, null, 2)}\n`);
		writeFileSync(`${output}.txt`, formatDocumentReport(report));
	},
	EVAL_TIMEOUT_MS,
);

/**
 * Runs one turn of a case, scores its tool use, and has the judge read the documents it wrote. The costs are
 * left for the caller, which knows the prices.
 */
async function runCase(
	client: MessagesClient,
	job: { each: DocumentCase; model: ModelId; attempt: number },
	judgeModel: ModelId,
): Promise<DocumentRunResult> {
	const { each, model, attempt } = job;
	const turn = meteredMessages(client);
	const judge = meteredMessages(client);
	const started = performance.now();
	const result: DocumentRunResult = {
		case: each.id,
		kind: each.kind,
		model,
		attempt,
		status: "error",
		failures: [],
		reply: null,
		toolCalls: [],
		documents: [],
		verdict: null,
		usage: turn.usage,
		cost: null,
		judgeUsage: judge.usage,
		judgeCost: null,
		durationMs: 0,
	};
	const finish = () => {
		result.durationMs = Math.round(performance.now() - started);
		return result;
	};
	try {
		const fixture = await caseFixture(
			{ posts: each.posts },
			turn.client,
			model,
		);
		const reply = await fixture.conversation.reply(fixture.turn);
		result.reply = reply.text;
		result.toolCalls = reply.toolCalls;
		result.documents = writtenDocuments(fixture.effects);
	} catch (error) {
		result.failures = [`ケースを実行できない: ${String(error)}`];
		return finish();
	}
	if (turn.errors.length > 0) {
		result.failures = turn.errors.map(
			(error) => `Messages API の呼び出しに失敗: ${String(error)}`,
		);
		return finish();
	}
	const toolUse = scoreToolUse(each.expect, {
		text: result.reply,
		toolCalls: result.toolCalls,
	});
	result.failures = toolUse.failures;
	if (result.documents.length > 0) {
		try {
			result.verdict = await judgeDocuments(
				judge.client,
				{
					posts: each.posts,
					documents: result.documents,
					points: each.expect.points ?? [],
				},
				judgeModel,
			);
		} catch (error) {
			result.failures.push(`judge が判定できない: ${String(error)}`);
			return finish();
		}
		result.failures.push(...verdictFailures(result.verdict));
	}
	result.status = result.failures.length === 0 ? "passed" : "failed";
	return finish();
}
