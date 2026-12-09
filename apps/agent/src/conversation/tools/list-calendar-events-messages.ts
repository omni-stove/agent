import { dictionary } from "../../i18n/locale";

/**
 * The words `list_calendar_events` shows: the reasons a read is refused or failed (`ToolError`), and the title of
 * an event that has none.
 *
 * @example
 *   listCalendarEventsWords(locale).rangeTooLong(31);
 */
export const listCalendarEventsWords = dictionary({
	ja: {
		dateInvalid: (value: string) =>
			`日付は YYYY-MM-DD で指定してください: ${value}`,
		rangeReversed: (from: string, to: string) =>
			`期間の始まり ${from} が終わり ${to} より後です`,
		rangeTooLong: (days: number) =>
			`期間が長すぎます。${days} 日以内にしてください`,
		notLinked:
			"Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してから、もう一度頼んでください",
		failed:
			"Google カレンダーの予定を読めませんでした。少し待ってからもう一度頼んでください",
		untitled: "（タイトルなし）",
	},
	en: {
		dateInvalid: (value) => `Give the date as YYYY-MM-DD: ${value}`,
		rangeReversed: (from, to) =>
			`The period starts on ${from}, after it ends on ${to}`,
		rangeTooLong: (days) =>
			`The period is too long. Keep it within ${days} days`,
		notLinked:
			"Can't read your Google Calendar. Connect Google with permission to read your calendar's events, then ask again",
		failed:
			"Couldn't read the events of your Google Calendar. Please ask again in a moment",
		untitled: "(No title)",
	},
});
