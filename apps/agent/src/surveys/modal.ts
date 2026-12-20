import {
	CardText,
	Modal,
	type ModalElement,
	Select,
	SelectOption,
	TextInput,
} from "chat";
import {
	pickedOption,
	slackModalSelections,
	unpickedOption,
} from "../chat/platforms/slack-multi-select";
import type { Locale } from "../i18n/locale";
import { formatSurveyTime, inertText } from "./card";
import { surveyCardWords } from "./card-messages";
import { SURVEY_CHOICES_FIELD } from "./fields";
import type {
	Survey,
	SurveyAnswer,
	SurveyAnswerInput,
	SurveyAnswerOutcome,
	SurveyAnswerType,
} from "./types";

/** The callback ID of {@link answerModal}. */
export const SURVEY_ANSWER_MODAL = "survey_answer";

/** The ID of the modal's select of one option. */
export const SURVEY_CHOICE_FIELD = "survey_choice";

/** The ID of the modal's input of a free text answer. */
export const SURVEY_TEXT_FIELD = "survey_text";

export { SURVEY_CHOICES_FIELD };

/** The most characters a free text answer may have: the limit of a Slack text input, which also refuses a longer initial value. */
export const MAX_ANSWER_LENGTH = 3000;

// Slack refuses a longer text of an option.
const OPTION_LABEL_MAX_LENGTH = 75;
const INDEX = /^\d+$/;

/** The field each way of answering is given in. */
const FIELD_OF: Readonly<Record<SurveyAnswerType, string>> = {
	single: SURVEY_CHOICE_FIELD,
	multiple: SURVEY_CHOICES_FIELD,
	free_text: SURVEY_TEXT_FIELD,
};

/**
 * Builds the modal in which one person asked answers `survey`: the question, its deadline and how the results are
 * shown, and an input that fits how it is answered (a select of one option, a select of many, or a text input),
 * starting as `previous`, their earlier answer, if any. Its private metadata carries the question and its options as
 * they were when it opened ({@link parseAnswerModalMetadata}); read the answer submitted with {@link readAnswerModal}.
 *
 * The select of many is a select the Slack adapter turns into one (`withMultiSelects`); the options chosen before are
 * marked with `pickedOption`.
 */
export function answerModal(input: {
	survey: Survey;
	previous: SurveyAnswer | null;
}): ModalElement {
	const { survey, previous } = input;
	const words = surveyCardWords(survey.locale).modal;
	const chosen = new Set(previous?.choices ?? []);
	const options = (pick: (index: number) => string) =>
		survey.options.map((option, index) =>
			SelectOption({ label: optionLabel(option), value: pick(index) }),
		);
	const field = (() => {
		switch (survey.answerType) {
			case "single": {
				const initial = survey.options.findIndex((option) =>
					chosen.has(option),
				);
				return Select({
					id: SURVEY_CHOICE_FIELD,
					label: words.single,
					options: options(String),
					...(initial === -1 ? {} : { initialOption: String(initial) }),
				});
			}
			case "multiple":
				return Select({
					id: SURVEY_CHOICES_FIELD,
					label: words.multiple,
					options: options((index) =>
						chosen.has(survey.options[index])
							? pickedOption(String(index))
							: String(index),
					),
				});
			case "free_text":
				return TextInput({
					id: SURVEY_TEXT_FIELD,
					label: words.text,
					multiline: true,
					maxLength: MAX_ANSWER_LENGTH,
					placeholder: words.textPlaceholder,
					...(previous === null || previous.text === null
						? {}
						: { initialValue: previous.text.slice(0, MAX_ANSWER_LENGTH) }),
				});
		}
	})();
	return Modal({
		callbackId: SURVEY_ANSWER_MODAL,
		title: words.title,
		submitLabel: words.submit,
		closeLabel: words.close,
		privateMetadata: JSON.stringify({
			surveyId: survey.id,
			options: optionsFingerprint(survey.options),
		}),
		children: [
			CardText(
				[
					inertText(survey.question),
					"",
					words.deadline(
						formatSurveyTime(survey.deadlineAt, survey.locale, survey.timeZone),
					),
					survey.visibility === "named" ? words.namedNote : words.aggregateNote,
					...(previous === null ? [] : [words.previous]),
				].join("\n"),
			),
			field,
		],
	});
}

/**
 * Reads the private metadata of {@link answerModal}: the question, and the fingerprint of its options when it opened.
 *
 * @returns `null` if it does not parse.
 */
