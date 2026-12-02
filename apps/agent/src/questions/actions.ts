import type { CardElement } from "chat";
import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	parseQuestionAction,
	type QuestionActionPayload,
	questionCard,
} from "./card";
import type { AnswerOutcome } from "./desk";
import { questionWords } from "./messages";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleQuestionAction} uses. The SDK's event satisfies
 * it, so pass the event from `chat.onAction` as is.
 */
export interface QuestionActionEvent {
	actionId: string;
	value?: string;
	user: { userId: string };
	threadId: string;
	messageId: string;
	adapter: {
		name: string;
		editMessage(
			threadId: string,
			messageId: string,
			message: CardElement,
		): Promise<unknown>;
	};
	thread: {
		post(message: string): Promise<unknown>;
		postEphemeral(
			user: string,
			message: string,
			options: { fallbackToDM: boolean },
		): Promise<unknown>;
	};
}

/** Records a pressed button's answer: `ThreadAgent.pressQuestionButton` of the event's thread. */
export type PressQuestionButton = (
	payload: QuestionActionPayload,
	user: ChatUser,
) => Promise<AnswerOutcome>;

/**
 * Handles a button press on a question card: records the answer through `press` and redraws the card from
 * the result. No model is involved.
 *
 * An unregistered user, a request that no longer takes answers, and an answer that does not fit (a stale card)
 * are told only to the presser. A failure to post the answers to the parent issue is posted to the thread.
 *
 * @param locale The thread's language, which the card and what is told are in.
 * @returns `false` if the action is not a question card's button, so the caller can route it elsewhere.
 */
export async function handleQuestionAction(
	event: QuestionActionEvent,
	press: PressQuestionButton,
	locale: Locale,
): Promise<boolean> {
	const payload = parseQuestionAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const platform = parsePlatform(event.adapter.name);
	if (platform === null) {
		return false;
	}
	const tell = (message: string) =>
		event.thread.postEphemeral(event.user.userId, message, {
			fallbackToDM: false,
		});
	const outcome = await press(payload, {
		platform,
		userId: event.user.userId,
	});
	if (outcome.kind === "rejected") {
		await tell(outcome.reason);
		return true;
	}
	if (outcome.kind === "unregistered") {
		await tell(questionWords(locale).unregisteredPresser);
		return true;
	}
	await event.adapter.editMessage(
		event.threadId,
		event.messageId,
		questionCard(outcome.request, outcome.questions, locale),
	);
	if (outcome.kind === "closed") {
		await tell(questionWords(locale).noLongerAccepting);
	} else if (outcome.kind === "replan_failed") {
		await event.thread.post(outcome.reason);
	}
	return true;
}
