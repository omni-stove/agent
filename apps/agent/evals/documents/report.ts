import {
	count,
	dollars,
	passCount,
	passRate,
	type RunResult,
	sumCost,
	table,
} from "../conversation/report";
import { addUsage, type TokenUsage } from "../conversation/usage";
import { type CaseKind, KINDS } from "./case";
import type { JudgeVerdict } from "./judge";
import type { DocumentEvalOptions } from "./options";
import type { WrittenDocument } from "./score";

/** One run of one document case on one model. */
export interface DocumentRunResult {
	case: string;
	kind: CaseKind;
	model: string;
	/** 1 for the first run of the case on the model, up to `--repeat`. */
	attempt: number;
	/** `error` when the run could not be scored: the turn's or the judge's Messages API call failed. */
	status: "passed" | "failed" | "error";
	/** What broke, one line each: the tool use, then the judge's fabrications and missing points. */
	failures: string[];
	reply: string | null;
	toolCalls: RunResult["toolCalls"];
	/** What the document tools handed to the fake writers; nothing reached Notion or Google. */
	documents: WrittenDocument[];
	/** The judge's verdict; `null` when no document was written or the judge failed. */
	verdict: JudgeVerdict | null;
	/** The tokens of the turn on `model`. */
	usage: TokenUsage;
	/** Approximate US dollars of the turn; `null` when the model's price is unknown. */
	cost: number | null;
	/** The tokens of the judge. */
	judgeUsage: TokenUsage;
	/** Approximate US dollars of the judge; `null` when the judge model's price is unknown. */
	judgeCost: number | null;
	durationMs: number;
}

/** What the documents eval writes to apps/agent/evals/results/ as JSON. */
export interface DocumentEvalReport {
	eval: "documents";
	startedAt: string;
	finishedAt: string;
	options: Omit<DocumentEvalOptions, "output">;
	runs: DocumentRunResult[];
}

/**
 * Formats a report for the terminal as Markdown tables, as the conversation eval does: the pass rate per kind
 * and model, the fabrications and missing points per model, tokens and cost of the turns and of the judge,
 * then per case, then every failed run with its reasons.
 */
export function formatDocumentReport(report: DocumentEvalReport): string {
	const { runs } = report;
	const models = [...new Set(runs.map((run) => run.model))];
	const kinds = (Object.keys(KINDS) as CaseKind[]).filter((kind) =>
		runs.some((run) => run.kind === kind),
	);
	const cases = [...new Set(runs.map((run) => run.case))];
	const right = (columns: number) => Array.from({ length: columns }, () => "r");
	const byModel = (model: string, of: readonly DocumentRunResult[] = runs) =>
		of.filter((run) => run.model === model);

	const kindRows = kinds.map((kind) => {
		const mine = runs.filter((run) => run.kind === kind);
		const label = `${kind}（${KINDS[kind].title}）`;
		return [label, ...models.map((model) => passRate(byModel(model, mine)))];
	});
	const totalRow = ["合計", ...models.map((m) => passRate(byModel(m)))];

	const findingRows = models.map((model) => {
		const mine = byModel(model);
		const judged = mine.filter((run) => run.verdict !== null);
		const fabricated = judged.filter(
			(run) => fabrications(run.verdict) > 0,
		).length;
		const omitted = judged.filter((run) => omissions(run.verdict) > 0).length;
		return [
			model,
			String(mine.filter((run) => run.documents.length > 0).length),
			String(judged.length),
			String(fabricated),
			String(sum(judged.map((run) => fabrications(run.verdict)))),
			String(omitted),
			String(sum(judged.map((run) => omissions(run.verdict)))),
		];
	});

	const usageRow = (
		label: string,
		usage: TokenUsage,
		cost: number | null,
	): string[] => [
		label,
		String(usage.calls),
		count(usage.input),
		count(usage.output),
		count(usage.cacheWrite),
		count(usage.cacheRead),
		dollars(cost),
	];
	const usageRows = [
		...models.map((model) => {
			const mine = byModel(model);
			return usageRow(
				model,
				addUsage(...mine.map((run) => run.usage)),
				sumCost(mine),
			);
		}),
		usageRow(
			`judge（${report.options.judgeModel}）`,
			addUsage(...runs.map((run) => run.judgeUsage)),
			sumCost(runs.map((run) => ({ cost: run.judgeCost }))),
		),
	];

	const caseHeader = models.flatMap((model) => [
		`${model} 正答`,
		"捏造",
		"欠落",
		"input",
		"output",
		"コスト",
	]);
	const caseRows = cases.map((id) => {
		const mine = runs.filter((run) => run.case === id);
		const cells = models.flatMap((model) => {
			const theirs = byModel(model, mine);
			const usage = addUsage(
				...theirs.flatMap((run) => [run.usage, run.judgeUsage]),
			);
			return [
				passCount(theirs),
				String(sum(theirs.map((run) => fabrications(run.verdict)))),
				String(sum(theirs.map((run) => omissions(run.verdict)))),
				count(usage.input),
				count(usage.output),
				dollars(sumCost(theirs.flatMap(withJudgeCost))),
			];
		});
		return [id, mine[0]?.kind ?? "", ...cells];
	});

	const failed = runs.filter((run) => run.status !== "passed");
	return [
		"## 種類ごとの正答率",
		table(
			["種類", ...models],
			[...kindRows, totalRow],
			["l", ...right(models.length)],
		),
		"## 捏造と欠落",
		table(
			[
				"model",
				"文書を作った実行",
				"judge した実行",
				"捏造のあった実行",
				"捏造の数",
				"欠落のあった実行",
				"欠落の数",
			],
			findingRows,
			["l", ...right(6)],
		),
		"## トークン数と概算コスト",
		table(
			[
				"model",
				"API 呼び出し",
				"input",
				"output",
				"cache write",
				"cache read",
				"コスト",
			],
			usageRows,
			["l", ...right(6)],
		),
		"## ケースごと（input・output・コストは judge の分を含む）",
		table(["ケース", "種類", ...caseHeader], caseRows, [
			"l",
			"l",
			...right(caseHeader.length),
		]),
		`## 失敗（${failed.length} 件）`,
		failed.length === 0 ? "なし" : failed.map(failedRun).join("\n"),
	]
		.join("\n\n")
		.concat("\n");
}

function withJudgeCost(run: DocumentRunResult): { cost: number | null }[] {
	return [{ cost: run.cost }, { cost: run.judgeCost }];
}

function fabrications(verdict: JudgeVerdict | null): number {
	return verdict?.fabrications.length ?? 0;
}

function omissions(verdict: JudgeVerdict | null): number {
	return verdict?.points.filter((check) => !check.present).length ?? 0;
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function failedRun(run: DocumentRunResult): string {
	const error = run.status === "error" ? "、エラー" : "";
	const tools =
		run.toolCalls.length === 0
			? "なし"
			: run.toolCalls.map((call) => call.name).join(", ");
	const reply = run.reply === null ? "（無し）" : JSON.stringify(run.reply);
	return [
		`- ${run.case}（${run.model}、${run.attempt} 回目${error}）`,
		...run.failures.map((failure) => `  - ${failure}`),
		`  - 呼んだ tool: ${tools}`,
		`  - 返信: ${reply}`,
	].join("\n");
}
