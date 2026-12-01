import type { GitHubCall } from "../../src/questions/thread.test-helper";
import { ASPECTS, type AspectId } from "./case";
import type { FakeEffect } from "./fixture";
import type { EvalOptions } from "./options";
import { addUsage, type TokenUsage } from "./usage";

/** One run of one case on one model. */
export interface RunResult {
	case: string;
	aspect: AspectId;
	model: string;
	/** 1 for the first run of the case on the model, up to `--repeat`. */
	attempt: number;
	/** `error` when the turn could not be scored: the Messages API failed or the case's state could not be built. */
	status: "passed" | "failed" | "error";
	/** What broke, one line each; for `error`, the error. */
	failures: string[];
	reply: string | null;
	toolCalls: {
		name: string;
		input: unknown;
		output: unknown;
		error: string | null;
	}[];
	/** What the tools did to the fake GitHub; nothing reached GitHub. */
	github: GitHubCall[];
	/** What the tools did to the other fakes. */
	effects: FakeEffect[];
	usage: TokenUsage;
	/** Approximate US dollars; `null` when the model's price is unknown. */
	cost: number | null;
	durationMs: number;
}

/** What the eval writes to apps/agent/evals/results/ as JSON. */
export interface EvalReport {
	eval: "conversation";
	startedAt: string;
	finishedAt: string;
	options: Omit<EvalOptions, "output">;
	runs: RunResult[];
}

/**
 * Formats a report for the terminal (as Markdown tables, which also paste into a pull request): the pass rate
 * per aspect and model, tokens and cost per model, then per case, then every failed run with its reasons.
 */
export function formatReport(report: EvalReport): string {
	const { runs } = report;
	const models = [...new Set(runs.map((run) => run.model))];
	const aspects = (Object.keys(ASPECTS) as AspectId[]).filter((aspect) =>
		runs.some((run) => run.aspect === aspect),
	);
	const cases = [...new Set(runs.map((run) => run.case))];
	const right = (columns: number) => Array.from({ length: columns }, () => "r");
	const byModel = (model: string, of: readonly RunResult[] = runs) =>
		of.filter((run) => run.model === model);

	const aspectRows = aspects.map((aspect) => {
		const mine = runs.filter((run) => run.aspect === aspect);
		const label = `${aspect}（${ASPECTS[aspect].title}）`;
		return [label, ...models.map((model) => passRate(byModel(model, mine)))];
	});
	const totalRow = ["合計", ...models.map((m) => passRate(byModel(m)))];

	const usageRows = models.map((model) => {
		const mine = byModel(model);
		const usage = addUsage(...mine.map((run) => run.usage));
		return [
			model,
			String(usage.calls),
			count(usage.input),
			count(usage.output),
			count(usage.cacheWrite),
			count(usage.cacheRead),
			dollars(sumCost(mine)),
		];
	});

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
			const usage = addUsage(...theirs.map((run) => run.usage));
			return [
				passCount(theirs),
				count(usage.input),
				count(usage.output),
				dollars(sumCost(theirs)),
			];
		});
		return [id, mine[0]?.aspect ?? "", ...cells];
	});

	const failed = runs.filter((run) => run.status !== "passed");
	return [
		"## 観点ごとの正答率",
		table(
			["観点", ...models],
			[...aspectRows, totalRow],
			["l", ...right(models.length)],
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
		"## ケースごと",
		table(["ケース", "観点", ...caseHeader], caseRows, [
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

function failedRun(run: RunResult): string {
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

/** Returns `passed/total (percent%)` of `runs`, or `-` when there are none. */
export function passRate(runs: readonly Pick<RunResult, "status">[]): string {
	if (runs.length === 0) {
		return "-";
	}
	const passed = runs.filter((run) => run.status === "passed").length;
	const percent = Math.round((passed / runs.length) * 100);
	return `${passed}/${runs.length} (${percent}%)`;
}

/** Returns `passed/total` of `runs` with the number of errors, or `-` when there are none. */
export function passCount(
	runs: readonly Pick<RunResult, "status">[],
): string {
	if (runs.length === 0) {
		return "-";
	}
	const passed = runs.filter((run) => run.status === "passed").length;
	const errors = runs.filter((run) => run.status === "error").length;
	const note = errors > 0 ? ` (エラー ${errors})` : "";
	return `${passed}/${runs.length}${note}`;
}

/** Returns the total cost of `runs`, or `null` when one of them has no price. */
export function sumCost(
	runs: readonly Pick<RunResult, "cost">[],
): number | null {
	let total = 0;
	for (const run of runs) {
		if (run.cost === null) {
			return null;
		}
		total += run.cost;
	}
	return total;
}

/** Formats a token count with thousands separators. */
export function count(tokens: number): string {
	return tokens.toLocaleString("en-US");
}

/** Formats a cost in US dollars, or `-` when it is unknown. */
export function dollars(cost: number | null): string {
	return cost === null ? "-" : `$${cost.toFixed(4)}`;
}

/**
 * Renders a Markdown table padded so that the columns line up in a terminal, full-width characters counted as
 * two.
 *
 * @param align `l` or `r` per column; `r` right-aligns the column (for numbers).
 */
export function table(
	header: readonly string[],
	rows: readonly (readonly string[])[],
	align: readonly string[],
): string {
	const widths = header.map((cell, column) =>
		Math.max(
			3,
			displayWidth(cell),
			...rows.map((row) => displayWidth(row[column] ?? "")),
		),
	);
	const right = (column: number) => align[column] === "r";
	const pad = (cell: string, column: number) => {
		const width = widths[column] ?? 0;
		const space = " ".repeat(width - displayWidth(cell));
		return right(column) ? `${space}${cell}` : `${cell}${space}`;
	};
	const line = (cells: readonly string[]) => {
		const padded = header.map((_, column) => pad(cells[column] ?? "", column));
		return `| ${padded.join(" | ")} |`;
	};
	const rules = widths.map((width, column) =>
		right(column) ? `${"-".repeat(width - 1)}:` : "-".repeat(width),
	);
	return [line(header), `| ${rules.join(" | ")} |`, ...rows.map(line)].join(
		"\n",
	);
}

/** Returns how many terminal columns `text` takes: East Asian wide and full-width characters take two. */
export function displayWidth(text: string): number {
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
