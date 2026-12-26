import {
	anthropicMessages,
	type MessagesClient,
} from "../conversation/conversation";
import type { CalendarLinks } from "../google/calendar";
import {
	type AgendaAttachment,
	type AgendaEvent,
	type GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
	googleCalendarAgendaFor,
} from "../google/calendar-agenda";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "../google/credentials";
import { usageLedgerFor } from "../metrics/ledger";
import type { ChatUser, Env } from "../types";
import {
	GoogleMeetingDocuments,
	MeetingDocumentError,
	type MeetingDocuments,
	meetingDocumentFileId,
} from "./documents";
import {
	AnthropicMeetingNotesModel,
	type MeetingNotesDocument,
	type MeetingNotesModel,
	MeetingNotesModelError,
	type MeetingNotesUsage,
} from "./model";
import {
	GoogleMeetingTasks,
	type MeetingTasks,
	MeetingTasksError,
	type RecentTask,
	taskCompletion,
} from "./tasks";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The user's Google Tasks as the prep read them once for the batch, or why they could not be. */
type UserTasks = RecentTask[] | "notLinked" | "failed";

/** How far back the past occurrences of a recurring meeting are looked for. */
export const LOOKBACK_DAYS = 60;

// A daily meeting has at most this many occurrences in LOOKBACK_DAYS, a few times a day included.
const MAX_OCCURRENCES = 250;
// The minutes and the transcript, with room for one more; the rest of an occurrence's attachments are not read.
const MAX_DOCUMENTS = 3;
// Each meeting makes a few Calendar and Drive calls and one model call; these keep a day's prep within a Worker's
// subrequest limit and from holding many model calls open at once.
export const MAX_MEETINGS = 10;
const CONCURRENCY = 3;

/** A document of the past meeting, as the prep links it. */
export interface MeetingSource {
	title: string;
	url: string;
}

/**
 * A TODO the prep shows: one neither its documents nor the user's Google Tasks say is done.
 *
 * `completion` is `open` when a to-do of the user's Google Tasks of the same title is still open, and `unconfirmed`
 * when whether it is done could not be told (someone else's, not in the user's Google Tasks, or Google Tasks not
 * read).
 */
export interface MeetingTodo {
	task: string;
	/** Who the documents say is to do it; `null` when they name no one. */
	owner: string | null;
	completion: "open" | "unconfirmed";
}

/** The occurrence of the recurring meeting whose documents were read. */
export interface PastMeeting {
	/** Calendar's id of the occurrence. */
	id: string;
	title: string;
	/** When it started (Unix epoch milliseconds; midnight UTC of the day for an all-day event). */
	start: number;
	/** Its page in Google Calendar. */
	htmlLink?: string;
}

/**
 * What the prep found for one meeting.
 *
 * - `ready`: the decisions and the remaining TODOs of `previous`, read from `sources`. `unreadSources` are its other
 *   documents that could not be read. `removed` counts the TODOs left out as done; `tasks` tells whether the user's
 *   Google Tasks were read for that (`notNeeded` when every TODO was done in the documents; `notLinked` or `failed`
 *   leave every remaining TODO `unconfirmed`).
 * - `notRecurring`: the meeting does not repeat, so it has no past occurrence of its own.
 * - `noPastMeeting`: no occurrence in the last {@link LOOKBACK_DAYS} days before it.
 * - `noDocument`: occurrences there are, none with minutes or a transcript attached; `previous` is the latest.
 * - `notLinked`: the user has not linked Google, or the link lacks a scope that reads the calendar.
 * - `noAccess`: the latest occurrence with documents attached has none the user may read: `scope` when the link
 *   lacks the scope that reads Drive, `document` when the files are not shared with them or are gone (or the
 *   recurring event itself no longer is).
 * - `failed`: Google or the model failed at `stage`; `previous` once it was found.
 * - `skipped`: beyond the first {@link MAX_MEETINGS} meetings of the batch, so not looked at.
 */
export type MeetingPrepOutcome =
	| {
			kind: "ready";
			previous: PastMeeting;
			decisions: string[];
			todos: MeetingTodo[];
			sources: MeetingSource[];
			unreadSources: MeetingSource[];
			removed: { doneInDocument: number; doneInTasks: number };
			tasks: "checked" | "notNeeded" | "notLinked" | "failed";
	  }
	| { kind: "notRecurring" }
	| { kind: "noPastMeeting" }
	| { kind: "noDocument"; previous: PastMeeting }
	| { kind: "notLinked" }
	| {
			kind: "noAccess";
			reason: "scope" | "document";
			previous?: PastMeeting;
			sources: MeetingSource[];
	  }
	| {
			kind: "failed";
			stage: "calendar" | "document" | "model" | "unexpected";
			previous?: PastMeeting;
	  }
	| { kind: "skipped" };

/** The prep of one meeting of {@link MeetingPrep.prepare}'s batch. */
export interface PreparedMeeting {
	/** The meeting as it was given. */
	event: AgendaEvent;
	outcome: MeetingPrepOutcome;
}

