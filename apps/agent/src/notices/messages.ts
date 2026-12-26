import { dictionary } from "../i18n/locale";
import { type TimeZone, zoneLabel } from "../i18n/time-zone";

/**
 * The words of the reminders users ask for: the notice or morning agenda posted when one is due, and what a `prompt`
 * reminder posts when its run fails or is stopped (`handleNotice`), and the replies and refusals (`ToolError`) of the
 * `reminder` tool's `set` (with or without `agenda` or `prompt`), `list` and
 * `cancel`. `to` is passed as the recipients' chat mentions joined by spaces, and times as `timeLabel` writes
 * them.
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
			skipHolidays: boolean,
			zone: TimeZone,
		) =>
			`リマインダー #${id}: \`${rule}\`（${zoneLabel(zone)}${skipHolidays ? "、日本の休日を除く" : ""}）ごとに${where}で${to === null ? "" : `${to} に`}お知らせします。次は ${next} です${skipHolidays ? "。休日には送りません" : ""}`,
		promptSet: (
			id: number,
			summary: string,
			rule: string | null,
			next: string,
			where: string,
			to: string | null,
			skipHolidays: boolean,
			zone: TimeZone,
		) =>
			`プロンプト #${id}「${summary}」: ${rule === null ? `${next} に` : `\`${rule}\`（${zoneLabel(zone)}${skipHolidays ? "、日本の休日を除く" : ""}）ごとに`}、頼んだ人の権限で読んで実行し、伝えることがあるときだけ${where}に${to === null ? "" : `${to} へのメンション付きで`}投稿します。伝えることが無ければ投稿しません。${rule === null ? "" : `次の実行は ${next} です。`}${skipHolidays ? "休日には実行しません。" : ""}止めるときは #${id} の取り消しを頼んでください`,
		promptName: (summary: string) => `プロンプト「${summary}」`,
		promptFailed: (id: number, next: string | null) =>
			`プロンプト #${id} の実行に失敗しました。${next === null ? "" : `次は ${next} に実行します`}`,
		promptStopped: (id: number, to: string) =>
			`${to} プロンプト #${id} を止めました。頼んだ人が agent を使えなくなったためです`,
		emptyText: "お知らせする内容が空です",
		textTooLong: (max: number) =>
			`お知らせする内容が長すぎます。${max} 文字以内にしてください`,
		textAndPrompt:
			"お知らせする内容と実行するプロンプトの両方があります。どちらか1つだけ渡してください",
		promptTooLong: (max: number) =>
			`プロンプトが長すぎます。${max} 文字以内にしてください`,
		tooManyPrompts: (max: number) =>
			`このスレッドで動いているプロンプトが ${max} 件あります。どれかを取り消してから頼んでください`,
		holidaysNeedCron:
			"休日に送らない設定は、cron の規則で繰り返すものにだけ付けられます",
		whenMissing:
			"いつ知らせるかがありません。一度きりなら日時を、定期なら cron の規則を1つだけ渡してください",
		whenTwice:
			"日時と cron の規則の両方があります。一度きりなら日時を、定期なら cron の規則を1つだけ渡してください",
		unreadableAt: (given: string) =>
			`${given} を日時として読めません。YYYY-MM-DDTHH:MM で渡してください`,
		atPassed: (at: string) =>
			`${at} はもう過ぎています。これから先の日時を指定してください`,
		unreadableRule: (given: string) =>
			`${given} を cron の規則として読めません。「分 時 日 月 曜日」の5項目（例: 金曜17時なら 0 17 * * 5）で渡してください`,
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
			to: string | null,
			skipHolidays: boolean,
		) =>
			`- #${id} ${text}: 次は ${next}${rule === null ? "" : `（\`${rule}\` ごと${skipHolidays ? "、休日は送らない" : ""}）`}、${to === null ? `${where}へ` : `${where}の ${to} へ`}`,
		unreadableId: (given: string) =>
			`${given} はリマインダーの番号として読めません。reminder の list の id を渡してください`,
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`operation は ${allowed.join("・")} のどれかで指定してください: ${given}`,
		notFound: (id: number) =>
			`このスレッドに取り消せるリマインダー #${id} はありません`,
		notAllowed: (id: number) =>
			`リマインダー #${id} を取り消せるのは、作った人と agent の管理者だけです`,
		cancelled: (id: number, text: string) =>
			`リマインダー #${id}「${text}」を取り消しました`,
		agendaName: "朝の予定まとめ",
		agendaHeading: (to: string, day: string) => `${to} ${day} の予定です`,
		agendaNone: (to: string) => `${to} 今日の予定はありません`,
		agendaAllDay: "終日",
		agendaUntitled: "（タイトルなし）",
		agendaEvent: (
			time: string,
			title: string,
			meet: string | null,
			overlaps: boolean,
		) =>
			`- ${time} ${title}${meet === null ? "" : `（Meet: ${meet}）`}${overlaps ? " ⚠️ 重なりあり" : ""}`,
		agendaMore: "- ほかにも予定があります。Google カレンダーで確かめてください",
		agendaTasks: "ToDo",
		agendaTask: (title: string, due: string) => `- ${title}（期限 ${due}）`,
		agendaNotLinked: (to: string) =>
			`${to} 朝の予定まとめをお送りする時刻ですが、Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してください（「Google と連携して」と頼めます）`,
		agendaFailed: (to: string) =>
			`${to} Google カレンダーの予定を読めませんでした。今日の予定は Google カレンダーで確かめてください`,
		agendaSet: (
			id: number,
			rule: string,
			where: string,
			next: string,
			replaced: readonly number[],
			zone: TimeZone,
		) =>
			`朝の予定まとめ #${id}: \`${rule}\`（${zoneLabel(zone)}、日本の休日を除く）ごとに${where}でその日の予定をお知らせします。次は ${next} です${replaced.length === 0 ? "" : `。前の設定（${replaced.map((old) => `#${old}`).join("、")}）は置き換えました`}`,
		agendaUnavailable:
			"いまは朝の予定まとめを設定できません。Google カレンダーを読めるようになってから、もう一度頼んでください",
		agendaAt:
			"朝の予定まとめは繰り返しで送るものなので、日時ではなく cron の規則で渡してください（省けば平日 8:30）",
		agendaOthers:
			"朝の予定まとめは、頼んだ人自身のカレンダーの予定を本人に送るものです。ほかの人の分は、その人から頼んでもらってください",
		agendaPrepSet:
			"。前回の記録がある会議には［準備メモ］ボタンを付けます。押すと頼んだ本人にだけ見えます",
		agendaPrepPlatform:
			"準備メモは議事録から書くので、本人にだけ見える形で出せる Slack でだけ付けられます",
		agendaPrepChannel:
			"準備メモのボタンはスレッドに出すので、準備メモ付きの朝の予定まとめはこのスレッドに送るものだけにできます",
		weeklyReportName: "週報の下書き",
		weeklyReportSet: (
			id: number,
			rule: string,
			next: string,
			channels: string | null,
			replaced: readonly number[],
			zone: TimeZone,
		) =>
			`週報の下書き #${id}: \`${rule}\`（${zoneLabel(zone)}、祝日も出します）ごとに、その前の 1 週間の予定・完了した ToDo・merge された PR${channels === null ? "" : `・${channels} での投稿`}から下書きを書いて、このスレッドに出します。次は ${next} です。直したいところは、下書きに返信してください。止めるときは #${id} の取り消しを頼んでください${replaced.length === 0 ? "" : `。前の設定（${replaced.map((old) => `#${old}`).join("、")}）は置き換えました`}`,
		weeklyReportDraft: (
			to: string,
			from: string,
			until: string,
			draft: string,
		) =>
			`${to} ${from}〜${until} の週報の下書きです\n\n${draft}\n\n直したいところは、このスレッドに返信してください`,
		weeklyReportNoMaterial: (to: string, from: string, until: string) =>
			`${to} ${from}〜${until} の週報の材料が見つからなかったので、下書きは作りませんでした`,
		weeklyReportFailed: (to: string, next: string | null) =>
			`${to} 週報の下書きを書けませんでした。${next === null ? "" : `次は ${next} に書きます`}`,
		weeklyReportStopped: (id: number, to: string) =>
			`${to} 週報の下書き #${id} を止めました。頼んだ人が agent を使えなくなったためです`,
		weeklyReportUnavailable:
			"いまは週報の下書きを設定できません。しばらくしてから、もう一度頼んでください",
		weeklyReportAt:
			"週報の下書きは毎週出すものなので、日時ではなく cron の規則で渡してください（省けば金曜 17:00）",
		weeklyReportOthers:
			"週報の下書きは、頼んだ人自身の 1 週間から書いて本人に出すものです。ほかの人の分は、その人から頼んでもらってください",
		weeklyReportChannel:
			"週報の下書きは頼んだスレッドに出すものなので、チャンネルには送れません",
		weeklyReportTooOften: (given: string) =>
			`${given} だと 1 週間に 2 回以上出すことになります。週報の下書きは週に 1 回までにしてください`,
		weeklyReportWithText:
			"週報の下書きには、お知らせする内容もプロンプトも渡さないでください",
		weeklyReportChannelsOff:
			"投稿を読むチャンネルを選べるのは Slack だけです。チャンネルを指定せずに頼んでください",
		tooManyChannels: (max: number) =>
			`投稿を読むチャンネルが多すぎます。${max} つまでにしてください`,
		channelInvalid: (given: string) =>
			`${given} をチャンネルとして読めません。チャンネルの ID かメンションか名前で渡してください`,
		channelsOnlyForWeeklyReport:
			"投稿を読むチャンネルは、週報の下書きにだけ指定できます",
		prepOnlyForAgenda: "準備メモは、朝の予定まとめにだけ付けられます",
	},
	en: {
		notice: (to, text) => `${to} Reminder: ${text}`,
		where: (destination) =>
			destination === "channel" ? "the channel" : "this thread",
		setOnce: (id, at, where, to) =>
			`Reminder #${id}: I'll post in ${where}${to === null ? "" : ` for ${to}`} at ${at}`,
		setRecurring: (id, rule, next, where, to, skipHolidays, zone) =>
			`Reminder #${id}: I'll post in ${where}${to === null ? "" : ` for ${to}`} on \`${rule}\` (${zoneLabel(zone)}${skipHolidays ? ", except Japanese holidays" : ""}). The next one is ${next}${skipHolidays ? ". Nothing is sent on holidays" : ""}`,
		promptSet: (id, summary, rule, next, where, to, skipHolidays, zone) =>
			`Prompt #${id} "${summary}": ${rule === null ? `at ${next}` : `on \`${rule}\` (${zoneLabel(zone)}${skipHolidays ? ", except Japanese holidays" : ""})`}, I'll run it with what its requester may read, and post in ${where}${to === null ? "" : ` mentioning ${to}`} only when there is something to tell; otherwise nothing is posted.${rule === null ? "" : ` The next run is ${next}.`}${skipHolidays ? " It does not run on holidays." : ""} To stop it, ask me to cancel #${id}`,
		promptName: (summary) => `Prompt "${summary}"`,
		promptFailed: (id, next) =>
			`Running prompt #${id} failed.${next === null ? "" : ` It runs again at ${next}`}`,
		promptStopped: (id, to) =>
			`${to} Stopped prompt #${id}: whoever set it can no longer use the agent`,
		emptyText: "There is nothing to remind of",
		textTooLong: (max) =>
			`The reminder is too long. Keep it within ${max} characters`,
		textAndPrompt:
			"Both a text to remind of and a prompt to run were given. Pass only one",
		promptTooLong: (max) =>
			`The prompt is too long. Keep it within ${max} characters`,
		tooManyPrompts: (max) =>
			`This thread already has ${max} prompts running. Cancel one of them first`,
		holidaysNeedCron:
			"Skipping holidays applies only to a reminder that recurs on a cron rule",
		whenMissing:
			"When to remind is missing. Pass either a date and time for a one-time reminder, or a cron rule for a recurring one",
		whenTwice:
			"Both a date and time and a cron rule were given. Pass only one: a date and time for a one-time reminder, or a cron rule for a recurring one",
		unreadableAt: (given) =>
			`${given} is not a date and time I can read. Pass YYYY-MM-DDTHH:MM`,
		atPassed: (at) => `${at} has already passed. Give a time in the future`,
		unreadableRule: (given) =>
			`${given} is not a cron rule I can read. Pass the five fields "minute hour day month weekday" (e.g. 0 17 * * 5 for Fridays at 17:00)`,
		tooFrequent: (given) =>
			`${given} would post more than once an hour. Keep recurring reminders at least an hour apart`,
		neverDue: (given) =>
			`${given} never comes round (e.g. February 31). Check the rule`,
		unboundChannel:
			"This thread's channel is not bound to a repo, so I can't post to the channel. Ask without a destination to be reminded in the thread",
		unknownDestination: (given) =>
			`I don't know the destination ${given}. Use thread or channel`,
		recipientInvalid: (given) => `${given} is not a user ID I can remind`,
		tooManyRecipients: (max) =>
			`Too many people to remind. Keep them within ${max}`,
		noneActive: "This thread has no active reminders",
		listed: (count) =>
			count === 1
				? "This thread has 1 active reminder"
				: `This thread has ${count} active reminders`,
		listLine: (id, text, next, rule, where, to, skipHolidays) =>
			`- #${id} ${text}: next ${next}${rule === null ? "" : ` (every \`${rule}\`${skipHolidays ? ", not on holidays" : ""})`}, ${to === null ? `in ${where}` : `for ${to} in ${where}`}`,
		unreadableId: (given) =>
			`${given} is not a reminder number. Pass an id from the list of reminder`,
		unknownOperation: (given, allowed) =>
			`Give the operation as one of ${allowed.join(", ")}: ${given}`,
		notFound: (id) => `This thread has no reminder #${id} to cancel`,
		notAllowed: (id) =>
			`Only whoever set reminder #${id} and the agent's admins can cancel it`,
		cancelled: (id, text) => `Cancelled reminder #${id} "${text}"`,
		agendaName: "Morning agenda",
		agendaHeading: (to, day) => `${to} Your agenda for ${day}`,
		agendaNone: (to) => `${to} You have no events today`,
		agendaAllDay: "All day",
		agendaUntitled: "(No title)",
		agendaEvent: (time, title, meet, overlaps) =>
			`- ${time} ${title}${meet === null ? "" : ` (Meet: ${meet})`}${overlaps ? " ⚠️ overlaps" : ""}`,
		agendaMore: "- There are more events. Check Google Calendar",
		agendaTasks: "To-dos",
		agendaTask: (title, due) => `- ${title} (due ${due})`,
		agendaNotLinked: (to) =>
			`${to} It's time for your morning agenda, but I can't read your Google Calendar. Connect Google with permission to read your calendar's events (ask me to "connect Google")`,
		agendaFailed: (to) =>
			`${to} Couldn't read the events of your Google Calendar. Please check today's events in Google Calendar`,
		agendaSet: (id, rule, where, next, replaced, zone) =>
			`Morning agenda #${id}: I'll post your day's events in ${where} on \`${rule}\` (${zoneLabel(zone)}, except Japanese holidays). The next one is ${next}${replaced.length === 0 ? "" : `. It replaces ${replaced.map((old) => `#${old}`).join(", ")}`}`,
		agendaUnavailable:
			"I can't set a morning agenda right now. Please ask again once your Google Calendar can be read",
		agendaAt:
			"A morning agenda recurs, so pass a cron rule rather than a date and time (or omit it for weekdays at 8:30)",
		agendaOthers:
			"A morning agenda posts the events of the calendar of whoever asks for it to them. For someone else's, ask them to set it",
		agendaPrepSet:
			". Meetings with a record of the last one get a [Meeting prep] button, shown only to you when you press it",
		agendaPrepPlatform:
			"The meeting prep is written from minutes, so it is only offered on Slack, where it can be shown to you alone",
		agendaPrepChannel:
			"The meeting prep buttons are posted in this thread, so an agenda with them can only be posted in this thread",
		weeklyReportName: "Weekly report draft",
		weeklyReportSet: (id, rule, next, channels, replaced, zone) =>
			`Weekly report draft #${id}: on \`${rule}\` (${zoneLabel(zone)}, holidays included) I'll draft your report from the week before — events, completed to-dos, merged pull requests${channels === null ? "" : ` and your posts in ${channels}`} — and post it in this thread. The next one is ${next}. Reply to the draft with what to change. To stop it, ask me to cancel #${id}${replaced.length === 0 ? "" : `. It replaces ${replaced.map((old) => `#${old}`).join(", ")}`}`,
		weeklyReportDraft: (to, from, until, draft) =>
			`${to} Your weekly report draft for ${from} – ${until}\n\n${draft}\n\nReply in this thread with what to change`,
		weeklyReportNoMaterial: (to, from, until) =>
			`${to} I found nothing to write your weekly report for ${from} – ${until} from, so there is no draft`,
		weeklyReportFailed: (to, next) =>
			`${to} I couldn't draft your weekly report.${next === null ? "" : ` I'll try again at ${next}`}`,
		weeklyReportStopped: (id, to) =>
			`${to} Stopped weekly report draft #${id}: whoever set it can no longer use the agent`,
		weeklyReportUnavailable:
			"I can't set a weekly report draft right now. Please ask again later",
		weeklyReportAt:
			"A weekly report draft recurs, so pass a cron rule rather than a date and time (or omit it for Fridays at 17:00)",
		weeklyReportOthers:
			"A weekly report draft is written from the week of whoever asks for it, for them. For someone else's, ask them to set it",
		weeklyReportChannel:
			"A weekly report draft is posted in the thread it was asked in, so it can't go to the channel",
		weeklyReportTooOften: (given) =>
			`${given} would post more than once a week. Keep a weekly report draft to once a week`,
		weeklyReportWithText:
			"Pass neither a text nor a prompt for a weekly report draft",
		weeklyReportChannelsOff:
			"Channels to read posts from can only be chosen on Slack. Ask without naming channels",
		tooManyChannels: (max) =>
			`Too many channels to read posts from. Keep them within ${max}`,
		channelInvalid: (given) =>
			`${given} is not a channel I can read. Pass its ID, mention or name`,
		channelsOnlyForWeeklyReport:
			"Channels to read posts from can only be given for a weekly report draft",
		prepOnlyForAgenda: "The meeting prep can only be added to a morning agenda",
	},
});
