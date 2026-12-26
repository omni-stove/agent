import { Actions, Button, Card, type CardElement, CardText } from "chat";
import type { AgendaEvent } from "../google/calendar-agenda";
import type { Locale } from "../i18n/locale";
import { formatClock, type TimeZone } from "../i18n/time-zone";
import { mention } from "../questions/card";
import { dateLabel } from "../reminders/schedule";
import type { ChatUser } from "../types";
import { meetingPrepWords } from "./messages";
import type { MeetingPrepOutcome, MeetingTodo } from "./prep";

/**
 * Every action ID on a prep card starts with this, so the action handler can tell its buttons apart from the other
 * cards' (`meeting:`, `question:`, …).
 */
export const MEETING_PREP_ACTION_PREFIX = "prep:";

// Slack cuts a button's text at 75 characters.
const MAX_BUTTON_LABEL = 70;
// Slack takes at most 25 elements in one actions block; Discord, five buttons in a row.
const BUTTONS_PER_ROW = 5;

/** What a prep card's button asks for, carried in its value as JSON: to show the prep `noteId`. */
export interface MeetingPrepActionPayload {
	noteId: number;
}

/**
 * The buttons of the preps a morning agenda wrote, one per meeting that has a past record, posted to the thread
 * after the agenda. Build the card with {@link meetingPrepCard}; it holds nothing of the minutes but the meetings'
 * titles, which the agenda shows already.
 */
export interface MeetingPrepPost {
	kind: "meeting_prep";
	/** Who set the agenda, the only one a prep is shown to. */
	owner: ChatUser;
	meetings: { noteId: number; label: string }[];
}

/**
 * Builds the card of {@link MeetingPrepPost}: a line saying who alone may open the preps, and one ［準備メモ］ button
 * per meeting labelled with its time and title. Button action IDs start with {@link MEETING_PREP_ACTION_PREFIX}; read
 * the value with {@link parseMeetingPrepAction}.
 *
 * @param locale The thread's language.
 * @feature reminder
 */
export function meetingPrepCard(
	post: MeetingPrepPost,
	locale: Locale,
): CardElement {
	const words = meetingPrepWords(locale);
	const rows: ReturnType<typeof Actions>[] = [];
	for (let index = 0; index < post.meetings.length; index += BUTTONS_PER_ROW) {
		const row = post.meetings.slice(index, index + BUTTONS_PER_ROW);
		rows.push(
			Actions(
				row.map((meeting) =>
					Button({
						id: `${MEETING_PREP_ACTION_PREFIX}${meeting.noteId}`,
						label: cut(meeting.label, MAX_BUTTON_LABEL),
						value: JSON.stringify({ noteId: meeting.noteId }),
					}),
				),
			),
		);
	}
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: words.cardTitle,
		children: [CardText(words.cardLine(mention(post.owner))), ...rows],
	}) as CardElement;
}

/**
 * Reads the payload of a prep card's button.
 *
 * @returns The payload, or `null` if the action is not a prep card's button or its value is malformed.
 */
export function parseMeetingPrepAction(
	actionId: string,
	value: string | undefined,
): MeetingPrepActionPayload | null {
	if (!actionId.startsWith(MEETING_PREP_ACTION_PREFIX) || value === undefined) {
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
	const { noteId } = parsed as Record<string, unknown>;
	if (
		typeof noteId !== "number" ||
		!Number.isSafeInteger(noteId) ||
		noteId <= 0
	) {
		return null;
	}
	return { noteId };
}

/** Returns the label of `event`'s button: its start in `zone` (none for an all-day one) and its title. */
export function meetingPrepLabel(
	event: AgendaEvent,
	locale: Locale,
	zone: TimeZone,
): string {
	const words = meetingPrepWords(locale);
	const title = event.title.trim() === "" ? words.untitled : event.title.trim();
	return words.button(
		event.allDay ? null : formatClock(event.start, zone),
		title,
	);
}

/**
 * Writes the prep of one meeting as Markdown, to be shown to its owner alone: the past meeting it was written from,
 * its decisions, its remaining TODOs (with their owners, marked when whether they are done could not be told), and
 * links to the documents read and to those that could not be.
 */
export function meetingPrepMarkdown(
	event: AgendaEvent,
	outcome: Extract<MeetingPrepOutcome, { kind: "ready" }>,
	locale: Locale,
	zone: TimeZone,
): string {
	const words = meetingPrepWords(locale);
	const title = event.title.trim() === "" ? words.untitled : event.title.trim();
	const day = dateLabel(outcome.previous.start, locale, zone);
	const previous =
		outcome.previous.htmlLink === undefined
			? day
			: `[${day}](${outcome.previous.htmlLink})`;
	const link = (source: { title: string; url: string }) =>
		`[${markdownLabel(source.title)}](${source.url})`;
	const todoLine = (todo: MeetingTodo) =>
		words.todo(todo.task, todo.owner, todo.completion === "unconfirmed");
	const decisions =
		outcome.decisions.length === 0
			? [`- ${words.none}`]
			: outcome.decisions.map((decision) => `- ${decision}`);
	const todos =
		outcome.todos.length === 0
			? [`- ${words.none}`]
			: outcome.todos.map(todoLine);
	const lines = [
		words.heading(title, previous),
		"",
		`**${words.decisions}**`,
		...decisions,
		"",
		`**${words.todos}**`,
		...todos,
	];
	if (outcome.sources.length > 0) {
		lines.push("", words.sources(outcome.sources.map(link)));
	}
	if (outcome.unreadSources.length > 0) {
		lines.push(words.unreadSources(outcome.unreadSources.map(link)));
	}
	return lines.join("\n");
}

// A title with brackets would end the Markdown link's text early.
function markdownLabel(label: string): string {
	return label.replace(/[[\]]/g, (bracket) => `\\${bracket}`);
}

function cut(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
