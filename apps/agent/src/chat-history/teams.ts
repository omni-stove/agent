import type { LocaleSource } from "../i18n/locale";
import type {
	GraphAppConfig,
	GraphTokenSource,
} from "../microsoft/graph-token";
import {
	type MeetingTranscript,
	TeamsMeetingTranscripts,
	transcriptPosts,
} from "../microsoft/meeting-transcripts";
import type { ThreadHistory, ThreadHistoryReader } from "./types";

// Transcription stopped and started again within one meeting leaves one transcript per start; transcripts this
// close to the newest are taken for the same meeting, while a recurring series' earlier occurrences, which share
// the meeting chat, are at least this far apart.
const SAME_MEETING_WINDOW_MS = 8 * 60 * 60 * 1000;
const MAX_TRANSCRIPTS = 3;

/** Reads a meeting's transcripts; the part of `TeamsMeetingTranscripts` the reader uses, which tests fake. */
export interface MeetingTranscriptSource {
	readTranscripts(
		threadId: string,
		options?: { maxTranscripts?: number },
	): Promise<MeetingTranscript[]>;
}

/**
 * Reads a Teams thread for `read_this_thread`: in a meeting chat, the transcript of its meeting, as one post per
 * stretch spoken by one speaker (`transcript: true`). The bot's Teams conversations carry no history the bot can
 * read through the Bot Framework, so a Teams thread that is not a meeting chat is refused with the reason.
 *
 * The newest transcript is read, with the ones started shortly before it in the same meeting (transcription
 * stopped and started again), oldest first. Only meetings of the bot's own tenant are read, and only those
 * transcribed (see `TeamsMeetingTranscripts` for the permissions and tenant settings needed).
 *
 * @example
 *   const reader = new TeamsThreadHistory({ config, locale });
 *   const { posts } = await reader.readThread(threadId, 100);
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
		const transcripts = await this.#transcripts.readTranscripts(threadId, {
			maxTranscripts: MAX_TRANSCRIPTS,
		});
		return {
			posts: sameMeeting(transcripts).flatMap(transcriptPosts),
			truncated: false,
			transcript: true,
		};
	}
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
