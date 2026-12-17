/**
 * The conversation eval: runs every case in cases/ through `Conversation` on the real Anthropic API, scores the
 * tool calls and the reply (score.ts), and writes the runs as JSON and the report as text next to each other
 * under evals/results/.
 *
 * Started by run.ts (`make eval-conversation`) through vitest with evals/vitest.config.ts, so that the code
 * under src/ is loaded as in the tests; the options come in the `EVAL_CONVERSATION_OPTIONS` environment
 * variable. The test fails only when the eval cannot run (no API key, a broken case file); failed cases are in
 * the report.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	anthropicMessages,
	type MessagesClient,
} from "../../src/conversation/conversation";
import { unattendedResult } from "../../src/conversation/unattended";
import { DEFAULT_CONVERSATION_MODEL } from "../../src/tools";
import type { ModelId } from "../../src/types";
import { type EvalCase, loadCases } from "./case";
import { caseFixture } from "./fixture";
import { OPTIONS_ENV, parseEvalOptions } from "./options";
import { type EvalReport, formatReport, type RunResult } from "./report";
import { scoreTurn, standInNames, standInReasons } from "./score";
import { meteredMessages, modelPrice, usageCost } from "./usage";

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
	"conversation の tool 振り分けを採点する",
	async () => {
		const apiKey = process.env.ANTHROPIC_API_KEY;
		expect(apiKey, "ANTHROPIC_API_KEY が設定されていません").toBeTruthy();
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const options = parseEvalOptions(
			process.env[OPTIONS_ENV],
			join(RESULTS_DIR, `conversation-${stamp}`),
		);
		const models: ModelId[] =
			options.models.length === 0
				? [DEFAULT_CONVERSATION_MODEL]
				: options.models;
		const named = (each: EvalCase) =>
			options.cases.length === 0 ||
			options.cases.some((part) => each.id.includes(part));
		const inAspect = (each: EvalCase) =>
			options.aspects.length === 0 || options.aspects.includes(each.aspect);
		const cases = loadCases().filter((each) => named(each) && inAspect(each));
		expect(cases.length, "条件に合うケースがありません").toBeGreaterThan(0);

		const client = anthropicMessages(apiKey ?? "");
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
		const runs: RunResult[] = new Array(jobs.length);
		let next = 0;
		let done = 0;
		const worker = async () => {
			while (next < jobs.length) {
				const index = next++;
				const job = jobs[index];
				if (job === undefined) {
					return;
				}
				const result = await runCase(client, job.each, job.model, job.attempt);
				const price = options.prices[job.model] ?? modelPrice(job.model);
				result.cost = usageCost(result.usage, price);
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
		const report: EvalReport = {
			eval: "conversation",
			startedAt,
			finishedAt: new Date().toISOString(),
			options: { ...shown, models },
			runs,
		};
		mkdirSync(dirname(output), { recursive: true });
		writeFileSync(`${output}.json`, `${JSON.stringify(report, null, 2)}\n`);
		writeFileSync(`${output}.txt`, formatReport(report));
	},
	EVAL_TIMEOUT_MS,
);

/** Runs one turn of a case and scores it. `cost` is left for the caller, which knows the prices. */
async function runCase(
	client: MessagesClient,
	each: EvalCase,
	model: ModelId,
	attempt: number,
): Promise<RunResult> {
	const metered = meteredMessages(client);
	const started = performance.now();
	const result: RunResult = {
		case: each.id,
		aspect: each.aspect,
		model,
		attempt,
		status: "error",
		failures: [],
		reply: null,
		toolCalls: [],
		github: [],
		effects: [],
		usage: metered.usage,
		cost: null,
		durationMs: 0,
	};
	try {
		const fixture = await caseFixture(each.input, metered.client, model);
		result.github = fixture.github;
		result.effects = fixture.effects;
		const reply = await fixture.conversation.reply(fixture.turn);
		// A run no one watches posts nothing after stay_silent, whatever the model wrote besides.
		const posted =
			fixture.turn.unattended === undefined
				? reply.text
				: unattendedResult(reply);
		result.reply = posted;
		result.toolCalls = reply.toolCalls;
		if (metered.errors.length > 0) {
			result.failures = metered.errors.map(
				(error) => `Messages API の呼び出しに失敗: ${String(error)}`,
			);
		} else {
			const verdict = scoreTurn(each.expect, {
				text: posted,
				toolCalls: reply.toolCalls,
				reasons: standInReasons(
					standInNames(metered.requests[0]?.tools),
					reply.toolCalls,
				),
			});
			result.status = verdict.passed ? "passed" : "failed";
			result.failures = verdict.failures;
		}
	} catch (error) {
		result.failures = [`ケースを実行できない: ${String(error)}`];
	}
	result.durationMs = Math.round(performance.now() - started);
	return result;
}
