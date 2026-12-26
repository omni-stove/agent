import { dictionary } from "../i18n/locale";

/**
 * The words of the prep of the day's meetings a morning agenda offers: the card of its buttons, the prep shown to its
 * owner alone when they press one, and what a press is told when it shows nothing.
 */
export const meetingPrepWords = dictionary<{
	cardTitle: string;
	/** The card's line: who alone may open the preps. */
	cardLine: (owner: string) => string;
	/** A button's label: the meeting's start (none for an all-day one) and its title. */
	button: (time: string | null, title: string) => string;
	untitled: string;
	/** The prep's first line: the meeting and when the past meeting it was written from was. */
	heading: (title: string, previous: string) => string;
	decisions: string;
	todos: string;
	none: string;
	todo: (task: string, owner: string | null, unconfirmed: boolean) => string;
	sources: (links: readonly string[]) => string;
	unreadSources: (links: readonly string[]) => string;
	notOwner: string;
	gone: string;
	unsupported: string;
}>({
	ja: {
		cardTitle: "準備メモ",
		cardLine: (owner) =>
			`前回の記録がある会議の準備メモです。ボタンを押すと ${owner} にだけ見える形で出します`,
		button: (time, title) => (time === null ? title : `${time} ${title}`),
		untitled: "（タイトルなし）",
		heading: (title, previous) =>
			`**${title}** の準備メモ（前回 ${previous} の記録から）`,
		decisions: "前回の決定事項",
		todos: "残りの TODO",
		none: "なし",
		todo: (task, owner, unconfirmed) =>
			`- ${task}${owner === null ? "" : `（担当: ${owner}）`}${unconfirmed ? "［完了は未確認］" : ""}`,
		sources: (links) => `元の文書: ${links.join("、")}`,
		unreadSources: (links) => `読めなかった文書: ${links.join("、")}`,
		notOwner:
			"この準備メモは、朝の予定まとめを頼んだ本人だけが見られます。議事録は会議の参加者だけのものだからです",
		gone: "この準備メモはもうありません。次の朝の予定まとめから見てください",
		unsupported:
			"準備メモは、本人にだけ見える形で出せる Slack でだけ見られます",
	},
	en: {
		cardTitle: "Meeting prep",
		cardLine: (owner) =>
			`Prep for the meetings that have a record of the last one. Press a button to have it shown to ${owner} alone`,
		button: (time, title) => (time === null ? title : `${time} ${title}`),
		untitled: "(No title)",
		heading: (title, previous) =>
			`Prep for **${title}** (from the record of ${previous})`,
		decisions: "Decided last time",
		todos: "Open TODOs",
		none: "None",
		todo: (task, owner, unconfirmed) =>
			`- ${task}${owner === null ? "" : ` (owner: ${owner})`}${unconfirmed ? " [not confirmed done]" : ""}`,
		sources: (links) => `Documents: ${links.join(", ")}`,
		unreadSources: (links) => `Could not read: ${links.join(", ")}`,
		notOwner:
			"Only whoever asked for the morning agenda can see this prep, as the minutes belong to the meeting's attendees",
		gone: "This prep is no longer kept. See the next morning agenda's",
		unsupported:
			"The meeting prep can only be shown on Slack, where it can be shown to one person alone",
	},
});
