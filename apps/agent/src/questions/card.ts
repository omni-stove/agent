import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import { chatPlatform } from "../chat/platforms";
import type { Locale } from "../i18n/locale";
import type { ChatUser, QuestionRecord, RequestRecord } from "../types";
import { questionWords } from "./messages";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

/** Every action ID on a question card starts with this, so the action handler can tell its buttons apart. */
export const QUESTION_ACTION_PREFIX = "question:";

/**
 * What a question card's button asks for, carried in the button's value as JSON.
 *
 * - `option`: choose `option` for `question`.
 * - `delegate`: leave `question` to the agent ("任せる").
 * - `delegate_rest`: leave every unanswered question of the request to the agent ("残りは全部任せる").
 * - `resend`: post the answers to the parent issue again after that failed.
 */
export type QuestionActionPayload =
	| { kind: "option"; request: number; question: string; option: string }
	| { kind: "delegate"; request: number; question: string }
	| { kind: "delegate_rest"; request: number }
	| { kind: "resend"; request: number };

/**
 * Builds the card that asks a request's questions, and that replaces itself as they are answered.
 *
 * Each unanswered question gets a button per option (the recommended one labelled 「（推奨）」) and 「任せる」;
 * an answered one shows the answer and who gave it. While questions remain, the card ends with 「残りは全部任せる」
 * and a note that other ideas can be replied in the thread. Once all are answered it says the answers went to
 * the parent issue, or offers 「送り直す」 if that failed (the request is still `waiting`).
 *
 * Button action IDs start with {@link QUESTION_ACTION_PREFIX} and are unique within the card, as Slack
 * requires; the button's value is a {@link QuestionActionPayload} (read it with {@link parseQuestionAction}).
 *
 * @param request The request the questions belong to; its status decides the footer.
 * @param questions The request's questions in the planner's order.
 * @param locale The thread's language, which the card's own words are in.
 * @feature answer_question
 */
export function questionCard(
	request: RequestRecord,
	questions: readonly QuestionRecord[],
	locale: Locale,
): CardElement {
	const words = questionWords(locale);
	const children: CardPart[] = [];
	const accepting = request.status === "waiting";
	for (const [index, question] of questions.entries()) {
		if (index > 0) {
			children.push(Divider());
		}
		children.push(CardText(`❓ ${question.question}`));
		const descriptions = question.options
			.filter((option) => option.description.trim() !== "")
			.map((option) => `• ${option.label}: ${option.description}`);
		if (descriptions.length > 0) {
			children.push(CardText(descriptions.join("\n")));
		}
		if (question.answer !== null) {
			children.push(CardText(`✅ ${answerLine(question, locale)}`));
		} else if (accepting) {
			children.push(
				Actions(questionButtons(request.id, index, question, locale)),
			);
		}
	}
	const unanswered = questions.filter((question) => question.answer === null);
	children.push(Divider());
	if (!accepting) {
		children.push(CardText(words.closedNote(request.status)));
	} else if (unanswered.length > 0) {
		children.push(
			CardText(words.replyOtherIdea),
			Actions([
				button("rest", words.delegateRest, {
					kind: "delegate_rest",
					request: request.id,
				}),
			]),
		);
	} else {
		children.push(
			CardText(words.answersNotPosted),
			Actions([
				button(
					"resend",
					words.resend,
					{ kind: "resend", request: request.id },
					"primary",
				),
			]),
		);
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: words.cardTitle, children }) as CardElement;
}

/**
 * Reads the payload of a question card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a question card's button or its value is malformed
 *   (a card from an older version, or a forged request).
 */
export function parseQuestionAction(
	actionId: string,
	value: string | undefined,
): QuestionActionPayload | null {
	if (!actionId.startsWith(QUESTION_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const payload = parsed as Record<string, unknown>;
	const request = payload.request;
	if (typeof request !== "number" || !Number.isSafeInteger(request)) {
		return null;
	}
	const isId = (id: unknown): id is string =>
		typeof id === "string" && id !== "";
	switch (payload.kind) {
		case "option":
			return isId(payload.question) && isId(payload.option)
				? {
						kind: "option",
						request,
						question: payload.question,
						option: payload.option,
					}
				: null;
		case "delegate":
			return isId(payload.question)
				? { kind: "delegate", request, question: payload.question }
				: null;
		case "delegate_rest":
		case "resend":
			return { kind: payload.kind, request };
		default:
			return null;
	}
}

/**
 * Returns how a chat message mentions `user`, as their platform writes it. A user of a platform the agent no
 * longer talks on is written as their bare ID, which names them without notifying anyone.
 */
export function mention(user: ChatUser): string {
	return chatPlatform(user.platform)?.mention(user.userId) ?? user.userId;
}

/**
 * Describes an answered question's answer in one line, e.g. 「A: 置き換える（<@U1>・agent に任せた）」.
 *
 * @param locale The language of the words around the answer.
 * @throws If the question is unanswered.
 */
export function answerLine(question: QuestionRecord, locale: Locale): string {
	const { answer } = question;
	if (answer === null) {
		throw new Error(`question ${question.questionId} is not answered`);
	}
	const chosen =
		answer.optionId === null
			? (answer.text ?? "")
			: (question.options.find((option) => option.id === answer.optionId)
					?.label ?? answer.optionId);
	return questionWords(locale).answered(
		chosen,
		mention(answer.answeredBy),
		answer.delegated,
	);
}

function questionButtons(
	requestId: number,
	index: number,
	question: QuestionRecord,
	locale: Locale,
) {
	const words = questionWords(locale);
	const options = question.options.map((option, optionIndex) => {
		const recommended = option.id === question.recommended;
		return button(
			`${index}:${optionIndex}`,
			recommended ? words.recommended(option.label) : option.label,
			{
				kind: "option",
				request: requestId,
				question: question.questionId,
				option: option.id,
			},
			recommended ? "primary" : undefined,
		);
	});
	return [
		...options,
		button(`${index}:delegate`, words.delegate, {
			kind: "delegate",
			request: requestId,
			question: question.questionId,
		}),
	];
}

// Action IDs are built from positions rather than the planner's IDs, which Slack would cap at 255 characters.
function button(
	suffix: string,
	label: string,
	payload: QuestionActionPayload,
	style?: "primary",
) {
	return Button({
		id: `${QUESTION_ACTION_PREFIX}${suffix}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
