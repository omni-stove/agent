import type { ModelPrice } from "./usage";

/** The environment variable run.ts hands the options to conversation.eval.ts in, as JSON. */
export const OPTIONS_ENV = "EVAL_CONVERSATION_OPTIONS";

/** How the conversation eval is run, as given on the command line of `make eval-conversation`. */
export interface EvalOptions {
	/** The models to run every case on, in the order of the report's columns. Empty for the conversation's default. */
	models: string[];
	/** How many times each case is run per model, to see how much the answers vary. */
	repeat: number;
	/** Only the cases whose ID contains one of these; empty for all. */
	cases: string[];
	/** Only the cases of these aspects; empty for all. */
	aspects: string[];
	/** How many turns run at once. */
	concurrency: number;
	/** The path of the result files without the extension (`.json` and `.txt` are written). */
	output: string;
	/** Prices for models the eval does not know, keyed by model. */
	prices: Record<string, ModelPrice>;
}

/**
 * Reads {@link EvalOptions} from the JSON run.ts puts in {@link OPTIONS_ENV}.
 *
 * @param fallbackOutput The output path when the JSON gives none (the eval was started without run.ts).
 * @throws If a field has the wrong type or `repeat` or `concurrency` is not a positive integer.
 */
export function parseEvalOptions(
	json: string | undefined,
	fallbackOutput: string,
): EvalOptions {
	const raw: Partial<Record<keyof EvalOptions, unknown>> =
		json === undefined || json === "" ? {} : JSON.parse(json);
	const strings = (value: unknown, name: string): string[] => {
		if (value === undefined) {
			return [];
		}
		if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
			throw new Error(`${name} は文字列の配列にしてください`);
		}
		return value;
	};
	const positive = (value: unknown, name: string, fallback: number) => {
		if (value === undefined) {
			return fallback;
		}
		if (!Number.isSafeInteger(value) || (value as number) < 1) {
			throw new Error(`${name} は1以上の整数にしてください`);
		}
		return value as number;
	};
	const prices: Record<string, ModelPrice> = {};
	if (raw.prices !== undefined) {
		if (typeof raw.prices !== "object" || raw.prices === null) {
			throw new Error("prices はオブジェクトにしてください");
		}
		for (const [model, price] of Object.entries(raw.prices)) {
			const { input, output } = (price ?? {}) as Partial<ModelPrice>;
			if (typeof input !== "number" || typeof output !== "number") {
				throw new Error(
					`${model} の価格は input と output の数で書いてください`,
				);
			}
			prices[model] = { input, output };
		}
	}
	return {
		models: strings(raw.models, "models"),
		repeat: positive(raw.repeat, "repeat", 1),
		cases: strings(raw.cases, "cases"),
		aspects: strings(raw.aspects, "aspects"),
		concurrency: positive(raw.concurrency, "concurrency", 4),
		output:
			typeof raw.output === "string" && raw.output !== ""
				? raw.output
				: fallbackOutput,
		prices,
	};
}
