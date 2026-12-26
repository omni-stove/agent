import { dictionary } from "../i18n/locale";
import type { MaterialKind } from "./model";

/** The words of the weekly report's draft, in each language. */
export const weeklyReportWords = dictionary<{
	done: string;
	decided: string;
	next: string;
	none: string;
	material: Record<MaterialKind, string>;
	notLinked: string;
	failed: string;
	/** The last line of the draft: what it was written without, and what only in part. */
	missing: (
		left: readonly { name: string; why: string }[],
		partial: readonly string[],
	) => string;
	/** Joins an item and its links. */
	withLinks: (text: string, links: readonly string[]) => string;
}>({
	ja: {
		done: "やったこと",
		decided: "決まったこと",
		next: "来週の予定",
		none: "なし",
		material: {
			calendar: "Google カレンダーの予定",
			tasks: "Google Tasks の完了した ToDo",
			pulls: "GitHub の merge された PR",
			posts: "チャンネルでの投稿",
		},
		notLinked: "未連携",
		failed: "読めなかった",
		missing: (left, partial) =>
			[
				left.length === 0
					? ""
					: `入っていない材料: ${left.map(({ name, why }) => `${name}（${why}）`).join("、")}。`,
				partial.length === 0
					? ""
					: `一部だけ入っている材料: ${partial.join("、")}。`,
			].join(""),
		withLinks: (text, links) =>
			links.length === 0 ? text : `${text}（${links.join("、")}）`,
	},
	en: {
		done: "Done",
		decided: "Decided",
		next: "Next week",
		none: "None",
		material: {
			calendar: "Google Calendar events",
			tasks: "completed Google Tasks to-dos",
			pulls: "merged GitHub pull requests",
			posts: "channel posts",
		},
		notLinked: "not linked",
		failed: "could not be read",
		missing: (left, partial) =>
			[
				left.length === 0
					? ""
					: `Left out: ${left.map(({ name, why }) => `${name} (${why})`).join(", ")}.`,
				partial.length === 0 ? "" : `Only in part: ${partial.join(", ")}.`,
			]
				.filter((sentence) => sentence !== "")
				.join(" "),
		withLinks: (text, links) =>
			links.length === 0 ? text : `${text} (${links.join(", ")})`,
	},
});
