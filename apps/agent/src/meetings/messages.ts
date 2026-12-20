import { dictionary } from "../i18n/locale";
import { type TimeZone, zoneSuffix } from "../i18n/time-zone";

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

/** A slot's day and times in `zone`, as the card and the replies show it; `weekday` is Sunday first (0–6). */
export interface SlotParts {
	month: number;
	day: number;
	weekday: number;
	start: string;
	end: string;
	zone: TimeZone;
}

/**
 * The words of the meeting cards, the desk's reasons and notices, and `calendar`'s `find_slots`'s refusals and replies,
 * in each locale. Look them up with `meetingWords(locale)`.
 */
export const meetingWords = dictionary({
	ja: {
		slot: (at: SlotParts) =>
			`${at.month}/${at.day}（${"日月火水木金土"[at.weekday] ?? ""}）${at.start}〜${at.end}${zoneSuffix(at.zone, "ja")}`,
		day: (month: number, day: number) => `${month}/${day}`,
		titles: {
			proposed: "日程の候補",
			scheduled: "予定を入れました",
			cancelled: "日程調整をやめました",
		},
		titleLine: (title: string) => `*件名*: ${title}`,
		durationLine: (minutes: number) => `*長さ*: ${minutes}分`,
		attendeesLine: (names: string) => `*参加者*: ${names}`,
		unknownLine: (names: string) =>
			`⚠️ ${names} は空きが分からないので、候補はこの人の予定を見ていません`,
		chooseSlot: "全員が空いている枠です。入れる日時を押してください",
		noCandidatesLeft:
			"残りの候補はどれも埋まりました。期間を変えてもう一度頼んでください",
		abortButton: "やめる",
		onlyRequesterPresses: (requester: string) =>
			`押せるのは ${requester} さんだけです`,
		slotTaken: (slot: string) =>
			`⚠️ ${slot} は埋まっていました。残りの候補から選んでください`,
		scheduledLine: (slot: string) => `*日時*: ${slot}`,
		eventLink: (url: string) => `📅 カレンダーの予定: ${url}`,
		noEventLink: "カレンダーの予定のリンクは返ってきませんでした",
		meetLink: (url: string) => `🎥 Google Meet: ${url}`,
		minutesLink: (url: string) => `📝 議事録: ${url}`,
		minutesPlanned: "📝 予定を入れるときに、議事録のドキュメントも作ります",
		minutesFailed:
			"⚠️ 議事録のドキュメントは用意できませんでした。必要なら別に作ってください",
		minutesTitle: (title: string, date: string) => `${title} 議事録 ${date}`,
		minutesHeadings: {
			when: "日時",
			attendees: "参加者",
			agenda: "アジェンダ",
		},
		minutesDescription: (url: string) => `議事録: ${url}`,
		uninvitedLine: (names: string) =>
			`${names} は Google を連携していないので招待を送れませんでした。予定を直接伝えてください`,
		cancelled: (requester: string) => `${requester} さんが日程調整をやめました`,
		notRequester: (requester: string) =>
			`この日程調整のボタンを押せるのは ${requester} さんだけです`,
		unknownProposal: "この日程調整はもうありません",
		staleSlot:
			"その候補はもう出していません。カードの今の候補から選んでください",
		pressing:
			"この日程調整はいま処理しています。少し待ってから見直してください",
		closed: {
			proposed: "この日程調整はまだ候補を出しています",
			scheduled: "この日程調整はもう予定を入れました",
			cancelled: "この日程調整はもうやめました",
		},
		calendarUnavailable:
			"予定を入れられませんでした。Google を、カレンダーに予定を書ける許可付きで連携し直してから、もう一度押してください",
		calendarFailed:
			"Google カレンダーに予定を入れられませんでした。少し待ってからもう一度押してください",
		titleEmpty: "会議の件名が空です",
		titleTooLong: (max: number) =>
			`会議の件名が長すぎます。${max} 文字以内にしてください`,
		durationInvalid: (min: number, max: number) =>
			`会議の長さは ${min}〜${max} 分の整数で指定してください`,
		dateInvalid: (value: string) =>
			`日付は YYYY-MM-DD で指定してください: ${value}`,
		rangeReversed: (from: string, to: string) =>
			`期間の始まり ${from} が終わり ${to} より後です`,
		rangeInPast: (to: string) => `期間の終わり ${to} はもう過ぎています`,
		rangeTooLong: (days: number) =>
			`期間が長すぎます。${days} 日以内にしてください`,
		attendeeInvalid: (value: string) =>
			`参加者のユーザー ID として読めません: ${value}`,
		tooManyAttendees: (max: number) =>
			`参加者が多すぎます。依頼者を除いて ${max} 人までにしてください`,
		noSlots: (from: string, to: string) =>
			`${from}〜${to} の平日 10:00〜19:00 に、全員が空いている枠はありませんでした`,
	},
	en: {
		slot: (at) =>
			`${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][at.weekday] ?? ""}, ${MONTHS_EN[at.month - 1] ?? at.month} ${at.day} ${at.start}–${at.end}${zoneSuffix(at.zone, "en")}`,
		day: (month, day) => `${MONTHS_EN[month - 1] ?? month} ${day}`,
		titles: {
			proposed: "Meeting time options",
			scheduled: "Meeting scheduled",
			cancelled: "Scheduling stopped",
		},
		titleLine: (title) => `*Title*: ${title}`,
		durationLine: (minutes) => `*Length*: ${minutes} min`,
		attendeesLine: (names) => `*Attendees*: ${names}`,
		unknownLine: (names) =>
			`⚠️ Availability of ${names} is not known, so the options do not take their calendar into account`,
		chooseSlot: "Everyone is free at these times. Press the one to schedule",
		noCandidatesLeft:
			"Every remaining option has been taken. Please ask again with another period",
		abortButton: "Stop",
		onlyRequesterPresses: (requester) => `Only ${requester} can press these`,
		slotTaken: (slot) =>
			`⚠️ ${slot} has been taken. Please choose from the remaining options`,
		scheduledLine: (slot) => `*When*: ${slot}`,
		eventLink: (url) => `📅 The event in Calendar: ${url}`,
		noEventLink: "Google did not return a link to the event",
		meetLink: (url) => `🎥 Google Meet: ${url}`,
		minutesLink: (url) => `📝 Minutes: ${url}`,
		minutesPlanned:
			"📝 A minutes document will also be created when the event is added",
		minutesFailed:
			"⚠️ Could not prepare the minutes document. Please create one separately if needed",
		minutesTitle: (title, date) => `${title} Minutes ${date}`,
		minutesHeadings: {
			when: "When",
			attendees: "Attendees",
			agenda: "Agenda",
		},
		minutesDescription: (url) => `Minutes: ${url}`,
		uninvitedLine: (names) =>
			`${names} could not be invited, as they have not connected Google. Please tell them directly`,
		cancelled: (requester) => `${requester} stopped scheduling this meeting`,
		notRequester: (requester) =>
			`Only ${requester} can press the buttons of this meeting`,
		unknownProposal: "This meeting is no longer there",
		staleSlot:
			"That option is no longer offered. Please choose from the card's current options",
		pressing:
			"This meeting is being handled right now. Please look again in a moment",
		closed: {
			proposed: "This meeting is still offering options",
			scheduled: "This meeting has already been scheduled",
			cancelled: "Scheduling of this meeting has already been stopped",
		},
		calendarUnavailable:
			"Could not add the event. Please connect Google again with permission to write to your calendar, then press again",
		calendarFailed:
			"Could not add the event to Google Calendar. Please press again in a moment",
		titleEmpty: "The meeting title is empty",
		titleTooLong: (max) =>
			`The meeting title is too long. Keep it within ${max} characters`,
		durationInvalid: (min, max) =>
			`Give the meeting length as a whole number of minutes from ${min} to ${max}`,
		dateInvalid: (value) => `Give the date as YYYY-MM-DD: ${value}`,
		rangeReversed: (from, to) =>
			`The period starts on ${from}, after it ends on ${to}`,
		rangeInPast: (to) => `The period ended on ${to}, which has passed`,
		rangeTooLong: (days) =>
			`The period is too long. Keep it within ${days} days`,
		attendeeInvalid: (value) => `Not readable as a user ID: ${value}`,
		tooManyAttendees: (max) =>
			`Too many attendees. Keep them within ${max}, not counting the requester`,
		noSlots: (from, to) =>
			`No time from ${from} to ${to} (weekdays 10:00–19:00) has everyone free`,
	},
});

/** The words of one locale; see {@link meetingWords}. */
export type MeetingWords = ReturnType<typeof meetingWords>;
