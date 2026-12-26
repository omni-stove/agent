import { dictionary } from "../i18n/locale";
import { type TimeZone, zoneLabel } from "../i18n/time-zone";

/** The parts of a day the words put together, e.g. for 「11/12（木）」. */
export interface ChecklistDayParts {
	month: number;
	day: number;
	/** 0 for Sunday, as `Date.getUTCDay`. */
	weekday: number;
}

const JA_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const plural = (count: number) => (count === 1 ? "" : "s");

/**
 * The words of a checklist's cards and posts, and of what pressing their buttons tells the presser, by the checklist's
 * language. The checklist's name, its steps and people's names are shown as written and are not here.
 *
 * @example
 *   checklistCardWords(run.locale).run.progress(1, 3);
 */
export const checklistCardWords = dictionary({
	ja: {
		day: ({ month, day, weekday }: ChecklistDayParts) =>
			`${month}/${day}（${JA_WEEKDAYS[weekday]}）`,
		/** Joins what is said of a step on its second line. */
		separator: "・",
		/** Starts the second line of a step, under its text. */
		indent: "　",
		assignee: (name: string) => `担当 ${name}`,
		due: (day: string) => `期限 ${day}`,
		condition: {
			github: "GitHub を連携すると自動で完了",
			google: "Google を連携すると自動で完了",
			channel: (channel: string) => `${channel} に入ると自動で完了`,
		},
		run: {
			title: (name: string) => `📋 ${name}`,
			subject: (mention: string) => `${mention} さんのチェックリストです。`,
			progress: (done: number, total: number) =>
				`${total} 項目中 ${done} 項目が完了`,
			complete: (number: number) => `✓ ${number} を完了`,
			hint:
				"終わった項目のボタンを押してください。押せるのは担当の人と管理者だけです。",
			completed: "🎉 すべての項目が完了しました。",
			cancelled: "このチェックリストは取り消されました。",
		},
		remind: (mention: string, name: string) =>
			`${mention} 「${name}」で期限が来ている項目です。`,
		remindLine: (number: number, text: string, due: string) =>
			`• ${number}. ${text}（期限 ${due}）`,
		done: (name: string) => `🎉 「${name}」の項目がすべて完了しました。`,
		draft: {
			newTitle: "このチェックリストを登録する？",
			reviseTitle: "チェックリストをこう変える？",
			name: "名前",
			trigger: "始まるとき",
			triggers: {
				team_join: "ワークスペースに人が参加したとき",
				member_joined_channel: (channel: string) =>
					`${channel} に人が参加したとき`,
				schedule: (cron: string) => `スケジュール \`${cron}\``,
			},
			channel: "投稿先",
			timeZone: (zone: TimeZone) => `タイムゾーン: ${zoneLabel(zone)}`,
			items: "項目",
			subject: "参加した本人",
			due: (days: number) =>
				days === 0 ? "始まった日" : `始まってから ${days} 営業日`,
			confirmNew: "登録する",
			confirmRevise: "変える",
			discard: "やめる",
			hint:
				"直したいところはスレッドで返信してください。ボタンを押せるのは agent の管理者だけで、押すまで有効になりません。",
			applied: "✅ 登録しました。",
			revised: "✅ 変えました。",
			discarded: "やめました。",
			failed: (reason: string) => `登録できませんでした: ${reason}`,
		},
		press: {
			notFound: "このチェックリストは見つかりません。",
			done: (finished: boolean) =>
				finished
					? "完了にしました。これですべての項目が終わりです。"
					: "完了にしました。",
			alreadyDone: "この項目はもう完了しています。",
			notActive: "このチェックリストはもう終わったか、取り消されています。",
			automatic: "この項目は連携すると自動で完了になります。",
			notAssignee: "この項目を完了にできるのは、担当の人と管理者だけです。",
			notAdmin:
				"チェックリストの登録と変更を確かめられるのは agent の管理者だけです。",
			draftSettled: "このカードはもう使えません。",
			nameTaken: "同じ名前のチェックリストがもうあります。",
			changed:
				"確認カードを出した後にチェックリストが変えられています。もう一度頼んでください。",
			templateGone: "変えようとしたチェックリストはもうありません。",
			failed: "うまくいきませんでした。少し待ってからもう一度押してください。",
		},
	},
	en: {
		day: ({ month, day, weekday }: ChecklistDayParts) =>
			`${EN_WEEKDAYS[weekday]} ${month}/${day}`,
		separator: ", ",
		indent: "    ",
		assignee: (name: string) => name,
		due: (day: string) => `due ${day}`,
		condition: {
			github: "done once GitHub is linked",
			google: "done once Google is linked",
			channel: (channel: string) => `done once in ${channel}`,
		},
		run: {
			title: (name: string) => `📋 ${name}`,
			subject: (mention: string) => `A checklist for ${mention}.`,
			progress: (done: number, total: number) =>
				`${done} of ${total} steps done`,
			complete: (number: number) => `✓ Done ${number}`,
			hint:
				"Press a step's button once it is done. Only its assignee and admins can.",
			completed: "🎉 Every step is done.",
			cancelled: "This checklist was called off.",
		},
		remind: (mention: string, name: string) =>
			`${mention} These steps of "${name}" are due.`,
		remindLine: (number: number, text: string, due: string) =>
			`• ${number}. ${text} (due ${due})`,
		done: (name: string) => `🎉 Every step of "${name}" is done.`,
		draft: {
			newTitle: "Register this checklist?",
			reviseTitle: "Change the checklist to this?",
			name: "Name",
			trigger: "Starts",
			triggers: {
				team_join: "When someone joins the workspace",
				member_joined_channel: (channel: string) =>
					`When someone joins ${channel}`,
				schedule: (cron: string) => `On the schedule \`${cron}\``,
			},
			channel: "Posted in",
			timeZone: (zone: TimeZone) => `Time zone: ${zoneLabel(zone)}`,
			items: "Steps",
			subject: "the person who joined",
			due: (days: number) =>
				days === 0
					? "the day it starts"
					: `${days} business day${plural(days)} after it starts`,
			confirmNew: "Register",
			confirmRevise: "Change",
			discard: "Cancel",
			hint:
				"Reply in the thread with what to fix. Only admins of the agent can press the buttons, and nothing takes effect before that.",
			applied: "✅ Registered.",
			revised: "✅ Changed.",
			discarded: "Cancelled.",
			failed: (reason: string) => `Could not register it: ${reason}`,
		},
		press: {
			notFound: "This checklist was not found.",
			done: (finished: boolean) =>
				finished ? "Marked done. That was the last step." : "Marked done.",
			alreadyDone: "This step is done already.",
			notActive: "This checklist is over or was called off.",
			automatic: "This step is done on its own once the link is made.",
			notAssignee: "Only the step's assignee and admins can mark it done.",
			notAdmin:
				"Only admins of the agent can confirm registering or changing a checklist.",
			draftSettled: "This card can no longer be used.",
			nameTaken: "A checklist of the same name exists already.",
			changed:
				"The checklist was changed after this card was posted. Please ask again.",
			templateGone: "The checklist to change is gone.",
			failed: "That did not work. Please wait a moment and press again.",
		},
	},
});
