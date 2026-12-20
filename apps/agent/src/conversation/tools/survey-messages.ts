import { dictionary } from "../../i18n/locale";
import type { RelayRefusal } from "../../relays/channels";
import { surveyDeskWords } from "../../surveys/desk-messages";
import type { SurveyRefusal, SurveyStatus } from "../../surveys/types";

/** The fields of `survey`'s input whose text is checked. */
export type SurveyField = "question" | "option" | "name";

const JA_FIELDS: Record<SurveyField, string> = {
	question: "質問",
	option: "選択肢",
	name: "宛先の名前",
};

const EN_FIELDS: Record<SurveyField, string> = {
	question: "the question",
	option: "an option",
	name: "a recipient's name",
};

const JA_REFUSALS: Record<RelayRefusal, string> = {
	private: "非公開チャンネル",
	direct: "DM",
	outside: "社外と共有しているチャンネル",
	archived: "アーカイブ済みのチャンネル",
	unknown: "公開チャンネルかどうか確かめられないチャンネル",
};

const EN_REFUSALS: Record<RelayRefusal, string> = {
	private: "a private channel",
	direct: "a DM",
	outside: "a channel shared with another organization",
	archived: "an archived channel",
	unknown: "a channel that could not be checked to be public",
};

const JA_STATUSES: Record<SurveyStatus, string> = {
	pending: "確認待ち",
	superseded: "差し替え済み",
	discarded: "やめた",
	sending: "送っている途中",
	open: "受付中",
	closing: "締めている途中",
	closed: "締め切り済み",
	cancelled: "取り消し",
	failed: "送信の失敗",
};

const EN_STATUSES: Record<SurveyStatus, string> = {
	pending: "awaiting confirmation",
	superseded: "replaced",
	discarded: "discarded",
	sending: "being sent",
	open: "taking answers",
	closing: "being closed",
	closed: "closed",
	cancelled: "withdrawn",
	failed: "failed to send",
};

/**
 * What `survey` tells the thread (`reply`) and the reasons it refuses a call (`ToolError`), in the thread's language.
 * None of them mentions anyone.
 *
 * @example
 *   surveyWords(locale).deadlinePast;
 */
