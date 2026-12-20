import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import { PRIMARY_CALENDAR_ID } from "../google/calendar-events";
import type { Locale } from "../i18n/locale";
import {
	formatClock,
	formatDay,
	localTime,
	parseDay,
	type TimeZone,
	zoneSuffix,
} from "../i18n/time-zone";
import { mention } from "../questions/card";
import { type CalendarChangeWords, calendarChangeWords } from "./messages";
import type {
	CalendarChange,
	CalendarChangeTime,
	CalendarEventChanges,
	CalendarEventSnapshot,
} from "./store";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every action ID on a calendar change card starts with this, so the action handler can tell its buttons apart
 * from the other cards' (`meeting:`, `booking:`, …).
 */
export const CALENDAR_CHANGE_ACTION_PREFIX = "calendar_change:";

/**
 * What a calendar change card's button asks for, carried in the button's value as JSON: `confirm` the change
 * `changeId` (「実行する」), or `abort` it (「やめる」).
 */
export interface CalendarChangeActionPayload {
	kind: "confirm" | "abort";
	changeId: number;
}

/**
 * A proposed change's card to post to the thread, as the calendar change tools return it in `posts`. Build the
 * card with {@link calendarChangeCard}, and remember the posted message as the change's card
 * (`CalendarChangeStore.rememberCard`).
 */
export interface CalendarChangePost {
	kind: "calendar_change";
	change: CalendarChange;
}

/**
 * Builds the card of a proposed calendar change, and the card that replaces it once it is decided.
 *
 * Every card shows the event: for `create` the new one, for `update` the event before and after side by side, for
 * `delete` and `respond` the event as it stood (and the answer for `respond`), with the calendar. While pending it
 * also says who will be notified, and offers 「実行する」 and 「やめる」, which only the requester may press; once
 * done, the link to the event (but for `delete`); once failed, why; once cancelled, that the requester stopped it.
 *
 * Button action IDs start with {@link CALENDAR_CHANGE_ACTION_PREFIX}; the value is a
 * {@link CalendarChangeActionPayload} (read it with {@link parseCalendarChangeAction}).
 *
 * @param locale The thread's language, which the card's words are in.
 * @feature calendar
 */
export function calendarChangeCard(
	change: CalendarChange,
	locale: Locale,
): CardElement {
	const words = calendarChangeWords(locale);
	const children: CardPart[] = [
		CardText(eventLines(change, locale).join("\n")),
		Divider(),
		...statusParts(change, words),
	];
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title: cardTitle(change, words), children }) as CardElement;
}

/**
 * Formats `time` as the card shows it in `zone`, e.g. 「12/10（木）10:00〜11:00」 or 「12/10（木） 終日」.
 */
export function formatEventTime(
	time: CalendarChangeTime,
	locale: Locale,
	zone: TimeZone,
): string {
	const words = calendarChangeWords(locale);
	if ("startDate" in time) {
		const first = parseDay(time.startDate, "UTC");
		const after = parseDay(time.endDate, "UTC");
		if (first === null || after === null) {
			return words.allDay(words.timeRange(time.startDate, time.endDate));
		}
		const last = after - DAY_MS;
		return words.allDay(
			last <= first
				? dayOf(first, words, "UTC")
				: words.timeRange(
						dayOf(first, words, "UTC"),
						dayOf(last, words, "UTC"),
					),
		);
	}
	const sameDay = formatDay(time.start, zone) === formatDay(time.end - 1, zone);
	const end = sameDay
		? formatClock(time.end, zone)
		: words.at(dayOf(time.end, words, zone), formatClock(time.end, zone));
	const shown = words.at(
		dayOf(time.start, words, zone),
		words.timeRange(formatClock(time.start, zone), end),
	);
	return `${shown}${zoneSuffix(zone, locale)}`;
}

/**
 * Reads the payload of a calendar change card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a calendar change card's button or its value is malformed
 *   (a card from an older version, or a forged request).
 */
