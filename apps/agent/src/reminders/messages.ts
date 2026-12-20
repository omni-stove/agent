import { dictionary } from "../i18n/locale";
import { type TimeZone, zoneLabel, zoneSuffix } from "../i18n/time-zone";

/** A day as read from a shifted Date's UTC fields: `month` 1–12, `weekday` 0 (Sunday)–6. */
export interface DayParts {
	year: number;
	month: number;
	day: number;
	weekday: number;
}

const JA_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = [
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

/**
 * The words of reminders (`Reminders`), of the absence that defers them (`judgeAbsence`), and the dates and
 * times they and the reminder tools show (`timeLabel`, `dateLabel`). A mention `to` is passed as a chat
 * mention.
 *
 * @example
 *   remindersWords(locale).date({ year: 2026, month: 12, day: 8, weekday: 2 });
 */
export const remindersWords = dictionary({
	ja: {
		date: (at: DayParts) =>
			`${at.year}年${at.month}月${at.day}日(${JA_WEEKDAYS[at.weekday]})`,
		time: (date: string, hour: number, minutes: string, zone: TimeZone) =>
			`${date} ${hour}:${minutes}${zoneSuffix(zone, "ja")}`,
		awayUntil: (date: string) =>
			`${date}まで不在らしい。引き継ぐなら『@誰々 に引き継いで』と返信`,
		unansweredQuestions: (to: string, count: number, card: string) =>
			`${to} 未回答の質問 ${count} 件: [質問カード](${card})`,
		waitingDecision: (
			to: string,
			where: string,
			waiting: number,
			card: string,
		) =>
			`${to} ${where} が判断待ちで停止（未回答 ${waiting} 件）: [判断のカード](${card})`,
	},
	en: {
		date: (at: DayParts) =>
			`${EN_WEEKDAYS[at.weekday]}, ${EN_MONTHS[at.month - 1]} ${at.day}, ${at.year}`,
		time: (date: string, hour: number, minutes: string, zone: TimeZone) =>
			`${date}, ${hour}:${minutes} ${zoneLabel(zone)}`,
		awayUntil: (date: string) =>
			`Away until ${date}. To hand this over, reply "hand it over to @name"`,
		unansweredQuestions: (to: string, count: number, card: string) =>
			`${to} ${count === 1 ? "1 unanswered question" : `${count} unanswered questions`}: [question card](${card})`,
		waitingDecision: (
			to: string,
			where: string,
			waiting: number,
			card: string,
		) =>
			`${to} ${where} is on hold for a decision (${waiting} unanswered): [decision card](${card})`,
	},
});
