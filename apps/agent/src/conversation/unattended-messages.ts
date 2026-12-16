import { dictionary } from "../i18n/locale";

/** The words of the refusals `unattendedTools` hands the model, in one language. */
export interface UnattendedWords {
	/** An operation of `tool` that a run no one watches may not use, and those it may. */
	operationRefused: (
		tool: string,
		operation: string,
		allowed: readonly string[],
	) => string;
	/** Fields of `tool`'s input that a run no one watches may not pass, and those it may. */
	fieldsRefused: (
		tool: string,
		fields: readonly string[],
		allowed: readonly string[],
	) => string;
}

/**
 * The words of the refusals in each language.
 *
 * @example
 *   unattendedWords(locale).operationRefused("calendar", "create", ["list"]);
 */
export const unattendedWords = dictionary<UnattendedWords>({
	ja: {
		operationRefused: (tool, operation, allowed) =>
			`人の見ていない実行では ${tool} の ${operation} は使えません。使えるのは ${allowed.join("・")} だけです`,
		fieldsRefused: (tool, fields, allowed) =>
			`人の見ていない実行では ${tool} に ${fields.join("・")} は渡せません。渡せるのは ${allowed.join("・")} だけです`,
	},
	en: {
		operationRefused: (tool, operation, allowed) =>
			`${tool}'s ${operation} cannot be used in a run no one watches; only ${allowed.join(", ")} can.`,
		fieldsRefused: (tool, fields, allowed) =>
			`${fields.join(", ")} cannot be given to ${tool} in a run no one watches; only ${allowed.join(", ")} can.`,
	},
});
