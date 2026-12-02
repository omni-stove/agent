import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type DecisionActionPayload,
	decisionCard,
	parseDecisionAction,
} from "./card";
import type { DecisionOutcome } from "./desk";
import { decisionWords } from "./messages";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleDecisionAction} uses; the same as a question
 * card's. Pass the event from `chat.onAction` as is.
 */
export type DecisionActionEvent = QuestionActionEvent;

/** Records a pressed button's answer: `DecisionDesk.press` of the event's thread. */
export type PressDecisionButton = (
	payload: DecisionActionPayload,
	user: ChatUser,
) => Promise<DecisionOutcome>;

/**
 * Handles a button press on a decision card: records the answer through `press` and redraws the card from the
 * result. No model is involved.
 *
 * An unregistered user, an answer that does not fit (a stale card) and a decision already made are told only
 * to the presser. A failure to write the decision to GitHub is posted to the thread, and the card offers
 * 「送り直す」.
 *
 * @param locale The thread's language, which the card and what is told are in.
 * @returns `false` if the action is not a decision card's button, so the caller can route it elsewhere.
 */
export async function handleDecisionAction(
	event: DecisionActionEvent,
	press: PressDecisionButton,
	locale: Locale,
): Promise<boolean> {
	const words = decisionWords(locale);
	const payload = parseDecisionAction(event.actionId, event.value);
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
		await tell(words.unregisteredPresser);
		return true;
	}
	await event.adapter.editMessage(
		event.threadId,
		event.messageId,
		decisionCard(outcome.decision, locale),
	);
	if (outcome.kind === "closed") {
		await tell(
			payload.kind === "resend"
				? words.notWaitingForResend
				: words.alreadyDecided,
		);
	} else if (outcome.kind === "resume_failed") {
		await event.thread.post(outcome.reason);
	}
	return true;
}
