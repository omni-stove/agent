import type { Locale } from "../i18n/locale";
import type { MeetingPrepNoteStore } from "../notices/prep-notes";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import { type MeetingPrepActionPayload, parseMeetingPrepAction } from "./card";
import { meetingPrepWords } from "./messages";

/**
 * What a press of ［準備メモ］ comes to: `show` the prep to the presser alone, or tell them why it is not shown
 * (`rejected`), without anything of the prep.
 */
export type MeetingPrepPress =
	| { kind: "show"; markdown: string }
	| { kind: "rejected"; reason: string };

/** Reads the pressed prep for its presser: `ThreadSession.pressMeetingPrepButton` of the event's thread. */
export type PressMeetingPrepButton = (
	payload: MeetingPrepActionPayload,
	user: ChatUser,
) => Promise<MeetingPrepPress>;

/**
 * Reads the prep a press of ［準備メモ］ asks for, for `user` who pressed it: `show` only when they are its owner (who
 * set the agenda that wrote it); anyone else is told that only the owner may see it, and a prep no longer kept is told
 * as gone. Nothing of the prep is in what is returned unless it is `show`.
 *
 * @param notes The thread's preps.
 * @param locale The thread's language.
 * @feature reminder
 */
export function readMeetingPrep(
	notes: Pick<MeetingPrepNoteStore, "get">,
	payload: MeetingPrepActionPayload,
	user: ChatUser,
	locale: Locale,
): MeetingPrepPress {
	const words = meetingPrepWords(locale);
	const note = notes.get(payload.noteId);
	if (note === null) {
		return { kind: "rejected", reason: words.gone };
	}
	if (
		note.owner.platform !== user.platform ||
		note.owner.userId !== user.userId
	) {
		return { kind: "rejected", reason: words.notOwner };
	}
	return { kind: "show", markdown: note.body };
}

/**
 * Handles a press of ［準備メモ］ on a prep card: reads the prep through `press` and shows what it returns to the
 * presser alone (`postEphemeral`, never falling back to a DM nor to the thread). No model is involved, and the card is
 * left as it is. Off Slack, where nothing can be shown to one person alone, the presser is told so and `press` is not
 * called.
 *
 * @param locale The thread's language, which what is told is in.
 * @returns `false` if the action is not a prep card's button, so the caller can route it elsewhere.
 * @feature reminder
 */
export async function handleMeetingPrepAction(
	event: QuestionActionEvent,
	press: PressMeetingPrepButton,
	locale: Locale,
): Promise<boolean> {
	const payload = parseMeetingPrepAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const platform = parsePlatform(event.adapter.name);
	if (platform === null) {
		return false;
	}
	const tell = async (message: string) => {
		try {
			await event.thread.postEphemeral(event.user.userId, message, {
				fallbackToDM: false,
			});
		} catch (error) {
			console.warn(
				`could not tell ${event.user.userId} about a press on the meeting prep ${payload.noteId}`,
				error,
			);
		}
	};
	if (platform !== "slack") {
		await tell(meetingPrepWords(locale).unsupported);
		return true;
	}
	const outcome = await press(payload, {
		platform,
		userId: event.user.userId,
	});
	await tell(outcome.kind === "show" ? outcome.markdown : outcome.reason);
	return true;
}
