import { dictionary } from "../../i18n/locale";

/**
 * The words the `calendar` tool shows of its own: the refusal of an operation it does not offer, and for `list`
 * the reasons a read is refused or failed (`ToolError`), the title of an event that has none, and the note asking to
 * link Google again when only the primary calendar could be read.
 *
 * @example
 *   listCalendarEventsWords(locale).rangeTooLong(31);
 */
export const listCalendarEventsWords = dictionary({
	ja: {
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`operation は ${allowed.join("・")} のどれかで指定してください: ${given}`,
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
		calendarInvalid: (value: string) =>
			`カレンダーは名前の一部を文字列で指定してください: ${value}`,
		calendarNotFound: (query: string, names: readonly string[]) =>
			names.length === 0
				? `「${query}」という名前のカレンダーはありません。読めるカレンダーがありません`
				: `「${query}」という名前のカレンダーはありません。読めるカレンダー: ${names.join("、")}`,
		calendarPrimaryOnly: (query: string) =>
			`「${query}」という名前のカレンダーを読めません。いまはメインのカレンダーしか読めないので、共有カレンダーなどほかのカレンダーも読むには、Google との連携をやり直してから、もう一度頼んでください`,
		primaryOnly:
			"メインのカレンダーの予定だけを読みました。共有カレンダーなどほかのカレンダーの予定も読むには、Google との連携をやり直してください",
	},
	en: {
		unknownOperation: (given, allowed) =>
			`Give the operation as one of ${allowed.join(", ")}: ${given}`,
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
		calendarInvalid: (value) =>
			`Give the calendar as part of its name: ${value}`,
		calendarNotFound: (query, names) =>
			names.length === 0
				? `There is no calendar named "${query}". No calendar can be read`
				: `There is no calendar named "${query}". The calendars that can be read: ${names.join(", ")}`,
		calendarPrimaryOnly: (query) =>
			`Can't read a calendar named "${query}". Only your main calendar can be read for now; to read your other calendars too, such as shared ones, connect Google again, then ask again`,
		primaryOnly:
			"Only the events of your main calendar were read. To read the events of your other calendars too, such as shared ones, connect Google again",
	},
});
