import { dictionary } from "../i18n/locale";

/**
 * The words of the reminders users ask for: the notice posted when one is due (`handleNotice`), and the replies and
 * refusals (`ToolError`) of `set_reminder`, `list_reminders` and `cancel_reminder`. `to` is passed as the recipients'
 * chat mentions joined by spaces, and times as `jstLabel` writes them.
 *
 * @example
 *   noticeWords(locale).notice(mention(user), "経費の締め");
 */
export const noticeWords = dictionary({
	ja: {
		notice: (to: string, text: string) => `${to} リマインダー: ${text}`,
		where: (destination: "thread" | "channel"): string =>
			destination === "channel" ? "チャンネル" : "このスレッド",
		setOnce: (id: number, at: string, where: string, to: string | null) =>
			`リマインダー #${id}: ${at} に${where}で${to === null ? "" : `${to} に`}お知らせします`,
		setRecurring: (
			id: number,
			rule: string,
			next: string,
			where: string,
			to: string | null,
		) =>
			`リマインダー #${id}: \`${rule}\`（JST）ごとに${where}で${to === null ? "" : `${to} に`}お知らせします。次は ${next} です`,
		emptyText: "お知らせする内容が空です",
		textTooLong: (max: number) =>
			`お知らせする内容が長すぎます。${max} 文字以内にしてください`,
		whenMissing:
			"いつ知らせるかがありません。一度きりなら日時を、定期なら cron の規則を1つだけ渡してください",
		whenTwice:
			"日時と cron の規則の両方があります。一度きりなら日時を、定期なら cron の規則を1つだけ渡してください",
		unreadableAt: (given: string) =>
			`${given} を日時として読めません。YYYY-MM-DDTHH:MM（JST）で渡してください`,
		atPassed: (at: string) =>
			`${at} はもう過ぎています。これから先の日時を指定してください`,
		unreadableRule: (given: string) =>
			`${given} を cron の規則として読めません。「分 時 日 月 曜日」の5項目（JST、例: 金曜17時なら 0 17 * * 5）で渡してください`,
		tooFrequent: (given: string) =>
			`${given} は1時間より短い間隔で送ることになります。定期のリマインダーは1時間以上あけてください`,
		neverDue: (given: string) =>
			`${given} に当てはまる日時がありません（例: 2月31日）。規則を見直してください`,
		unboundChannel:
			"このスレッドのチャンネルは repo に紐付いていないので、チャンネルには送れません。スレッドに送るなら送り先を指定せずに頼んでください",
		unknownDestination: (given: string) =>
			`送り先 ${given} がわかりません。thread か channel を指定してください`,
		recipientInvalid: (given: string) =>
			`${given} を知らせる相手のユーザー ID として読めません`,
		tooManyRecipients: (max: number) =>
			`知らせる相手が多すぎます。${max} 人以内にしてください`,
		noneActive: "このスレッドに有効なリマインダーはありません",
		listed: (count: number) =>
			`このスレッドの有効なリマインダーは ${count} 件です`,
		listLine: (
			id: number,
			text: string,
			next: string,
			rule: string | null,
			where: string,
			to: string,
		) =>
			`- #${id} ${text}: 次は ${next}${rule === null ? "" : `（\`${rule}\` ごと）`}、${where}の ${to} へ`,
		unreadableId: (given: string) =>
			`${given} はリマインダーの番号として読めません。list_reminders の id を渡してください`,
		notFound: (id: number) =>
			`このスレッドに取り消せるリマインダー #${id} はありません`,
		notAllowed: (id: number) =>
			`リマインダー #${id} を取り消せるのは、作った人と agent の管理者だけです`,
		cancelled: (id: number, text: string) =>
			`リマインダー #${id}「${text}」を取り消しました`,
	},
	en: {
		notice: (to, text) => `${to} Reminder: ${text}`,
		where: (destination) =>
			destination === "channel" ? "the channel" : "this thread",
		setOnce: (id, at, where, to) =>
			`Reminder #${id}: I'll post in ${where}${to === null ? "" : ` for ${to}`} at ${at}`,
		setRecurring: (id, rule, next, where, to) =>
			`Reminder #${id}: I'll post in ${where}${to === null ? "" : ` for ${to}`} on \`${rule}\` (JST). The next one is ${next}`,
		emptyText: "There is nothing to remind of",
		textTooLong: (max) =>
			`The reminder is too long. Keep it within ${max} characters`,
		whenMissing:
			"When to remind is missing. Pass either a date and time for a one-time reminder, or a cron rule for a recurring one",
		whenTwice:
			"Both a date and time and a cron rule were given. Pass only one: a date and time for a one-time reminder, or a cron rule for a recurring one",
		unreadableAt: (given) =>
			`${given} is not a date and time I can read. Pass YYYY-MM-DDTHH:MM in JST`,
		atPassed: (at) => `${at} has already passed. Give a time in the future`,
		unreadableRule: (given) =>
			`${given} is not a cron rule I can read. Pass the five fields "minute hour day month weekday" in JST (e.g. 0 17 * * 5 for Fridays at 17:00)`,
		tooFrequent: (given) =>
			`${given} would post more than once an hour. Keep recurring reminders at least an hour apart`,
		neverDue: (given) =>
			`${given} never comes round (e.g. February 31). Check the rule`,
		unboundChannel:
			"This thread's channel is not bound to a repo, so I can't post to the channel. Ask without a destination to be reminded in the thread",
		unknownDestination: (given) =>
			`I don't know the destination ${given}. Use thread or channel`,
		recipientInvalid: (given) =>
			`${given} is not a user ID I can remind`,
		tooManyRecipients: (max) =>
			`Too many people to remind. Keep them within ${max}`,
		noneActive: "This thread has no active reminders",
		listed: (count) =>
			count === 1
				? "This thread has 1 active reminder"
				: `This thread has ${count} active reminders`,
		listLine: (id, text, next, rule, where, to) =>
			`- #${id} ${text}: next ${next}${rule === null ? "" : ` (every \`${rule}\`)`}, for ${to} in ${where}`,
		unreadableId: (given) =>
			`${given} is not a reminder number. Pass an id from list_reminders`,
		notFound: (id) => `This thread has no reminder #${id} to cancel`,
		notAllowed: (id) =>
			`Only whoever set reminder #${id} and the agent's admins can cancel it`,
		cancelled: (id, text) => `Cancelled reminder #${id} "${text}"`,
	},
});
