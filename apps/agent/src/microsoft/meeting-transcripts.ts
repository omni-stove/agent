import { teamsThreadParts } from "../chat/platforms/teams";
import { ChatHistoryError, type ThreadPost } from "../chat-history/types";
import type { LocaleSource } from "../i18n/locale";
import { copilotNotesOf, type MeetingCopilotNotes } from "./copilot-notes";
import {
	type GraphAppConfig,
	GraphTokenError,
	GraphTokenSource,
} from "./graph-token";
import { meetingTranscriptWords } from "./messages";
import { parseVtt } from "./vtt";

/** Where Graph's v1.0 API is; `@odata.nextLink`s elsewhere are not followed, so the token is not sent elsewhere. */
export const GRAPH_API = "https://graph.microsoft.com/v1.0";

const MEETING_CHAT = /^(19:meeting_[^\s/?#;]+@thread\.v2)(?:;.*)?$/;
const VTT = "text/vtt";
// What Graph serves a transcript as when speaker names are off in the tenant; it answers `text/vtt` with 403.
const TRANSCRIPT_WITHOUT_SPEAKERS =
	"application/vnd.microsoft.graph.transcript+text";
const DEFAULT_MAX_TRANSCRIPTS = 3;
// Bounds the requests for a long recurring series, whose meeting chat may have gathered many pages of transcripts.
const MAX_TRANSCRIPT_PAGES = 10;
// Copilot writes one insight per transcript; more than a meeting's stopped-and-restarted transcripts are not read.
const MAX_COPILOT_NOTES = 3;

/**
 * How far apart two transcripts (or Copilot insights) of one meeting can be. Transcription stopped and started again
 * within one meeting leaves one transcript per start, while a recurring series' occurrences, which share the
 * meeting chat, are at least this far apart.
 */
export const SAME_MEETING_WINDOW_MS = 8 * 60 * 60 * 1000;

/** Why a meeting's transcript could not be read; each kind has its sentence in `meetingTranscriptWords`. */
export type MeetingTranscriptErrorKind =
	| "notMeetingChat"
	| "chatNotFound"
	| "meetingNotFound"
	| "otherTenant"
	| "noTranscript"
	| "transcriptsDisabled"
	| "forbidden"
	| "credentialsRejected"
	| "unreachable"
	| "rateLimited"
	| "failed";

/**
 * A Teams meeting's transcript that could not be read for a reason the requester can act on or be told. As with
 * every {@link ChatHistoryError}, its message is a sentence in the thread's language to relay as is; `kind` tells
 * the reason to code.
 */
export class MeetingTranscriptError extends ChatHistoryError {
	constructor(
		readonly kind: MeetingTranscriptErrorKind,
		message: string,
	) {
		super(message);
	}
}

/** One stretch of a meeting transcript spoken by one speaker; consecutive cues of one speaker are one entry. */
export interface TranscriptEntry {
	/** The speaker's display name, or `null` when the tenant hides speaker names or the cue names none. */
	speaker: string | null;
	/** What was said. */
	text: string;
	/** When it was said, in milliseconds from the start of the transcript, or `null` when the transcript has no timings. */
	offsetMs: number | null;
	/** When it was said, as an ISO 8601 instant; empty when Graph gave no start for the transcript or no timing. */
	startedAt: string;
}

/** One transcript of a meeting (a meeting has one per time transcription was started). */
export interface MeetingTranscript {
	/** Graph's ID of the transcript. */
	id: string;
	/** When the transcript was created, as Graph gave it (ISO 8601); empty when it gave none. */
	createdAt: string;
	/** `false` when the tenant hides speaker names, so every entry's `speaker` is `null`. */
	speakersShown: boolean;
	/** The transcript's entries in the order they were spoken. */
	entries: TranscriptEntry[];
}

interface GraphChat {
	chatType?: unknown;
	tenantId?: unknown;
	onlineMeetingInfo?: {
		joinWebUrl?: unknown;
		organizer?: { id?: unknown; tenantId?: unknown } | null;
	} | null;
}

interface GraphList<T> {
	value?: T[];
	"@odata.nextLink"?: unknown;
}

interface GraphTranscript {
	id?: unknown;
	createdDateTime?: unknown;
}

/** What {@link TeamsMeetingTranscripts.readMeeting} returns. */
export interface MeetingRecord {
	/** The meeting chat's transcripts, newest first; never empty. */
	transcripts: MeetingTranscript[];
	/**
	 * What Microsoft 365 Copilot wrote about the newest transcript's meeting, oldest first; empty when Copilot wrote
	 * nothing yet or the app may not read it.
	 */
	copilotNotes: MeetingCopilotNotes[];
}

/** The meeting a meeting chat belongs to, as Graph's `onlineMeeting` paths take it. */
interface MeetingRef {
	organizerId: string;
	meetingId: string;
}

/**
 * Takes the Graph chat ID (`19:meeting_…@thread.v2`) of a Teams meeting chat out of a Teams thread ID
 * (`teams:<conversation ID>:<service URL>`, see `chat/platforms/teams.ts`).
 *
 * @returns The chat ID, or `null` when `threadId` is not a Teams thread or its conversation is not a meeting chat.
 */
export function meetingChatId(threadId: string): string | null {
	const parts = teamsThreadParts(threadId);
	if (parts === null) {
		return null;
	}
	return MEETING_CHAT.exec(parts.conversationId)?.[1] ?? null;
}

/**
 * Turns a transcript's entries into thread posts (`ThreadPost`), oldest first, so that a meeting can be read where
 * a thread's posts are. Speakers have no platform user ID, so `authorId` is `null`.
 */
export function transcriptPosts(transcript: MeetingTranscript): ThreadPost[] {
	return transcript.entries.map((entry) => ({
		authorId: null,
		authorName: entry.speaker,
		text: entry.text,
		postedAt: entry.startedAt,
	}));
}

/**
 * Reads the transcripts of the Teams meeting whose meeting chat a thread is in, from Microsoft Graph with the Teams
 * bot's Entra app (app-only token, REST without the Graph SDK).
 *
 * The meeting is found through Graph alone:
 *
 * 1. `GET /chats/{chatId}` gives the chat's `onlineMeetingInfo` (the join URL and the organizer's user ID).
 * 2. `GET /users/{organizerId}/onlineMeetings?$filter=JoinWebUrl eq '…'` gives the meeting's ID.
 * 3. `GET /users/{organizerId}/onlineMeetings/{meetingId}/transcripts` lists its transcripts, and
 *    `…/transcripts/{id}/content` reads each as `text/vtt`, newest first.
 *
 * Permissions: the Teams app's manifest asks for the resource-specific consent (RSC) application permissions
 * `ChatSettings.Read.Chat` (1), `OnlineMeeting.ReadBasic.Chat` (2) and `OnlineMeetingTranscript.Read.Chat` (3),
 * which are granted in each meeting chat the app is added to; no tenant-wide Graph permission or application access
 * policy is needed. The tenant's meeting policy must allow Graph to read transcripts, or Graph answers
 * `403 GraphAccessToTranscriptsDisabled`. When speaker names are off in the tenant (`403
 * SpeakerAttributionNotAllowed`), the transcript is read again without speakers.
 *
 * Only meetings of the app's own tenant (`TEAMS_APP_TENANT_ID`) are read.
 *
 * {@link readMeeting} also reads what Microsoft 365 Copilot wrote about the meeting, from
 * `GET /copilot/users/{organizerId}/onlineMeetings/{meetingId}/aiInsights`. That API has no RSC permission: it needs
 * the tenant-wide application permission `OnlineMeetingAiInsight.Read.All`, an application access policy granted to
 * the organizer, and a Microsoft 365 Copilot license for the organizer. Without them, or before Copilot has written
 * its notes (up to four hours after the meeting), the meeting is read without them.
 *
 * @example
 *   const reader = new TeamsMeetingTranscripts({ config, locale });
 *   const [latest] = await reader.readTranscripts(threadId, { maxTranscripts: 1 });
 *   transcriptPosts(latest);
 * @feature read_this_thread
 */
export class TeamsMeetingTranscripts {
	readonly #config: GraphAppConfig;
	readonly #tokens: GraphTokenSource;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `config` is the bot's Entra app (see `graphAppConfig`). `tokens` lets callers share kept tokens
	 *   between readers; by default the reader keeps its own. `fetch` defaults to the global one; tests pass a fake
	 *   Graph. `locale` is the language of the reasons it throws.
	 */
	constructor(deps: {
		config: GraphAppConfig;
		tokens?: GraphTokenSource;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#config = deps.config;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#tokens =
			deps.tokens ?? new GraphTokenSource(deps.config, { fetch: this.#fetch });
		this.#locale = deps.locale;
	}

	/**
	 * Reads the newest transcripts of the meeting of the meeting chat `threadId` is in. Transcripts with no text
	 * (still being processed) are skipped.
	 *
	 * @param threadId A Teams thread ID whose conversation is a meeting chat.
	 * @param options `maxTranscripts` is how many transcripts to return at most, newest first (3 by default).
	 * @returns The transcripts, newest first; never empty.
	 * @throws {MeetingTranscriptError} When the thread is not a meeting chat of this tenant, the meeting has no
	 *   transcript, or Graph refuses or fails.
	 */
	async readTranscripts(
		threadId: string,
		options: { maxTranscripts?: number } = {},
	): Promise<MeetingTranscript[]> {
		const meeting = await this.#findMeetingOf(threadId);
		return this.#readTranscriptsOf(meeting, options);
	}

	/**
	 * Reads the newest transcripts of the meeting of the meeting chat `threadId` is in, as {@link readTranscripts}
	 * does, and what Microsoft 365 Copilot wrote about the newest transcript's meeting. Copilot's notes are read on a
	 * best-effort basis: when Graph refuses or fails them, the transcripts are returned without them.
	 *
	 * @param threadId A Teams thread ID whose conversation is a meeting chat.
	 * @param options `maxTranscripts` is how many transcripts to return at most, newest first (3 by default).
	 * @throws {MeetingTranscriptError} When the transcripts cannot be read, as {@link readTranscripts} throws.
	 */
	async readMeeting(
		threadId: string,
		options: { maxTranscripts?: number } = {},
	): Promise<MeetingRecord> {
		const meeting = await this.#findMeetingOf(threadId);
		const transcripts = await this.#readTranscriptsOf(meeting, options);
		const copilotNotes = await this.#readCopilotNotes(
			meeting,
			transcripts[0].createdAt,
		).catch((error: unknown) => {
			if (!(error instanceof MeetingTranscriptError)) {
				throw error;
			}
			console.warn(`Copilot's meeting notes were not read: ${error.kind}`);
			return [];
		});
		return { transcripts, copilotNotes };
	}

	async #findMeetingOf(threadId: string): Promise<MeetingRef> {
		const chatId = meetingChatId(threadId);
		if (chatId === null) {
			throw this.#error("notMeetingChat");
		}
		return this.#findMeeting(chatId);
	}

	async #readTranscriptsOf(
		meeting: MeetingRef,
		options: { maxTranscripts?: number },
	): Promise<MeetingTranscript[]> {
		const listed = await this.#listTranscripts(meeting);
		const max = Math.max(1, options.maxTranscripts ?? DEFAULT_MAX_TRANSCRIPTS);
		const transcripts: MeetingTranscript[] = [];
		let speakersShown = true;
		for (const listedTranscript of listed) {
			if (transcripts.length >= max) {
				break;
			}
			const content = await this.#readContent(
				meeting,
				listedTranscript.id,
				speakersShown,
			);
			if (content === null) {
				continue;
			}
			speakersShown = content.speakersShown;
			const entries = toEntries(content.text, listedTranscript.createdAt);
			if (entries.length > 0) {
				transcripts.push({
					id: listedTranscript.id,
					createdAt: listedTranscript.createdAt,
					speakersShown: content.speakersShown,
					entries,
				});
			}
		}
		if (transcripts.length === 0) {
			throw this.#error("noTranscript");
		}
		return transcripts;
	}

	async #findMeeting(chatId: string): Promise<MeetingRef> {
		const chatResponse = await this.#get(
			`${GRAPH_API}/chats/${encodeURIComponent(chatId)}`,
		);
		if (!chatResponse.ok) {
			throw await this.#failure(chatResponse, "chatNotFound");
		}
		const chat = (await this.#json(chatResponse)) as GraphChat;
		const tenantId = this.#config.tenantId.toLowerCase();
		const organizer = chat.onlineMeetingInfo?.organizer;
		for (const chatTenant of [chat.tenantId, organizer?.tenantId]) {
			if (
				typeof chatTenant === "string" &&
				chatTenant !== "" &&
				chatTenant.toLowerCase() !== tenantId
			) {
				throw this.#error("otherTenant");
			}
		}
		const joinWebUrl = chat.onlineMeetingInfo?.joinWebUrl;
		const organizerId = organizer?.id;
		if (
			(typeof chat.chatType === "string" && chat.chatType !== "meeting") ||
			typeof joinWebUrl !== "string" ||
			joinWebUrl === "" ||
			typeof organizerId !== "string" ||
			organizerId === ""
		) {
			throw this.#error("notMeetingChat");
		}
		// OData doubles a quote inside a string literal; the join URL is matched as Graph stored it, still encoded.
		const filter = `JoinWebUrl eq '${joinWebUrl.replaceAll("'", "''")}'`;
		const meetingsResponse = await this.#get(
			`${GRAPH_API}/users/${encodeURIComponent(organizerId)}/onlineMeetings?$filter=${encodeURIComponent(filter)}`,
		);
		if (!meetingsResponse.ok) {
			throw await this.#failure(meetingsResponse, "meetingNotFound");
		}
		const meetings = (await this.#json(meetingsResponse)) as GraphList<{
			id?: unknown;
		}>;
		const meetingId = meetings.value?.[0]?.id;
		if (typeof meetingId !== "string" || meetingId === "") {
			throw this.#error("meetingNotFound");
		}
		return { organizerId, meetingId };
	}

	/**
	 * Reads Copilot's insights of the meeting created within {@link SAME_MEETING_WINDOW_MS} of `transcriptAt`, so
	 * that an earlier occurrence of a recurring series is not taken for the meeting while Copilot has not yet written
	 * about the newest one.
	 *
	 * @returns The insights that have notes or action items, oldest first; empty when `transcriptAt` is unknown.
	 * @throws {MeetingTranscriptError} When Graph refuses or fails.
	 */
	async #readCopilotNotes(
		meeting: MeetingRef,
		transcriptAt: string,
	): Promise<MeetingCopilotNotes[]> {
		const at = Date.parse(transcriptAt);
		if (!Number.isFinite(at)) {
			return [];
		}
		const path = `${GRAPH_API}/copilot/users/${encodeURIComponent(meeting.organizerId)}/onlineMeetings/${encodeURIComponent(meeting.meetingId)}/aiInsights`;
		const response = await this.#get(path);
		if (!response.ok) {
			throw await this.#failure(response, "noTranscript");
		}
		const listed = (await this.#json(response)) as GraphList<GraphTranscript>;
		const ids = (listed.value ?? [])
			.flatMap((insight) => {
				const createdAt = Date.parse(
					typeof insight.createdDateTime === "string"
						? insight.createdDateTime
						: "",
				);
				return typeof insight.id === "string" &&
					insight.id !== "" &&
					Number.isFinite(createdAt) &&
					Math.abs(createdAt - at) <= SAME_MEETING_WINDOW_MS
					? [{ id: insight.id, createdAt }]
					: [];
			})
			.sort((a, b) => b.createdAt - a.createdAt)
			.slice(0, MAX_COPILOT_NOTES)
			.reverse();
		const notes: MeetingCopilotNotes[] = [];
		for (const { id } of ids) {
			const insightResponse = await this.#get(
				`${path}/${encodeURIComponent(id)}`,
			);
			if (!insightResponse.ok) {
				throw await this.#failure(insightResponse, "noTranscript");
			}
			const insight = copilotNotesOf(await this.#json(insightResponse), id);
			if (insight !== null) {
				notes.push(insight);
			}
		}
		return notes;
	}

	/** Lists the meeting's transcripts, newest first. */
	async #listTranscripts(
		meeting: MeetingRef,
	): Promise<{ id: string; createdAt: string }[]> {
		const transcripts: { id: string; createdAt: string }[] = [];
		let url: string | null = `${this.#meetingPath(meeting)}/transcripts`;
		for (let page = 0; url !== null && page < MAX_TRANSCRIPT_PAGES; page++) {
			const response = await this.#get(url);
			if (!response.ok) {
				throw await this.#failure(response, "noTranscript");
			}
			const body = (await this.#json(response)) as GraphList<GraphTranscript>;
			for (const transcript of body.value ?? []) {
				if (typeof transcript.id === "string" && transcript.id !== "") {
					transcripts.push({
						id: transcript.id,
						createdAt:
							typeof transcript.createdDateTime === "string"
								? transcript.createdDateTime
								: "",
					});
				}
			}
			const next = body["@odata.nextLink"];
			url =
				typeof next === "string" && next.startsWith(`${GRAPH_API}/`)
					? next
					: null;
		}
		return transcripts.sort(
			(a, b) => timeOf(b.createdAt) - timeOf(a.createdAt),
		);
	}

	/**
	 * Reads a transcript's content: as `text/vtt` with speakers while `withSpeakers`, and again without them when
	 * Graph says speaker names are off.
	 *
	 * @returns The text and whether it names speakers, or `null` when Graph no longer has the transcript.
	 */
	async #readContent(
		meeting: MeetingRef,
		transcriptId: string,
		withSpeakers: boolean,
	): Promise<{ text: string; speakersShown: boolean } | null> {
		const url = `${this.#meetingPath(meeting)}/transcripts/${encodeURIComponent(transcriptId)}/content`;
		if (withSpeakers) {
			const response = await this.#get(url, VTT);
			if (response.ok) {
				return { text: await response.text(), speakersShown: true };
			}
			const body = await response.text().catch(() => "");
			if (response.status === 404) {
				return null;
			}
			if (
				response.status !== 403 ||
				!body.includes("SpeakerAttributionNotAllowed")
			) {
				throw this.#failureOf(response.status, body, "noTranscript");
			}
		}
		const response = await this.#get(url, TRANSCRIPT_WITHOUT_SPEAKERS);
		if (response.ok) {
			return { text: await response.text(), speakersShown: false };
		}
		if (response.status === 404) {
			await response.body?.cancel();
			return null;
		}
		throw await this.#failure(response, "noTranscript");
	}

	#meetingPath(meeting: MeetingRef): string {
		return `${GRAPH_API}/users/${encodeURIComponent(meeting.organizerId)}/onlineMeetings/${encodeURIComponent(meeting.meetingId)}`;
	}

	/**
	 * GETs a Graph URL with the app's token. A 401 is answered once by asking for a new token and trying again, as
	 * a kept token may have been revoked before its expiry.
	 */
	async #get(url: string, accept = "application/json"): Promise<Response> {
		for (let attempt = 0; ; attempt++) {
			const token = await this.#token();
			let response: Response;
			try {
				response = await this.#fetch(url, {
					headers: { Authorization: `Bearer ${token}`, Accept: accept },
				});
			} catch (error) {
				console.error(`Graph ${redact(url)} could not be called`, error);
				throw this.#error("unreachable");
			}
			if (response.status === 401 && attempt === 0) {
				await response.body?.cancel();
				this.#tokens.invalidate();
				continue;
			}
			return response;
		}
	}

	async #token(): Promise<string> {
		try {
			return await this.#tokens.token();
		} catch (error) {
			if (!(error instanceof GraphTokenError)) {
				throw error;
			}
			console.error(`Graph token: ${error.message}`);
			throw this.#error(
				error.kind === "rejected" ? "credentialsRejected" : "unreachable",
			);
		}
	}

	async #json(response: Response): Promise<unknown> {
		const body: unknown = await response.json().catch(() => null);
		if (typeof body === "object" && body !== null) {
			return body;
		}
		console.error(`Graph answered ${response.status} without a JSON object`);
		throw this.#error("failed", response.status);
	}

	async #failure(
		response: Response,
		notFound: MeetingTranscriptErrorKind,
	): Promise<MeetingTranscriptError> {
		const body = await response.text().catch(() => "");
		return this.#failureOf(response.status, body, notFound);
	}

	/**
	 * Tells why Graph refused from its status and error body. Graph names the tenant-setting refusals in the error's
	 * code or message depending on the API, so the body is searched as text.
	 */
	#failureOf(
		status: number,
		body: string,
		notFound: MeetingTranscriptErrorKind,
	): MeetingTranscriptError {
		console.warn(`Graph answered ${status}: ${body.slice(0, 500)}`);
		if (status === 403 && body.includes("GraphAccessToTranscriptsDisabled")) {
			return this.#error("transcriptsDisabled");
		}
		if (status === 401 || status === 403) {
			return this.#error("forbidden");
		}
		if (status === 404) {
			return this.#error(notFound);
		}
		if (status === 429) {
			return this.#error("rateLimited");
		}
		if (status >= 500) {
			return this.#error("unreachable");
		}
		return this.#error("failed", status);
	}

	#error(kind: MeetingTranscriptErrorKind, status = 0): MeetingTranscriptError {
		const words = meetingTranscriptWords(this.#locale());
		return new MeetingTranscriptError(
			kind,
			kind === "failed" ? words.failed(status) : words[kind],
		);
	}
}

/** Turns a transcript's text into its entries, timed from `createdAt` when Graph gave it. */
function toEntries(text: string, createdAt: string): TranscriptEntry[] {
	const start = Date.parse(createdAt);
	return parseVtt(text).map((cue) => ({
		speaker: cue.speaker,
		text: cue.text,
		offsetMs: cue.startMs,
		startedAt:
			cue.startMs !== null && Number.isFinite(start)
				? new Date(start + cue.startMs).toISOString()
				: "",
	}));
}

function timeOf(instant: string): number {
	const time = Date.parse(instant);
	return Number.isFinite(time) ? time : 0;
}

/** Drops the query from a URL for logs, as a `$filter` carries the meeting's join URL. */
function redact(url: string): string {
	return url.split("?")[0];
}
