import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type MeetingActionPayload,
	meetingCard,
	parseMeetingAction,
} from "./card";
import type { MeetingOutcome } from "./desk";
import { meetingWords } from "./messages";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleMeetingAction} uses; the same as a question card's.
 * Pass the event from `chat.onAction` as is.
 */
export type MeetingActionEvent = QuestionActionEvent;

/** Carries out a pressed button: `MeetingDesk.press` of the event's thread. */
export type PressMeetingButton = (
	payload: MeetingActionPayload,
	user: ChatUser,
) => Promise<MeetingOutcome>;

/**
 * Handles a button press on a meeting card: carries it out through `press` and redraws the card from the result.
 * No model is involved.
 *
 * A refused press (by someone other than the requester, on a stale candidate, or one the calendar did not take) is
 * told only to the presser and leaves the card as it is. A press on a proposal no longer offering candidates also
 * tells the presser why.
 *
 * @param locale The thread's language, which the card and what is told are in.
 * @returns `false` if the action is not a meeting card's button, so the caller can route it elsewhere.
 */
export async function handleMeetingAction(
	event: MeetingActionEvent,
	press: PressMeetingButton,
	locale: Locale,
): Promise<boolean> {
	const payload = parseMeetingAction(event.actionId, event.value);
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
	// The press has taken effect (an event may be in the calendar with invitations sent), so a card that cannot be
	// redrawn is logged rather than thrown, which would read as the press having failed.
	try {
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			meetingCard(outcome.proposal, locale, outcome.notes),
		);
	} catch (error) {
		console.warn(
			`could not redraw the meeting card ${event.messageId} in ${event.threadId}`,
			error,
		);
	}
	if (outcome.kind === "closed") {
		await tell(meetingWords(locale).closed[outcome.proposal.status]);
	}
	return true;
}
