import { dictionary } from "../i18n/locale";

/**
 * The words of channel notes: what `channel_note` replies and refuses. `body` is a note's text as it was kept, and is
 * shown quoted, so that the poster sees exactly what the agent will keep in mind.
 *
 * @example
 *   channelNoteWords(locale).saved(note.number, note.body);
 */
export const channelNoteWords = dictionary({
	ja: {
		saved: (number: number, body: string) =>
			`このチャンネルの覚え書き #${number} を残しました\n${quote(body)}`,
		updated: (number: number, body: string) =>
			`このチャンネルの覚え書き #${number} を変更しました\n${quote(body)}`,
		deleted: (number: number, body: string) =>
			`このチャンネルの覚え書き #${number} を消しました\n${quote(body)}`,
		listed: (count: number) =>
			`このチャンネルの覚え書きは ${count} 件です`,
		listLine: (number: number, body: string) =>
			`- #${number}: ${oneLine(body)}`,
		none: "このチャンネルの覚え書きはまだありません",
		full: (max: number) =>
			`このチャンネルの覚え書きは ${max} 件でいっぱいなので、残せませんでした。要らなくなったものを消すか、いくつかを 1 件にまとめてから、もう一度頼んでください`,
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		textMissing: "覚え書きの本文がありません",
		textTooLong: (max: number) =>
			`覚え書きは 1 件 ${max} 文字以内にしてください`,
		numberMissing: "覚え書きの番号を 1 以上の整数で指定してください",
		notFound: (number: number, numbers: readonly number[]) =>
			numbers.length === 0
				? `このチャンネルに覚え書き #${number} はありません。まだ 1 件もありません`
				: `このチャンネルに覚え書き #${number} はありません。あるのは ${numbers.map((each) => `#${each}`).join("・")} です`,
	},
	en: {
		saved: (number, body) =>
			`Kept note #${number} for this channel\n${quote(body)}`,
		updated: (number, body) =>
			`Changed note #${number} of this channel\n${quote(body)}`,
		deleted: (number, body) =>
			`Deleted note #${number} of this channel\n${quote(body)}`,
		listed: (count) =>
			`This channel has ${count} ${count === 1 ? "note" : "notes"}`,
		listLine: (number, body) => `- #${number}: ${oneLine(body)}`,
		none: "This channel has no notes yet",
		full: (max) =>
			`This channel already has ${max} notes, the most it can keep, so nothing was kept. Delete ones no longer needed, or merge some into one, then ask again`,
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		textMissing: "The note has no text",
		textTooLong: (max) => `Keep each note within ${max} characters`,
		numberMissing: "Give the note's number as a whole number from 1",
		notFound: (number, numbers) =>
			numbers.length === 0
				? `This channel has no note #${number}. It has none yet`
				: `This channel has no note #${number}. It has ${numbers.map((each) => `#${each}`).join(", ")}`,
	},
});

function quote(body: string): string {
	return body
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
}

function oneLine(body: string): string {
	return body.replace(/\s+/g, " ");
}