/** What {@link MeetingPrep} works with. */
export interface MeetingPrepDeps {
	calendar: Pick<GoogleCalendarAgenda, "listOccurrences">;
	documents: MeetingDocuments;
	tasks: MeetingTasks;
	model: MeetingNotesModel;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Writes the prep of a user's meetings: for each, the decisions and the remaining TODOs (with their owners) of the
 * latest past occurrence of the same recurring event that has minutes or a transcript attached, with links to them.
 * Everything is read with the user's own Google link, so only what they can open is used.
 *
 * Only occurrences of the meeting's own recurring event are looked at, so another meeting with a similar title is
 * never taken for it. A TODO the documents say is done, or that the user completed in Google Tasks since the past
 * meeting, is left out.
 */
export class MeetingPrep {
	readonly #deps: MeetingPrepDeps;

	constructor(deps: MeetingPrepDeps) {
		this.#deps = deps;
	}

	/**
	 * Writes the prep of each of `events` (e.g. the day's events of `GoogleCalendarAgenda.listEvents`), in their
	 * order. A meeting whose prep fails is given `failed` and the others go on; a model call's tokens are recorded
	 * as a turn of `usage`'s thread.
	 *
	 * @returns One per event, in the same order; those after the first {@link MAX_MEETINGS} are `skipped`.
	 */
	async prepare(input: {
		user: ChatUser;
		events: readonly AgendaEvent[];
		usage: MeetingNotesUsage;
	}): Promise<PreparedMeeting[]> {
		const now = (this.#deps.now ?? Date.now)();
		const taken = input.events.slice(0, MAX_MEETINGS);
		const earliest = Math.min(now, ...taken.map(startOf));
		let tasks: Promise<UserTasks> | undefined;
		const userTasks = () => {
			tasks ??= this.#recentTasks(
				input.user,
				earliest - LOOKBACK_DAYS * DAY_MS,
			);
			return tasks;
		};
		const outcomes: MeetingPrepOutcome[] = input.events.map(() => ({
			kind: "skipped",
		}));
		let next = 0;
		const worker = async () => {
			while (next < taken.length) {
				const index = next++;
				const event = taken[index];
				try {
					outcomes[index] = await this.#prepareOne(
						input.user,
						event,
						now,
						input.usage,
						userTasks,
					);
				} catch (error) {
					console.error(
						`the prep of the meeting ${event.calendarId}/${event.id} of ${input.user.platform}:${input.user.userId} failed`,
						error,
					);
					outcomes[index] = { kind: "failed", stage: "unexpected" };
				}
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(CONCURRENCY, taken.length) }, worker),
		);
		return input.events.map((event, index) => ({
			event,
			outcome: outcomes[index],
		}));
	}

	async #prepareOne(
		user: ChatUser,
		event: AgendaEvent,
		now: number,
		usage: MeetingNotesUsage,
		userTasks: () => Promise<UserTasks>,
	): Promise<MeetingPrepOutcome> {
		if (event.recurringEventId === undefined) {
			return { kind: "notRecurring" };
		}
		const start = startOf(event);
		const before = Math.min(start, now);
		let read: Awaited<
			ReturnType<MeetingPrepDeps["calendar"]["listOccurrences"]>
		>;
		try {
			read = await this.#deps.calendar.listOccurrences(
				user,
				{
					calendarId: event.calendarId,
					calendarName: event.calendarName,
					calendarAccessRole: event.calendarAccessRole,
					recurringEventId: event.recurringEventId,
				},
				{ from: start - LOOKBACK_DAYS * DAY_MS, to: before },
				MAX_OCCURRENCES,
			);
		} catch (error) {
			if (!(error instanceof GoogleCalendarAgendaError)) {
				throw error;
			}
			console.error(
				`could not read the past occurrences of ${event.calendarId}/${event.recurringEventId}`,
				error,
			);
			return { kind: "failed", stage: "calendar" };
		}
		if (read === null) {
			return { kind: "notLinked" };
		}
		if (read === "missing") {
			return { kind: "noAccess", reason: "document", sources: [] };
		}
		// Google returns every occurrence overlapping the range, so one still under way, or the meeting itself, is
		// left out here.
		const past = read.events
			.filter(
				(occurrence) =>
					occurrence.id !== event.id && startOf(occurrence) < before,
			)
			.reverse();
		if (past.length === 0) {
			return { kind: "noPastMeeting" };
		}
		const withDocuments = past.find(
			(occurrence) => documentAttachments(occurrence).length > 0,
		);
		if (withDocuments === undefined) {
			return { kind: "noDocument", previous: pastMeeting(past[0]) };
		}
		const previous = pastMeeting(withDocuments);
		const attachments = documentAttachments(withDocuments);
		const documents: (MeetingNotesDocument & MeetingSource)[] = [];
		const unread: MeetingSource[] = [];
		let notLinked = false;
		let denied = false;
		let failed = false;
		for (const attachment of attachments) {
			const source = { title: attachment.title, url: attachment.url };
			let document: Awaited<ReturnType<MeetingDocuments["read"]>>;
			try {
				document = await this.#deps.documents.read(user, attachment.url);
			} catch (error) {
				if (!(error instanceof MeetingDocumentError)) {
					throw error;
				}
				console.error(`could not read the document ${attachment.url}`, error);
				failed = true;
				unread.push(source);
				continue;
			}
			switch (document.kind) {
				case "read":
					documents.push({
						...source,
						text: document.text,
						truncated: document.truncated,
					});
					break;
				case "notLinked":
					notLinked = true;
					unread.push(source);
					break;
				case "noAccess":
					denied = true;
					unread.push(source);
					break;
				case "unsupported":
					break;
			}
		}
		if (documents.length === 0) {
			if (notLinked || denied) {
				return {
					kind: "noAccess",
					reason: notLinked ? "scope" : "document",
					previous,
					sources: unread,
				};
			}
			if (failed) {
				return { kind: "failed", stage: "document", previous };
			}
			return { kind: "noDocument", previous };
		}
		let notes: Awaited<ReturnType<MeetingNotesModel["extract"]>>;
		try {
			notes = await this.#deps.model.extract(
				{
					meetingTitle: withDocuments.title,
					meetingStart: previous.start,
					documents,
				},
				usage,
			);
		} catch (error) {
			if (!(error instanceof MeetingNotesModelError)) {
				throw error;
			}
			console.error(
				`could not read the notes of ${event.calendarId}/${withDocuments.id}`,
				error,
			);
			return { kind: "failed", stage: "model", previous };
		}
		const open = notes.todos.filter((todo) => !todo.doneInDocument);
		const known: UserTasks | "notNeeded" =
			open.length === 0 ? "notNeeded" : await userTasks();
		const todos: MeetingTodo[] = [];
		let doneInTasks = 0;
		for (const todo of open) {
			const completion = Array.isArray(known)
				? taskCompletion(todo.task, known, previous.start)
				: "unknown";
			if (completion === "done") {
				doneInTasks += 1;
				continue;
			}
			todos.push({
				task: todo.task,
				owner: todo.owner,
				completion: completion === "open" ? "open" : "unconfirmed",
			});
		}
		return {
			kind: "ready",
			previous,
			decisions: notes.decisions,
			todos,
			sources: documents.map(({ title, url }) => ({ title, url })),
			unreadSources: unread,
			removed: {
				doneInDocument: notes.todos.length - open.length,
				doneInTasks,
			},
			tasks: Array.isArray(known) ? "checked" : known,
		};
	}

	async #recentTasks(user: ChatUser, since: number): Promise<UserTasks> {
		try {
			return (
				(await this.#deps.tasks.recentTasks(user, since)) ?? "notLinked"
			);
		} catch (error) {
			if (!(error instanceof MeetingTasksError)) {
				throw error;
			}
			console.error(
				`could not read the Google Tasks of ${user.platform}:${user.userId} for the meeting prep`,
				error,
			);
			return "failed";
		}
	}
}

