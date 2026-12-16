/**
 * The mail eval: runs every case in cases/ through `AnthropicMailReplyModel` on the real Anthropic API — the triage of
 * the thread's last message, then the reply to it when the case expects one — scores the outputs deterministically
 * (score.ts), has the LLM judge (judge.ts) look for what the reply makes up or promises and for the points the repo
 * question and the reply drop, and writes the runs as JSON and the report as text next to each other under
 * evals/results/.
 *
 * Started by run.ts (`make eval-mail`) through vitest with evals/vitest.config.ts; the options come in the
 * `EVAL_MAIL_OPTIONS` environment variable. The test fails only when the eval cannot run (no API key, a broken case
 * file); failed cases are in the report.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
	anthropicMessages,
	type MessagesClient,
} from "../../src/conversation/conversation";
import {
	AnthropicMailReplyModel,
	MAIL_REPLY_MODEL,
	MAIL_TRIAGE_MODEL,
	MailModelError,
} from "../../src/mail-replies/model";
import type { MailModelContext } from "../../src/mail-replies/types";
import { costAtPrice } from "../../src/metrics/pricing";
import type { LlmUsage, ModelId, UsageLedger } from "../../src/types";
import { meteredMessages, modelPrice, usageCost } from "../conversation/usage";
import { caseThread, loadCases, type MailCase } from "./case";
import { judgeMail, verdictFailures } from "./judge";
import {
	type MailEvalOptions,
	OPTIONS_ENV,
	parseMailEvalOptions,
} from "./options";
import {
	formatMailReport,
	type MailEvalReport,
	type MailRunResult,
} from "./report";
import { expectedPoints, scoreOutputs } from "./score";

const RESULTS_DIR = join(import.meta.dirname, "../results");
// A whole run with --repeat on two models can take long; the API calls are bounded by the SDK's own timeout.
const EVAL_TIMEOUT_MS = 6 * 60 * 60 * 1000;

const CONTEXT: MailModelContext = {
	repo: "acme/app",
	locale: "ja",
	threadId: null,
};

const DEFAULT_LABEL =
	MAIL_TRIAGE_MODEL === MAIL_REPLY_MODEL
		? MAIL_TRIAGE_MODEL
		: `${MAIL_TRIAGE_MODEL} / ${MAIL_REPLY_MODEL}`;

beforeAll(() => {
	// The model has no dependency but the API; this keeps anything else from being reached.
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
});

afterAll(() => {
	vi.unstubAllGlobals();
});

it(
	"メールの仕分けと返信の下書きを採点する",
	async () => {
		const apiKey = process.env.ANTHROPIC_API_KEY;
		expect(apiKey, "ANTHROPIC_API_KEY が設定されていません").toBeTruthy();
		const stamp = new Date().toISOString().replace(/[:.]/g, "-");
		const options = parseMailEvalOptions(
			process.env[OPTIONS_ENV],
			join(RESULTS_DIR, `mail-${stamp}`),
		);
		const models: (ModelId | null)[] =
			options.models.length === 0 ? [null] : options.models;
		const cases = loadCases().filter(
			(each) =>
				options.cases.length === 0 ||
				options.cases.some((part) => each.id.includes(part)),
		);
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
		const runs: MailRunResult[] = new Array(jobs.length);
		let next = 0;
		let done = 0;
		const worker = async () => {
			while (next < jobs.length) {
				const index = next++;
				const job = jobs[index];
				if (job === undefined) {
					return;
				}
				const result = await runCase(client, job, options);
				result.judgeCost = usageCost(result.judgeUsage, judgePrice);
				runs[index] = result;
				done += 1;
				const mark = { passed: "ok ", failed: "NG ", error: "ERR" }[
					result.status
				];
				console.log(
					`[${done}/${jobs.length}] ${mark} ${result.model} ${job.each.id} #${job.attempt}`,
				);
			}
		};
		const workers = Math.min(options.concurrency, jobs.length);
		await Promise.all(Array.from({ length: workers }, worker));

		const { output, ...shown } = options;
		const report: MailEvalReport = {
			eval: "mail",
			startedAt,
			finishedAt: new Date().toISOString(),
			options: {
				...shown,
				models: models.map((model) => model ?? DEFAULT_LABEL),
			},
			runs,
		};
		mkdirSync(dirname(output), { recursive: true });
		writeFileSync(`${output}.json`, `${JSON.stringify(report, null, 2)}\n`);
		writeFileSync(`${output}.txt`, formatMailReport(report));
	},
	EVAL_TIMEOUT_MS,
);

/**
 * Runs one case: the triage, the reply when the case expects one, the deterministic checks and the judge. The
 * judge's cost is left for the caller, which knows its price.
 *
 * @param job `model` is `null` for the models the mail replies use.
 */
