import { dictionary, type Locale } from "../../i18n/locale";
import { ToolError } from "../errors";

/** What a settings tool that sets or removes one thing does with it. */
export type SetOrRemove = "set" | "remove";

const ACTIONS: readonly SetOrRemove[] = ["set", "remove"];

const words = dictionary({
	ja: {
		actionInvalid: (value: string) =>
			`action は set・remove のどちらかで指定してください: ${value}`,
	},
	en: {
		actionInvalid: (value: string) => `Give action as set or remove: ${value}`,
	},
});

/**
 * Builds the `action` property of the input schema of a tool that sets or removes one thing.
 *
 * @param description What each action does, shown to the model.
 */
export function actionProperty(description: string) {
	return { type: "string", enum: [...ACTIONS], description } as const;
}

/**
 * Reads the `action` the model sent to a tool that sets or removes one thing.
 *
 * @throws {ToolError} When it is neither `set` nor `remove`, with a reason that lists both, so that the model calls
 *   again (not final).
 */
export function setOrRemove(value: unknown, locale: Locale): SetOrRemove {
	const action = ACTIONS.find((each) => each === value);
	if (action === undefined) {
		throw new ToolError(
			words(locale).actionInvalid(String(JSON.stringify(value))),
		);
	}
	return action;
}
