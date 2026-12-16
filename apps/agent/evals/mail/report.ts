import type {
	MailTriage,
	WrittenMailReply,
} from "../../src/mail-replies/types";
import {
	count,
	dollars,
	passCount,
	passRate,
	sumCost,
	table,
} from "../conversation/report";
import { addUsage, type TokenUsage } from "../conversation/usage";
import type { MailVerdict } from "./judge";
import type { MailEvalOptions } from "./options";

/** One run of one mail case on one model. */
export interface MailRunResult {
	case: string;
	model: string;
	/** 1 for the first run of the case on the model, up to `--repeat`. */
	attempt: number;
	/** `error` when the run could not be scored: a Messages API call of the run or of the judge failed. */
	status: "passed" | "failed" | "error";
	/** What broke, one line each: the checks of score.ts, then the judge's findings. */
	failures: string[];
	/** `null` when the triage failed. */
	triage: MailTriage | null;
	/** `null` when the case writes no reply or writing it failed. */
	reply: WrittenMailReply | null;
	/** The judge's verdict; `null` when there was nothing to judge or the judge failed. */
	verdict: MailVerdict | null;
	/** The tokens of the triage and the reply. */
	usage: TokenUsage;
	/** Approximate US dollars of the triage and the reply; `null` when a model's price is unknown. */
	cost: number | null;
	/** The tokens of the judge. */
	judgeUsage: TokenUsage;
	/** Approximate US dollars of the judge; `null` when the judge model's price is unknown. */
	judgeCost: number | null;
	durationMs: number;
}

/** What the mail eval writes to apps/agent/evals/results/ as JSON. */
export interface MailEvalReport {
	eval: "mail";
	startedAt: string;
	finishedAt: string;
	options: Omit<MailEvalOptions, "output">;
	runs: MailRunResult[];
}

/**
 * Formats a report for the terminal as Markdown tables, as the other evals do: the pass rate and the judge's findings
 * per model, tokens and cost of the runs and of the judge, then per case, every failed run with its reasons, and
 * what every run wrote (summary, repo question, reply and what to check), for a person to read.
 */
export function formatMailReport(report: MailEvalReport): string {
	const { runs } = report;
	const models = [...new Set(runs.map((run) => run.model))];
	const cases = [...new Set(runs.map((run) => run.case))];
	const right = (columns: number) => Array.from({ length: columns }, () => "r");
	const byModel = (model: string, of: readonly MailRunResult[] = runs) =>
		of.filter((run) => run.model === model);

	const modelHeader = ["model", "正答", "捏造", "約束", "欠落"];
	const modelRows = models.map((model) => {
		const mine = byModel(model);
		return [
			model,
			passRate(mine),
			String(sum(mine.map((run) => run.verdict?.fabrications.length ?? 0))),
			String(sum(mine.map((run) => run.verdict?.commitments.length ?? 0))),
			String(sum(mine.map((run) => omissions(run.verdict)))),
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
				count(usage.input),
				count(usage.output),
				dollars(sumCost(theirs.flatMap(withJudgeCost))),
			];
		});
		return [id, ...cells];
	});

	const failed = runs.filter((run) => run.status !== "passed");
	return [
		"## model ごとの正答率と judge の指摘",
		table(modelHeader, modelRows, ["l", ...right(4)]),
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
		table(["ケース", ...caseHeader], caseRows, [
			"l",
			...right(caseHeader.length),
		]),
		`## 失敗（${failed.length} 件）`,
		failed.length === 0 ? "なし" : failed.map(failedRun).join("\n"),
		"## 書いたもの",
		runs.map(written).join("\n\n"),
	]
		.join("\n\n")
		.concat("\n");
}

function withJudgeCost(run: MailRunResult): { cost: number | null }[] {
	return [{ cost: run.cost }, { cost: run.judgeCost }];
}

function omissions(verdict: MailVerdict | null): number {
	return verdict?.points.filter((check) => !check.present).length ?? 0;
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function label(run: MailRunResult): string {
	const error = run.status === "error" ? "、エラー" : "";
	return `${run.case}（${run.model}、${run.attempt} 回目${error}）`;
}

function failedRun(run: MailRunResult): string {
	return [
		`- ${label(run)}`,
		...run.failures.map((failure) => `  - ${failure}`),
	].join("\n");
}

function written(run: MailRunResult): string {
	const { triage, reply } = run;
	const lines = [`### ${label(run)}`];
	if (triage === null) {
		lines.push("仕分け: （無し）");
	} else {
		lines.push(
			`仕分け: 対応 ${triage.needsReply}・質問 ${triage.productQuestion}・機密性 ${triage.sensitivity}`,
			`要約: ${triage.summary}`,
			`repo への質問:\n${quote(triage.repoQuestion ?? "（無し）")}`,
		);
	}
	if (reply !== null) {
		const checks =
			reply.checks.length === 0
				? "（無し）"
				: reply.checks.map((check) => `- ${check}`).join("\n");
		lines.push(`返信:\n${quote(reply.body)}`, `確かめること:\n${checks}`);
	}
	return lines.join("\n");
}

function quote(text: string): string {
	return text
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
}