export function parseAnswerModalMetadata(
	metadata: string | undefined,
): { surveyId: number; options: string } | null {
	let parsed: unknown;
	try {
		parsed = metadata === undefined ? null : JSON.parse(metadata);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { surveyId, options } = parsed as Record<string, unknown>;
	return typeof surveyId === "number" &&
		Number.isSafeInteger(surveyId) &&
		typeof options === "string"
		? { surveyId, options }
		: null;
}

/**
 * Reads the answer submitted in {@link answerModal} for `survey` as it now is.
 *
 * The choices of a select of many are read from the submit's raw Slack payload (`slackModalSelections`), as the Chat
 * SDK's values hold one value per input.
 *
 * @param submitted The submit's private metadata, values and raw payload, as the Chat SDK gives them.
 * @returns The answer, its choices in the order of the options; or the errors to show at the modal's fields when
 *   nothing was chosen, a choice is not one of the options, the free text is blank or too long, or the options changed
 *   since the modal opened.
 */
export function readAnswerModal(
	survey: Survey,
	submitted: {
		privateMetadata?: string;
		values: Readonly<Record<string, string | undefined>>;
		raw?: unknown;
	},
):
	| { kind: "answer"; answer: SurveyAnswerInput }
	| { kind: "errors"; errors: Record<string, string> } {
	const refusals = surveyCardWords(survey.locale).refusals;
	const metadata = parseAnswerModalMetadata(submitted.privateMetadata);
	const field = submittedField(survey.answerType, submitted);
	const refuse = (reason: string) => ({
		kind: "errors" as const,
		errors: { [field]: reason },
	});
	if (
		metadata === null ||
		metadata.surveyId !== survey.id ||
		metadata.options !== optionsFingerprint(survey.options) ||
		field !== FIELD_OF[survey.answerType]
	) {
		return refuse(refusals.optionsChanged);
	}
	switch (survey.answerType) {
		case "free_text": {
			const text = submitted.values[SURVEY_TEXT_FIELD]?.trim() ?? "";
			if (text === "") {
				return refuse(refusals.blankText);
			}
			if (text.length > MAX_ANSWER_LENGTH) {
				return refuse(refusals.tooLong(MAX_ANSWER_LENGTH));
			}
			return { kind: "answer", answer: { text } };
		}
		case "single": {
			const value = submitted.values[SURVEY_CHOICE_FIELD];
			if (value === undefined || value === "") {
				return refuse(refusals.noChoice);
			}
			const indices = optionIndices([value], survey.options);
			return indices === null
				? refuse(refusals.unknownChoice)
				: { kind: "answer", answer: { choices: [survey.options[indices[0]]] } };
		}
		case "multiple": {
			const values =
				slackModalSelections(submitted.raw, SURVEY_CHOICES_FIELD) ?? [];
			if (values.length === 0) {
				return refuse(refusals.noChoice);
			}
			const indices = optionIndices(values, survey.options);
			return indices === null
				? refuse(refusals.unknownChoice)
				: {
						kind: "answer",
						answer: { choices: indices.map((index) => survey.options[index]) },
					};
		}
	}
}

/**
 * Returns what to show the person who submitted {@link answerModal} when their answer was not recorded, at the field
 * the answer was given in.
 *
 * @returns `null` for `recorded`.
 */
export function answerRefusal(
	outcome: SurveyAnswerOutcome,
	survey: Pick<Survey, "answerType">,
	locale: Locale,
): Record<string, string> | null {
	const refusals = surveyCardWords(locale).refusals;
	const reason = {
		recorded: null,
		not_found: refusals.notFound,
		not_open: refusals.notOpen,
		not_target: refusals.notTarget,
		invalid: refusals.invalid,
	}[outcome.kind];
	return reason === null ? null : { [FIELD_OF[survey.answerType]]: reason };
}

/** The field the submit has its answer in, or else the one `answerType` is answered in. */
function submittedField(
	answerType: SurveyAnswerType,
	submitted: {
		values: Readonly<Record<string, string | undefined>>;
		raw?: unknown;
	},
): string {
	const fields = [SURVEY_CHOICE_FIELD, SURVEY_TEXT_FIELD];
	return (
		fields.find((field) => submitted.values[field] !== undefined) ??
		(slackModalSelections(submitted.raw, SURVEY_CHOICES_FIELD) === null
			? FIELD_OF[answerType]
			: SURVEY_CHOICES_FIELD)
	);
}

/**
 * Returns the indices of the options `values` name, distinct and in the order of the options; `null` when any is not
 * the index of one.
 */
function optionIndices(
	values: readonly string[],
	options: readonly string[],
): number[] | null {
	const indices = new Set<number>();
	for (const value of values) {
		const plain = unpickedOption(value);
		const index = INDEX.test(plain) ? Number(plain) : -1;
		if (index < 0 || index >= options.length) {
			return null;
		}
		indices.add(index);
	}
	return [...indices].sort((a, b) => a - b);
}

function optionLabel(option: string): string {
	return option.length <= OPTION_LABEL_MAX_LENGTH
		? option
		: `${option.slice(0, OPTION_LABEL_MAX_LENGTH - 1)}…`;
}

/**
 * Returns a short digest of `options` (FNV-1a), which the modal carries so that a submit after the options changed is
 * not read against the new ones: the options are given by their positions.
 */
function optionsFingerprint(options: readonly string[]): string {
	let hash = 0x811c9dc5;
	for (const char of JSON.stringify(options)) {
		hash ^= char.codePointAt(0) ?? 0;
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16);
}