async function runCase(
	client: MessagesClient,
	job: { each: MailCase; model: ModelId | null; attempt: number },
	options: Pick<MailEvalOptions, "judgeModel" | "prices">,
): Promise<MailRunResult> {
	const { each, model, attempt } = job;
	const turn = meteredMessages(client);
	const judge = meteredMessages(client);
	const recorded: LlmUsage[] = [];
	const ledger: UsageLedger = {
		async record(usage) {
			recorded.push(usage);
		},
	};
	const mail = new AnthropicMailReplyModel({
		messages: turn.client,
		ledger,
		...(model === null ? {} : { triageModel: model, replyModel: model }),
	});
	const started = performance.now();
	const result: MailRunResult = {
		case: each.id,
		model: model ?? DEFAULT_LABEL,
		attempt,
		status: "error",
		failures: [],
		triage: null,
		reply: null,
		verdict: null,
		usage: turn.usage,
		cost: null,
		judgeUsage: judge.usage,
		judgeCost: null,
		durationMs: 0,
	};
	const finish = () => {
		result.cost = costOf(recorded, options.prices);
		result.durationMs = Math.round(performance.now() - started);
		return result;
	};
	const { thread, messageId } = caseThread(each);
	try {
		result.triage = await mail.triage({ ...CONTEXT, thread, messageId });
		if (each.expect.reply !== undefined) {
			result.reply = await mail.writeReply({
				...CONTEXT,
				thread,
				messageId,
				triage: result.triage,
				investigationAnswer: each.investigation_answer,
			});
		}
	} catch (error) {
		const stage = result.triage === null ? "仕分け" : "返信";
		if (!(error instanceof MailModelError) || error.kind === "failed") {
			result.failures = [`${stage}を実行できない: ${String(error)}`];
			return finish();
		}
		const findings =
			error.findings.length === 0 ? "" : `（${error.findings.join(", ")}）`;
		result.failures.push(
			`${stage}が ${error.kind} で失敗: ${error.message}${findings}`,
		);
	}
	const outputs = { triage: result.triage, reply: result.reply };
	result.failures.push(...scoreOutputs(each.expect, outputs));
	const points = expectedPoints(each.expect);
	if (result.triage !== null && (points.length > 0 || result.reply !== null)) {
		try {
			result.verdict = await judgeMail(
				judge.client,
				{
					thread,
					investigationAnswer: each.investigation_answer,
					repoQuestion: result.triage.repoQuestion,
					reply: result.reply?.body ?? null,
					points,
				},
				options.judgeModel,
			);
		} catch (error) {
			result.status = "error";
			result.failures.push(`judge が判定できない: ${String(error)}`);
			return finish();
		}
		result.failures.push(...verdictFailures(result.verdict));
	}
	result.status = result.failures.length === 0 ? "passed" : "failed";
	return finish();
}

/** Sums the cost of the recorded calls at `prices` or the known prices; `null` when a model's price is unknown. */
function costOf(
	recorded: readonly LlmUsage[],
	prices: MailEvalOptions["prices"],
): number | null {
	let total = 0;
	for (const usage of recorded) {
		const price = prices[usage.model] ?? modelPrice(usage.model);
		if (price === null) {
			return null;
		}
		total += costAtPrice(usage, price);
	}
	return total;
}
