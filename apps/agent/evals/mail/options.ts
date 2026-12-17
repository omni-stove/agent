import { parseEvalOptions } from "../conversation/options";
import type { ModelPrice } from "../conversation/usage";
import { DEFAULT_JUDGE_MODEL } from "./judge";

/** The environment variable mail/run.ts hands the options to mail.eval.ts in, as JSON. */
export const OPTIONS_ENV = "EVAL_MAIL_OPTIONS";

/** How the mail eval is run, as given on the command line of `make eval-mail`. */
export interface MailEvalOptions {
	/**
	 * The models to run every case on, both the triage and the reply, in the order of the report's columns. Empty for
	 * the models the mail replies use.
	 */
	models: string[];
	/** How many times each case is run per model. */
	repeat: number;
	/** Only the cases whose ID contains one of these; empty for all. */
	cases: string[];
	/** How many cases run at once. */
	concurrency: number;
	/** The model that judges the outputs; blank in the JSON for {@link DEFAULT_JUDGE_MODEL}. */
	judgeModel: string;
	/** The path of the result files without the extension (`.json` and `.txt` are written). */
	output: string;
	/** Prices for models the eval does not know, keyed by model; the judge's model included. */
	prices: Record<string, ModelPrice>;
}

/**
 * Reads {@link MailEvalOptions} from the JSON run.ts puts in {@link OPTIONS_ENV}, with the conversation eval's checks
 * for the options both evals share.
 *
 * @param fallbackOutput The output path when the JSON gives none (the eval was started without run.ts).
 * @throws If a field has the wrong type or `repeat` or `concurrency` is not a positive integer.
 */
export function parseMailEvalOptions(
	json: string | undefined,
	fallbackOutput: string,
): MailEvalOptions {
	const raw: Record<string, unknown> =
		json === undefined || json === "" ? {} : JSON.parse(json);
	const { judgeModel, ...shared } = raw;
	const { aspects: _aspects, ...common } = parseEvalOptions(
		JSON.stringify(shared),
		fallbackOutput,
	);
	if (judgeModel !== undefined && typeof judgeModel !== "string") {
		throw new Error("judgeModel は文字列にしてください");
	}
	return {
		...common,
		judgeModel:
			typeof judgeModel === "string" && judgeModel !== ""
				? judgeModel
				: DEFAULT_JUDGE_MODEL,
	};
}
