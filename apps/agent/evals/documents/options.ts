import { parseEvalOptions } from "../conversation/options";
import type { ModelPrice } from "../conversation/usage";
import { DEFAULT_JUDGE_MODEL } from "./judge";

/** The environment variable documents/run.ts hands the options to documents.eval.ts in, as JSON. */
export const OPTIONS_ENV = "EVAL_DOCUMENTS_OPTIONS";

/** How the documents eval is run, as given on the command line of `make eval-documents`. */
export interface DocumentEvalOptions {
	/** The models to run every case on, in the order of the report's columns. Empty for the conversation's default. */
	models: string[];
	/** How many times each case is run per model. */
	repeat: number;
	/** Only the cases whose ID contains one of these; empty for all. */
	cases: string[];
	/** Only the cases of these kinds (kinds.json); empty for all. */
	kinds: string[];
	/** How many turns run at once. */
	concurrency: number;
	/** The model that judges the documents; blank in the JSON for {@link DEFAULT_JUDGE_MODEL}. */
	judgeModel: string;
	/** The path of the result files without the extension (`.json` and `.txt` are written). */
	output: string;
	/** Prices for models the eval does not know, keyed by model; the judge's model included. */
	prices: Record<string, ModelPrice>;
}

/**
 * Reads {@link DocumentEvalOptions} from the JSON run.ts puts in {@link OPTIONS_ENV}, with the conversation
 * eval's checks for the options both evals share.
 *
 * @param fallbackOutput The output path when the JSON gives none (the eval was started without run.ts).
 * @throws If a field has the wrong type or `repeat` or `concurrency` is not a positive integer.
 */
export function parseDocumentEvalOptions(
	json: string | undefined,
	fallbackOutput: string,
): DocumentEvalOptions {
	const raw: Record<string, unknown> =
		json === undefined || json === "" ? {} : JSON.parse(json);
	const { kinds, judgeModel, ...shared } = raw;
	const { aspects: _aspects, ...common } = parseEvalOptions(
		JSON.stringify(shared),
		fallbackOutput,
	);
	if (
		kinds !== undefined &&
		(!Array.isArray(kinds) || !kinds.every((kind) => typeof kind === "string"))
	) {
		throw new Error("kinds は文字列の配列にしてください");
	}
	if (judgeModel !== undefined && typeof judgeModel !== "string") {
		throw new Error("judgeModel は文字列にしてください");
	}
	return {
		...common,
		kinds: (kinds as string[] | undefined) ?? [],
		judgeModel:
			typeof judgeModel === "string" && judgeModel !== ""
				? judgeModel
				: DEFAULT_JUDGE_MODEL,
	};
}
