import { listCalendarEventsWords } from "../conversation/tools/list-calendar-events-messages";
import type { EventResponse } from "../google/calendar-events";
import { dictionary } from "../i18n/locale";
import type {
	CalendarChangeFailure,
	CalendarChangeOperation,
	CalendarChangeStatus,
} from "./store";

const MONTHS_EN = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A JST day as the card shows it; `weekday` is Sunday first (0–6). */
export interface DayParts {
	month: number;
	day: number;
	weekday: number;
}

type Titles = Record<CalendarChangeOperation, string>;

/**
 * The words of the calendar change cards, the desk's reasons, and the calendar change tools' refusals, in each
 * locale. Look them up with `calendarChangeWords(locale)`.
 */
export const calendarChangeWords = dictionary({
	ja: {
		day: (at: DayParts) =>
			`${at.month}/${at.day}（${"日月火水木金土"[at.weekday] ?? ""}）`,
		at: (day: string, clock: string) => `${day}${clock}`,
		timeRange: (start: string, end: string) => `${start}〜${end}`,
		allDay: (days: string) => `${days} 終日`,
		titles: {
			pending: {
				create: "予定を追加しますか？",
				update: "予定を変更しますか？",
				delete: "予定を削除しますか？",
				respond: "出欠を返事しますか？",
			} satisfies Titles,
			done: {
				create: "追加しました",
				update: "変更しました",
				delete: "削除しました",
				respond: "返事しました",
			} satisfies Titles,
			cancelled: {
				create: "予定の追加をやめました",
				update: "予定の変更をやめました",
				delete: "予定の削除をやめました",
				respond: "出欠の返事をやめました",
			} satisfies Titles,
			failed: {
				create: "予定を追加できませんでした",
				update: "予定を変更できませんでした",
				delete: "予定を削除できませんでした",
				respond: "出欠を返事できませんでした",
			} satisfies Titles,
		},
		responded: (response: string) => `${response}と返事しました`,
		responses: {
			accepted: "出席",
			declined: "欠席",
			tentative: "未定",
		} satisfies Record<EventResponse, string>,
		titleLine: (title: string) => `*タイトル*: ${title}`,
		whenLine: (when: string) => `*日時*: ${when}`,
		locationLine: (location: string) => `*場所*: ${location}`,
		descriptionLine: (description: string) => `*説明*: ${description}`,
		calendarLine: (calendar: string) => `*カレンダー*: ${calendar}`,
		responseLine: (response: string) => `*返事*: ${response}`,
		primaryCalendar: "メインのカレンダー",
		untitled: "（タイトルなし）",
		none: "（なし）",
		before: "*変更前*",
		after: "*変更後*",
		target: "*対象の予定*",
		notifyNoOne: "参加者はいないので、誰にも通知は届きません",
		notifyUpdate: (guests: number) =>
			`⚠️ 参加者 ${guests} 人全員に変更の通知が届きます`,
		notifyDelete: (guests: number) =>
			`⚠️ 参加者 ${guests} 人全員に取り消しの通知が届きます`,
		notifyRespond: "主催者と参加者に返事が届きます",
		confirmButton: "実行する",
		abortButton: "やめる",
		onlyRequesterPresses: (requester: string) =>
			`押せるのは ${requester} さんだけです`,
		eventLink: (url: string) => `📅 カレンダーの予定: ${url}`,
		noEventLink: "カレンダーの予定のリンクは返ってきませんでした",
		failureLine: (reason: string) => `⚠️ ${reason}`,
		failures: {
			not_linked: listCalendarEventsWords("ja").notLinked,
			not_found:
				"この予定はもうカレンダーにありません。予定を確かめてからもう一度頼んでください",
			not_attendee:
				"この予定にはもう招待されていません。予定を確かめてからもう一度頼んでください",
			changed:
				"確認のあとで予定が変わったので、実行しませんでした。予定を確かめてからもう一度頼んでください",
			in_past:
				"予定の日時がもう過ぎています。日時を決め直してからもう一度頼んでください",
			failed:
				"Google カレンダーが受け付けませんでした。少し待ってからもう一度頼んでください",
		} satisfies Record<CalendarChangeFailure, string>,
		cancelled: (requester: string) => `${requester} さんがやめました`,
		notRequester: (requester: string) =>
			`このカードのボタンを押せるのは ${requester} さんだけです`,
		unknownChange: "この予定の変更はもうありません",
		pressing:
			"この予定の変更はいま処理しています。少し待ってから見直してください",
		closed: {
			pending: "この予定の変更はまだ確認を待っています",
			done: "この予定の変更はもう済んでいます",
			cancelled: "この予定の変更はもうやめました",
			failed: "この予定の変更はもう失敗しています。もう一度頼んでください",
		} satisfies Record<CalendarChangeStatus, string>,
		notLinked: listCalendarEventsWords("ja").notLinked,
		readFailed: listCalendarEventsWords("ja").failed,
		eventNotFound: (eventId: string) =>
			`予定 ${eventId} はこのカレンダーに見つかりませんでした。list_calendar_events で予定の id と calendar_id を確かめてください`,
		notOrganizerUpdate:
			"この予定は自分が主催していないので変更できません。出られないときは、出欠の返事で欠席を返せます（「欠席で返事して」と頼んでください）",
		notOrganizerDelete:
			"この予定は自分が主催していないので削除できません。出られないときは、出欠の返事で欠席を返せます（「欠席で返事して」と頼んでください）",
		notAttendee: "この予定には招待されていないので、出欠は返事できません",
		organizerResponds:
			"この予定は自分が主催しているので、出欠の返事はありません。変えたいときは予定の変更を頼んでください",
		titleEmpty: "予定のタイトルが空です",
		titleTooLong: (max: number) =>
			`予定のタイトルが長すぎます。${max} 文字以内にしてください`,
		textTooLong: (field: string, max: number) =>
			`${field} が長すぎます。${max} 文字以内にしてください`,
		idEmpty: (field: string) => `${field} を指定してください`,
		timeInvalid: (value: string) =>
			`日時は YYYY-MM-DDTHH:mm（JST）、終日なら YYYY-MM-DD で指定してください: ${value}`,
		timeMixed:
			"始まりと終わりは、どちらも日時（YYYY-MM-DDTHH:mm）か、どちらも日付（YYYY-MM-DD）にしてください",
		timeReversed: (start: string, end: string) =>
			`終わり ${end} が始まり ${start} より前です`,
		timeIncomplete: "日時を変えるときは、start と end を両方指定してください",
		timeTooLong: (days: number) =>
			`予定が長すぎます。${days} 日以内にしてください`,
		timeInPast: (start: string) =>
			`${start} はもう過ぎています。これからの日時を指定してください`,
		nothingToChange:
			"変える内容がありません。title・start と end・location・description のどれかを指定してください",
		responseInvalid: (value: string) =>
			`返事は accepted・declined・tentative のどれかで指定してください: ${value}`,
		operationInvalid: (value: string) =>
			`operation は create・update・delete・respond のどれかで指定してください: ${value}`,
	},
	en: {
		day: (at) =>
			`${WEEKDAYS_EN[at.weekday] ?? ""}, ${MONTHS_EN[at.month - 1] ?? at.month} ${at.day}`,
		at: (day, clock) => `${day} ${clock}`,
		timeRange: (start, end) => `${start}–${end}`,
		allDay: (days) => `${days} (all day)`,
		titles: {
			pending: {
				create: "Add this event?",
				update: "Change this event?",
				delete: "Delete this event?",
				respond: "Answer this invitation?",
			},
			done: {
				create: "Added",
				update: "Changed",
				delete: "Deleted",
				respond: "Answered",
			},
			cancelled: {
				create: "Stopped adding the event",
				update: "Stopped changing the event",
				delete: "Stopped deleting the event",
				respond: "Stopped answering the invitation",
			},
			failed: {
				create: "Could not add the event",
				update: "Could not change the event",
				delete: "Could not delete the event",
				respond: "Could not answer the invitation",
			},
		},
		responded: (response) => `Answered: ${response}`,
		responses: {
			accepted: "Yes",
			declined: "No",
			tentative: "Maybe",
		},
		titleLine: (title) => `*Title*: ${title}`,
		whenLine: (when) => `*When*: ${when}`,
		locationLine: (location) => `*Where*: ${location}`,
		descriptionLine: (description) => `*Description*: ${description}`,
		calendarLine: (calendar) => `*Calendar*: ${calendar}`,
		responseLine: (response) => `*Answer*: ${response}`,
		primaryCalendar: "Your primary calendar",
		untitled: "(No title)",
		none: "(None)",
		before: "*Before*",
		after: "*After*",
		target: "*The event*",
		notifyNoOne: "The event has no guests, so no one is notified",
		notifyUpdate: (guests) =>
			`⚠️ All ${guests} guests will be notified of the change`,
		notifyDelete: (guests) =>
			`⚠️ All ${guests} guests will be notified of the cancellation`,
		notifyRespond: "The organizer and the guests will see your answer",
		confirmButton: "Do it",
		abortButton: "Stop",
		onlyRequesterPresses: (requester) => `Only ${requester} can press these`,
		eventLink: (url) => `📅 The event in Calendar: ${url}`,
		noEventLink: "Google did not return a link to the event",
		failureLine: (reason) => `⚠️ ${reason}`,
		failures: {
			not_linked: listCalendarEventsWords("en").notLinked,
			not_found:
				"The event is no longer in the calendar. Please check it and ask again",
			not_attendee:
				"You are no longer invited to the event. Please check it and ask again",
			changed:
				"The event changed after this card was shown, so nothing was done. Please check it and ask again",
			in_past:
				"The event's time has already passed. Please pick a new time and ask again",
			failed: "Google Calendar did not take it. Please ask again in a moment",
		},
		cancelled: (requester) => `${requester} stopped it`,
		notRequester: (requester) =>
			`Only ${requester} can press the buttons of this card`,
		unknownChange: "This change is no longer there",
		pressing:
			"This change is being handled right now. Please look again in a moment",
		closed: {
			pending: "This change is still waiting to be confirmed",
			done: "This change has already been made",
			cancelled: "This change has already been stopped",
			failed: "This change has already failed. Please ask again",
		},
		notLinked: listCalendarEventsWords("en").notLinked,
		readFailed: listCalendarEventsWords("en").failed,
		eventNotFound: (eventId) =>
			`No event ${eventId} in this calendar. Check the event's id and calendar_id with list_calendar_events`,
		notOrganizerUpdate:
			"You do not organize this event, so it cannot be changed. If you cannot attend, you can answer the invitation with No instead (ask to decline it)",
		notOrganizerDelete:
			"You do not organize this event, so it cannot be deleted. If you cannot attend, you can answer the invitation with No instead (ask to decline it)",
		notAttendee:
			"You are not invited to this event, so there is no invitation to answer",
		organizerResponds:
			"You organize this event, so there is no invitation to answer. Ask to change the event instead",
		titleEmpty: "The event title is empty",
		titleTooLong: (max) =>
			`The event title is too long. Keep it within ${max} characters`,
		textTooLong: (field, max) =>
			`${field} is too long. Keep it within ${max} characters`,
		idEmpty: (field) => `Give ${field}`,
		timeInvalid: (value) =>
			`Give the time as YYYY-MM-DDTHH:mm (JST), or YYYY-MM-DD for an all-day event: ${value}`,
		timeMixed:
			"Give both the start and the end as times (YYYY-MM-DDTHH:mm), or both as dates (YYYY-MM-DD)",
		timeReversed: (start, end) => `The end ${end} is before the start ${start}`,
		timeIncomplete: "To change the time, give both start and end",
		timeTooLong: (days) => `The event is too long. Keep it within ${days} days`,
		timeInPast: (start) =>
			`${start} has already passed. Give a time from now on`,
		nothingToChange:
			"Nothing to change. Give title, start and end, location or description",
		responseInvalid: (value) =>
			`Give the answer as accepted, declined or tentative: ${value}`,
		operationInvalid: (value) =>
			`Give the operation as create, update, delete or respond: ${value}`,
	},
});

/** The words of one locale; see {@link calendarChangeWords}. */
export type CalendarChangeWords = ReturnType<typeof calendarChangeWords>;