export function parseCalendarChangeAction(
	actionId: string,
	value: string | undefined,
): CalendarChangeActionPayload | null {
	if (
		!actionId.startsWith(CALENDAR_CHANGE_ACTION_PREFIX) ||
		value === undefined
	) {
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
	const { kind, changeId } = parsed as Record<string, unknown>;
	if (
		typeof changeId !== "number" ||
		!Number.isSafeInteger(changeId) ||
		changeId <= 0
	) {
		return null;
	}
	return kind === "confirm" || kind === "abort" ? { kind, changeId } : null;
}

function cardTitle(change: CalendarChange, words: CalendarChangeWords): string {
	if (change.status === "done" && change.operation === "respond") {
		return words.responded(words.responses[change.response]);
	}
	return words.titles[change.status][change.operation];
}

function eventLines(change: CalendarChange, locale: Locale): string[] {
	const words = calendarChangeWords(locale);
	const zone = change.timeZone;
	const calendar = words.calendarLine(
		change.calendarId === PRIMARY_CALENDAR_ID
			? words.primaryCalendar
			: change.calendarId,
	);
	switch (change.operation) {
		case "create": {
			const { event } = change;
			const lines = [
				words.titleLine(titleOf(event.title, words)),
				words.whenLine(formatEventTime(event.time, locale, zone)),
			];
			if (event.location !== undefined && event.location !== "") {
				lines.push(words.locationLine(event.location));
			}
			if (event.description !== undefined && event.description !== "") {
				lines.push(words.descriptionLine(event.description));
			}
			lines.push(calendar);
			return lines;
		}
		case "update": {
			const after = applied(change.before, change.changes);
			const lines = [
				words.before,
				...snapshotLines(change.before, locale, zone),
				"",
				words.after,
				...snapshotLines(after, locale, zone),
			];
			if (change.changes.description !== undefined) {
				lines.push(
					words.descriptionLine(
						change.changes.description === ""
							? words.none
							: change.changes.description,
					),
				);
			}
			lines.push("", calendar);
			return lines;
		}
		case "delete":
			return [
				words.target,
				...snapshotLines(change.before, locale, zone),
				calendar,
			];
		case "respond":
			return [
				words.target,
				...snapshotLines(change.before, locale, zone),
				calendar,
				words.responseLine(words.responses[change.response]),
			];
	}
}

function statusParts(
	change: CalendarChange,
	words: CalendarChangeWords,
): CardPart[] {
	const requester = mention(change.createdBy);
	switch (change.status) {
		case "pending":
			return [
				CardText(notifyLine(change, words)),
				Actions([
					button(
						"confirm",
						words.confirmButton,
						{ kind: "confirm", changeId: change.id },
						"primary",
					),
					button("abort", words.abortButton, {
						kind: "abort",
						changeId: change.id,
					}),
				]),
				CardText(words.onlyRequesterPresses(requester)),
			];
		case "done":
			if (change.operation === "delete") {
				return [];
			}
			return [
				CardText(
					change.link === null
						? words.noEventLink
						: words.eventLink(change.link),
				),
			];
		case "failed":
			return [
				CardText(words.failureLine(words.failures[change.failure ?? "failed"])),
			];
		case "cancelled":
			return [CardText(words.cancelled(requester))];
	}
}

/** Who Google will email once the change is made, which the card always states before it is confirmed. */
function notifyLine(
	change: CalendarChange,
	words: CalendarChangeWords,
): string {
	switch (change.operation) {
		case "create":
			return words.notifyNoOne;
		case "update":
			return change.before.guests > 0
				? words.notifyUpdate(change.before.guests)
				: words.notifyNoOne;
		case "delete":
			return change.before.guests > 0
				? words.notifyDelete(change.before.guests)
				: words.notifyNoOne;
		case "respond":
			return words.notifyRespond;
	}
}

function snapshotLines(
	event: Pick<CalendarEventSnapshot, "title" | "time" | "location">,
	locale: Locale,
	zone: TimeZone,
): string[] {
	const words = calendarChangeWords(locale);
	return [
		words.titleLine(titleOf(event.title, words)),
		words.whenLine(formatEventTime(event.time, locale, zone)),
		words.locationLine(
			event.location === undefined || event.location === ""
				? words.none
				: event.location,
		),
	];
}

/** The event as it will be once `changes` are made to `before`. */
function applied(
	before: CalendarEventSnapshot,
	changes: CalendarEventChanges,
): Pick<CalendarEventSnapshot, "title" | "time" | "location"> {
	const location = changes.location ?? before.location;
	return {
		title: changes.title ?? before.title,
		time: changes.time ?? before.time,
		...(location === undefined ? {} : { location }),
	};
}

function titleOf(title: string, words: CalendarChangeWords): string {
	return title.trim() === "" ? words.untitled : title;
}

function dayOf(at: number, words: CalendarChangeWords, zone: TimeZone): string {
	const date = localTime(at, zone);
	return words.day({
		month: date.getUTCMonth() + 1,
		day: date.getUTCDate(),
		weekday: date.getUTCDay(),
	});
}

function button(
	id: string,
	label: string,
	payload: CalendarChangeActionPayload,
	style?: "primary",
) {
	return Button({
		id: `${CALENDAR_CHANGE_ACTION_PREFIX}${id}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
