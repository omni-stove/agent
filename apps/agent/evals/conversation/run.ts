/**
 * Runs the conversation eval: `make eval-conversation ARGS="--model claude-sonnet-5-5 --repeat 3"`.
 *
 * Options:
 * - `--model <id>`: the model to run the cases on; repeat it to compare models side by side (default: the
 *   conversation's default model).
 * - `--repeat <n>`: runs each case n times per model, to see how much the answers vary (default 1).
 * - `--case <text>`: only the cases whose file name contains the text; may be repeated.
 * - `--aspect <id>`: only the cases of an aspect in aspects.json; may be repeated.
 * - `--concurrency <n>`: how many turns run at once (default 4).
 * - `--price <model>=<input>,<output>`: US dollars per million tokens, for a model the eval has no price for.
 *
 * It stops with a message when ANTHROPIC_API_KEY is not set. Otherwise it starts conversation.eval.ts through
 * vitest (which loads src/ as in the tests), then prints the report and where the results were written:
 * apps/agent/evals/results/conversation-<time>.json and .txt. It exits non-zero only when the eval could not
 * run; failed cases are in the report.
 *
 * Run with plain `node`: it imports nothing but Node's modules and types, which Node strips.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { EvalOptions, OPTIONS_ENV as OptionsEnv } from "./options";

const OPTIONS_ENV: typeof OptionsEnv = "EVAL_CONVERSATION_OPTIONS";
const appDir = join(import.meta.dirname, "../..");
const aspects = Object.keys(
	JSON.parse(readFileSync(join(import.meta.dirname, "aspects.json"), "utf8")),
);

function main(): number {
	if (!process.env.ANTHROPIC_API_KEY) {
		console.error(
			"ANTHROPIC_API_KEY が設定されていないため、会話の eval を止めました。Anthropic API のキーを環境変数に入れてから実行してください",
		);
		return 1;
	}
	let options: EvalOptions;
	try {
		options = readOptions();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 2;
	}
	const vitest = spawnSync(
		"pnpm",
		[
			"exec",
			"vitest",
			"run",
			"--config",
			"evals/vitest.config.ts",
			// The config includes every eval; the other evals would spend API calls on cases nobody asked for.
			"evals/conversation/conversation.eval.ts",
		],
		{
			cwd: appDir,
			stdio: "inherit",
			env: { ...process.env, [OPTIONS_ENV]: JSON.stringify(options) },
		},
	);
	if (vitest.error !== undefined) {
		console.error(`vitest を起動できませんでした: ${vitest.error.message}`);
		return 1;
	}
	const reportPath = `${options.output}.txt`;
	if (vitest.status !== 0 || !existsSync(reportPath)) {
		console.error(
			"会話の eval を最後まで実行できませんでした（上の vitest の出力を見てください）",
		);
		return vitest.status === 0 ? 1 : (vitest.status ?? 1);
	}
	console.log(`\n${readFileSync(reportPath, "utf8")}`);
	console.log(`詳細: ${options.output}.json`);
	return 0;
}

function readOptions(): EvalOptions {
	const { values, positionals } = parseArgs({
		options: {
			model: { type: "string", multiple: true },
			repeat: { type: "string" },
			case: { type: "string", multiple: true },
			aspect: { type: "string", multiple: true },
			concurrency: { type: "string" },
			price: { type: "string", multiple: true },
		},
		allowPositionals: true,
	});
	if (positionals.length > 0) {
		throw new Error(
			`使えない引数です: ${positionals.join(" ")}。--model や --repeat などのオプションで指定してください`,
		);
	}
	const positive = (
		value: string | undefined,
		name: string,
		fallback: number,
	) => {
		if (value === undefined) {
			return fallback;
		}
		const number = Number(value);
		if (!Number.isSafeInteger(number) || number < 1) {
			throw new Error(`--${name} は1以上の整数にしてください: ${value}`);
		}
		return number;
	};
	const unknown = (values.aspect ?? []).filter((id) => !aspects.includes(id));
	if (unknown.length > 0) {
		throw new Error(
			`--aspect に知らない観点があります: ${unknown.join(", ")}（${aspects.join(", ")} のどれか）`,
		);
	}
	const prices: EvalOptions["prices"] = {};
	for (const entry of values.price ?? []) {
		const match = /^([^=]+)=([\d.]+),([\d.]+)$/.exec(entry);
		if (match === null) {
			throw new Error(
				`--price は <model>=<input>,<output>（100 万トークンあたりの米ドル）で書いてください: ${entry}`,
			);
		}
		prices[match[1] as string] = {
			input: Number(match[2]),
			output: Number(match[3]),
		};
	}
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	return {
		models: values.model ?? [],
		repeat: positive(values.repeat, "repeat", 1),
		cases: values.case ?? [],
		aspects: values.aspect ?? [],
		concurrency: positive(values.concurrency, "concurrency", 4),
		output: join(appDir, "evals/results", `conversation-${stamp}`),
		prices,
	};
}

process.exitCode = main();
