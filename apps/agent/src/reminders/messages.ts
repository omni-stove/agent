import { dictionary } from "../i18n/locale";

/** A JST day as read from a shifted Date's UTC fields: `month` 1–12, `weekday` 0 (Sunday)–6. */
export interface JstDay {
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
 * The words of reminders (`Reminders`), of the absence that defers them (`judgeAbsence`), and the JST dates and
 * times they and the reminder tools show (`jstLabel`, `jstDateLabel`). A mention `to` is passed as a chat
 * mention.
 *
 * @example
 *   remindersWords(locale).date({ year: 2026, month: 12, day: 8, weekday: 2 });
 */
export const remindersWords = dictionary({
	ja: {
		date: (at: JstDay) =>
			`${at.year}年${at.month}月${at.day}日(${JA_WEEKDAYS[at.weekday]})`,
		time: (date: string, hour: number, minutes: string) =>
			`${date} ${hour}:${minutes}`,
		awayUntil: (date: string) =>
			`${date}まで不在のようです。引き継ぐなら『@誰々 に引き継いで』と返信してください`,
		unansweredQuestions: (to: string, count: number, card: string) =>
			`${to} 未回答の質問が ${count} 件あります。[質問カード](${card})のボタンか、このスレッドへの返信で答えてください`,
		waitingDecision: (
			to: string,
			where: string,
			waiting: number,
			card: string,
		) =>
			`${to} ${where} の作業が判断を待って止まっています（未回答の判断 ${waiting} 件）。[判断のカード](${card})で選んでください`,
	},
	en: {
		date: (at: JstDay) =>
			`${EN_WEEKDAYS[at.weekday]}, ${EN_MONTHS[at.month - 1]} ${at.day}, ${at.year}`,
		time: (date: string, hour: number, minutes: string) =>
			`${date}, ${hour}:${minutes} JST`,
		awayUntil: (date: string) =>
			`They seem to be away until ${date}. To hand this over, reply "hand it over to @name".`,
		unansweredQuestions: (to: string, count: number, card: string) =>
			`${to} ${count === 1 ? "1 question is" : `${count} questions are`} still unanswered. Answer with the buttons on the [question card](${card}) or by replying in this thread.`,
		waitingDecision: (
			to: string,
			where: string,
			waiting: number,
			card: string,
		) =>
			`${to} Work on ${where} is on hold until a decision is made (${waiting === 1 ? "1 decision" : `${waiting} decisions`} unanswered). Choose on the [decision card](${card}).`,
	},
});
