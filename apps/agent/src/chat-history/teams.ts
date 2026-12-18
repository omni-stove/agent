import type { LocaleSource } from "../i18n/locale";
import type { MeetingCopilotNotes } from "../microsoft/copilot-notes";
import type {
	GraphAppConfig,
	GraphTokenSource,
} from "../microsoft/graph-token";
import {
	type MeetingRecord,
	type MeetingTranscript,
	SAME_MEETING_WINDOW_MS,
	TeamsMeetingTranscripts,
	transcriptPosts,
} from "../microsoft/meeting-transcripts";
import type {
	MeetingSummary,
	ThreadHistory,
	ThreadHistoryReader,
} from "./types";

const MAX_TRANSCRIPTS = 3;

/** Reads a meeting's transcripts and Copilot's notes; the part of `TeamsMeetingTranscripts` the reader uses, which tests fake. */
export interface MeetingTranscriptSource {
	readMeeting(
		threadId: string,
		options?: { maxTranscripts?: number },
	): Promise<MeetingRecord>;
}

/**
 * Reads a Teams thread for `chat_thread`'s `read_this`: in a meeting chat, the transcript of its meeting, as one
 * post per stretch spoken by one speaker (`transcript: true`). The bot's Teams conversations carry no history the bot can
 * read through the Bot Framework, so a Teams thread that is not a meeting chat is refused with the reason.
 *
 * The newest transcript is read, with the ones started shortly before it in the same meeting (transcription
 * stopped and started again), oldest first, {@link MAX_TRANSCRIPTS} at most. Only meetings of
 * the bot's own tenant are read, and only those transcribed (see `TeamsMeetingTranscripts` for the permissions and tenant settings needed). When Microsoft 365
 * Copilot wrote notes and action items about the meeting and the app may read them, they come as `meetingSummary`.
 *
 * @example
 *   const reader = new TeamsThreadHistory({ config, locale });
 *   const { posts } = await reader.readThread(threadId, 100);
 * @feature chat_thread
 */
export class TeamsThreadHistory implements ThreadHistoryReader {
	readonly #transcripts: MeetingTranscriptSource;

	/**
	 * @param deps `config` is the bot's Entra app (`graphAppConfig`), with `tokens` and `fetch` passed on to
	 *   `TeamsMeetingTranscripts`. `transcripts` replaces the Graph reader; tests pass a fake one. `locale` is the
	 *   language of the reasons it throws.
	 */
	constructor(
		deps:
			| {
					config: GraphAppConfig;
					tokens?: GraphTokenSource;
					fetch?: typeof fetch;
					locale: LocaleSource;
			  }
			| { transcripts: MeetingTranscriptSource },
	) {
		this.#transcripts =
			"transcripts" in deps
				? deps.transcripts
				: new TeamsMeetingTranscripts(deps);
	}

	/**
	 * Reads the transcript of the meeting of the meeting chat `threadId` is in. `_maxPosts` does not bound it: a
	 * transcript is returned whole, for the caller to cut by length.
	 *
	 * @throws {ChatHistoryError} A `MeetingTranscriptError` when the thread is not a meeting chat of this tenant, the
	 *   meeting has no transcript, or Graph refuses or fails.
	 */
	async readThread(
		threadId: string,
		_maxPosts: number,
	): Promise<ThreadHistory> {
		const { transcripts, copilotNotes } = await this.#transcripts.readMeeting(
			threadId,
			{ maxTranscripts: MAX_TRANSCRIPTS },
		);
		const summary = mergedSummary(copilotNotes);
		return {
			posts: sameMeeting(transcripts).flatMap(transcriptPosts),
			truncated: false,
			transcript: true,
			...(summary === null ? {} : { meetingSummary: summary }),
		};
	}
}

/** Joins Copilot's notes of each transcript of one meeting into one summary, in the order given. */
function mergedSummary(notes: MeetingCopilotNotes[]): MeetingSummary | null {
	if (notes.length === 0) {
		return null;
	}
	return {
		notes: notes.flatMap((note) => note.notes),
		actionItems: notes.flatMap((note) => note.actionItems),
	};
}

/**
 * Picks, from transcripts newest first, the newest and those created within {@link SAME_MEETING_WINDOW_MS} before
 * it, oldest first. A transcript without a creation time is kept only when it is the newest.
 */
function sameMeeting(transcripts: MeetingTranscript[]): MeetingTranscript[] {
	const [newest, ...rest] = transcripts;
	if (newest === undefined) {
		return [];
	}
	const newestAt = Date.parse(newest.createdAt);
	const picked = [newest];
	if (Number.isFinite(newestAt)) {
		for (const transcript of rest) {
			const at = Date.parse(transcript.createdAt);
			if (Number.isFinite(at) && newestAt - at <= SAME_MEETING_WINDOW_MS) {
				picked.push(transcript);
			}
		}
	}
	return picked.reverse();
}