/** Returns the attachments of `event` that may be its minutes or transcript: files in Google Docs or Drive. */
function documentAttachments(event: AgendaEvent): AgendaAttachment[] {
	return (event.attachments ?? [])
		.filter((attachment) => meetingDocumentFileId(attachment.url) !== null)
		.slice(0, MAX_DOCUMENTS);
}

function pastMeeting(event: AgendaEvent): PastMeeting {
	return {
		id: event.id,
		title: event.title,
		start: startOf(event),
		...(event.htmlLink === undefined ? {} : { htmlLink: event.htmlLink }),
	};
}

function startOf(event: AgendaEvent): number {
	return event.allDay
		? Date.parse(`${event.startDate}T00:00:00Z`)
		: event.start;
}

/**
 * Returns the {@link MeetingPrep} over the users' Google links in D1 (`D1GoogleCredentials`, built on the first
 * call) and the conversation's model on the Messages API, whose tokens are recorded in `llm_usage`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Google APIs. `messages` defaults to the
 *   Messages API with `ANTHROPIC_API_KEY`, made on the first call so that a malformed key fails that call.
 */
export function meetingPrepFor(
	env: Env,
	deps: GoogleCredentialsDeps & { messages?: MessagesClient },
): MeetingPrep {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	const built = () => {
		credentials ??= googleCredentialsFor(env, deps);
		return credentials;
	};
	// The documents and tasks readers turn a failure to build the credentials into their own errors, as one
	// meeting's failure.
	const links: CalendarLinks = {
		async find(user) {
			const ready = await built();
			return ready === null ? null : ready.find(user);
		},
		async accessToken(user) {
			const ready = await built();
			return ready === null ? null : ready.accessToken(user);
		},
	};
	let messages = deps.messages;
	return new MeetingPrep({
		calendar: googleCalendarAgendaFor(env, deps),
		documents: new GoogleMeetingDocuments({ links, fetch: deps.fetch }),
		tasks: new GoogleMeetingTasks({ links, fetch: deps.fetch }),
		model: new AnthropicMeetingNotesModel({
			messages: {
				create: (params) => {
					messages ??= anthropicMessages(env.ANTHROPIC_API_KEY);
					return messages.create(params);
				},
			},
			ledger: usageLedgerFor(env),
		}),
		...(deps.now === undefined ? {} : { now: deps.now }),
	});
}