export const surveyWords = dictionary({
	ja: {
		operationInvalid: (operations: readonly string[], value: string) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${value}`,
		slackOnly: "質問を送って回答を集めるのは、Slack でだけできます",
		required: (field: SurveyField) => `${JA_FIELDS[field]}を指定してください`,
		tooLong: (field: SurveyField, max: number) =>
			`${JA_FIELDS[field]}は ${max} 文字以内にしてください`,
		answerTypeInvalid: (value: string) =>
			`answer_type は single・multiple・free_text のどれかで指定してください: ${value}`,
		visibilityInvalid: (value: string) =>
			`visibility は named・aggregate のどちらかで指定してください: ${value}`,
		optionsCount: (min: number, max: number) =>
			`選択肢は ${min}〜${max} 個にしてください`,
		optionsDuplicate: (option: string) =>
			`選択肢「${option}」が重なっています。重ならないようにしてください`,
		optionsForFreeText: "自由記述の質問には選択肢を付けられません",
		deadlineInvalid: (value: string) =>
			`締め切りは YYYY-MM-DD か YYYY-MM-DDTHH:MM で指定してください: ${value}`,
		deadlinePast:
			"締め切りが過ぎた日時になっています。これから先の日時にしてください",
		deadlineTooFar: (days: number) =>
			`締め切りは今から ${days} 日以内にしてください`,
		namesInvalid:
			"宛先と外す人は、name（と必要なら aliases・kind）を持つ項目の並びで指定してください",
		tooManyNames: (max: number) => `宛先と外す人は ${max} 件以内にしてください`,
		channelInvalid: (value: string) =>
			`投稿先のチャンネルを読み取れません: ${value}`,
		channelRefused: (reason: RelayRefusal) =>
			`投稿先が${JA_REFUSALS[reason]}のため、質問を出せません。公開チャンネルを指定してください`,
		channelOfThreadUnknown:
			"このスレッドのチャンネルが分からないため、投稿先のチャンネルを指定してください",
		groupScopeMissing:
			"Slack のユーザーグループを読む権限がないため、グループを宛先にできません。agent の管理者に、Slack アプリへ usergroups:read のスコープを足してもらうよう頼んでください",
		scopeMissing: (scope: string) =>
			`Slack を読む権限（${scope}）がないため、宛先を照合できません。agent の管理者に、Slack アプリへこのスコープを足してもらうよう頼んでください`,
		slackRateLimited:
			"Slack への問い合わせが重なって止められました。しばらくおいてからやり直してください",
		slackNotConfigured: "Slack の設定が済んでいないため、宛先を照合できません",
		slackFailed:
			"Slack から宛先を読めませんでした。しばらくおいてからやり直してください",
		noOneLeft: "外す人を除くと、質問する相手が残りません",
		incomplete:
			"宛先のメンバーを Slack から全部は読めなかったため、送ると漏れる人が出ます。人を 1 人ずつ指定してください",
		surveyIdInvalid: (value: string) =>
			`survey_id は、このスレッドの質問の番号で指定してください: ${value}`,
		noSurvey: "このスレッドから頼んだ質問はありません",
		noActiveSurvey: "このスレッドには、確認待ちか受付中の質問がありません",
		forbidden:
			"この質問を変えられるのは、頼んだ人（送った後は agent の管理者も）だけです",
		notFound: "この質問は見つかりませんでした",
		conflict: (status: SurveyStatus) =>
			`この質問は今「${JA_STATUSES[status]}」のため、その操作はできません`,
		failed: (reason: string) => `Slack に出せませんでした（${reason}）`,
		refused: (reason: SurveyRefusal) => surveyDeskWords("ja").refusal(reason),
		notChangeableAfterSent: (fields: readonly string[]) =>
			`送った後の質問では ${fields.join("・")} を変えられません。取り消して作り直してください`,
		nothingToRevise: "変えるところを指定してください",
		drafted:
			"確認カードを出しました。内容を確かめて［送る］を押してください。直したいところは、このスレッドに返信してください",
		redrafted:
			"確認カードを差し替えました。内容を確かめて［送る］を押してください",
		revised: "質問を直しました",
		closed: "質問を締め切りました。集計はこのスレッドに出します",
		discarded: "確認待ちの質問をやめました。誰にも送っていません",
		cancelled: "質問を取り消しました。集計は出しません",
		countsInResults:
			"回答の件数と選択肢ごとの件数は、このスレッドに投稿した集計にあります。集計のみの質問のため、回答は集計を投稿した後に消しており、ここでは数え直せません",
		status: (status: SurveyStatus) => JA_STATUSES[status],
	},
	en: {
		operationInvalid: (operations: readonly string[], value: string) =>
			`Give operation as one of ${operations.join(", ")}: ${value}`,
		slackOnly:
			"Asking people a question and collecting answers works only on Slack.",
		required: (field: SurveyField) => `Give ${EN_FIELDS[field]}.`,
		tooLong: (field: SurveyField, max: number) =>
			`Keep ${EN_FIELDS[field]} within ${max} characters.`,
		answerTypeInvalid: (value: string) =>
			`Give answer_type as single, multiple or free_text: ${value}`,
		visibilityInvalid: (value: string) =>
			`Give visibility as named or aggregate: ${value}`,
		optionsCount: (min: number, max: number) =>
			`Give between ${min} and ${max} options.`,
		optionsDuplicate: (option: string) =>
			`The option "${option}" is given twice. Make the options differ.`,
		optionsForFreeText: "A free-text question takes no options.",
		deadlineInvalid: (value: string) =>
			`Give the deadline as YYYY-MM-DD or YYYY-MM-DDTHH:MM: ${value}`,
		deadlinePast: "The deadline has already passed. Give a time from now on.",
		deadlineTooFar: (days: number) =>
			`Set the deadline within ${days} days from now.`,
		namesInvalid:
			"Give the recipients and the people to leave out as a list of items with name (and aliases or kind if needed).",
		tooManyNames: (max: number) =>
			`Give at most ${max} recipients and people to leave out.`,
		channelInvalid: (value: string) =>
			`The channel to post in cannot be read: ${value}`,
		channelRefused: (reason: RelayRefusal) =>
			`The question cannot be posted in ${EN_REFUSALS[reason]}. Give a public channel.`,
		channelOfThreadUnknown:
			"This thread's channel is unknown. Give the channel to post in.",
		groupScopeMissing:
			"The agent may not read Slack user groups, so a group cannot be asked. Ask the agent's admin to add the usergroups:read scope to the Slack app.",
		scopeMissing: (scope: string) =>
			`The agent may not read Slack (${scope}), so the recipients cannot be looked up. Ask the agent's admin to add this scope to the Slack app.`,
		slackRateLimited:
			"Slack limited the rate of lookups. Try again in a while.",
		slackNotConfigured:
			"Slack is not set up, so the recipients cannot be looked up.",
		slackFailed:
			"The recipients could not be read from Slack. Try again in a while.",
		noOneLeft:
			"No one is left to ask once the people to leave out are taken off.",
		incomplete:
			"Not every member of a recipient could be read from Slack, so some would be missed. Name the people one by one.",
		surveyIdInvalid: (value: string) =>
			`Give survey_id as the number of a question of this thread: ${value}`,
		noSurvey: "No question was asked for from this thread.",
		noActiveSurvey:
			"This thread has no question awaiting confirmation or taking answers.",
		forbidden:
			"Only whoever asked for this question (and, once it is sent, the agent's admins) may change it.",
		notFound: "This question was not found.",
		conflict: (status: SurveyStatus) =>
			`This question is now ${EN_STATUSES[status]}, so that cannot be done.`,
		failed: (reason: string) => `It could not be posted to Slack (${reason}).`,
		refused: (reason: SurveyRefusal) => surveyDeskWords("en").refusal(reason),
		notChangeableAfterSent: (fields: readonly string[]) =>
			`${fields.join(", ")} cannot be changed once the question is sent. Withdraw it and make it again.`,
		nothingToRevise: "Give what to change.",
		drafted:
			"I posted the confirmation card. Check it and press Send. To change anything, reply in this thread.",
		redrafted: "I replaced the confirmation card. Check it and press Send.",
		revised: "I changed the question.",
		closed: "I closed the question. The results will be posted in this thread.",
		discarded:
			"I discarded the question awaiting confirmation. No one was sent it.",
		cancelled: "I withdrew the question. No results will be posted.",
		countsInResults:
			"How many answered and how many chose each option are in the results posted in this thread. As the question shows only counts, its answers were deleted once the results were posted and cannot be counted here.",
		status: (status: SurveyStatus) => EN_STATUSES[status],
	},
});
