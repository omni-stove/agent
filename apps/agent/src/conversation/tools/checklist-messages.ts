import { dictionary } from "../../i18n/locale";

/**
 * What `checklist` tells: the reasons it refuses a call, relayed to the thread or fixed by the model, and the lines it
 * replies with.
 *
 * @example
 *   checklistToolWords(locale).notAdmin;
 */
export const checklistToolWords = dictionary({
	ja: {
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		slackOnly: "チェックリストは Slack だけで使えます",
		notAdmin:
			"チェックリストの登録・変更・削除ができるのは agent の管理者だけです",
		required: (field: string) => `${field} を指定してください`,
		tooLong: (field: string, max: number) =>
			`${field} は ${max} 文字以内にしてください`,
		invalidTemplate: (reason: string) =>
			`この内容では登録できません: ${reason}`,
		nameTaken: (name: string) =>
			`「${name}」という名前のチェックリストがもうあります`,
		templateNotFound: (given: string, names: readonly string[]) =>
			names.length === 0
				? `チェックリストが見つかりません: ${given}（登録されたものはありません）`
				: `チェックリストが見つかりません: ${given}（登録されているもの: ${names.join("、")}）`,
		nothingToRevise: "変えるところを指定してください",
		triggerInvalid:
			"trigger は team_join・member_joined_channel・schedule のどれかで指定してください",
		stepsCount: (max: number) => `steps は 1〜${max} 個で指定してください`,
		stepInvalid: (step: number) =>
			`${step} 番目の項目の書き方が違います。text と assignee を指定してください`,
		dueInvalid: (step: number, max: number) =>
			`${step} 番目の項目の期限は 0〜${max} の営業日数で指定してください`,
		conditionInvalid: (step: number) =>
			`${step} 番目の項目の condition は github・google・channel のどれかで指定してください`,
		channelOfThreadUnknown:
			"このスレッドのチャンネルが分かりません。channel を指定してください",
		channelNotPublic: "投稿先は公開チャンネルにしてください",
		cancelForbidden: "チェックリストを取り消せるのは agent の管理者だけです",
		slackUnreadable: (reason: string) =>
			`Slack から人やチャンネルを読めませんでした（${reason}）`,
		postFailed:
			"確認カードを出せませんでした。少し待ってからもう一度頼んでください",
		drafted:
			"確認カードを出しました。管理者がカードのボタンを押すまで有効になりません",
		deleted: (name: string) =>
			`「${name}」を削除しました。もう始まっているものは最後まで続きます`,
		noTemplates: "登録されたチェックリストはありません",
		runIdRequired:
			"run_id を指定してください。status で進行中のものの一覧を見られます",
		runNotFound: (id: number) => `チェックリストの実行 ${id} は見つかりません`,
		stepRequired: "step を 1 からの番号で指定してください",
		stepNotFound: (step: number) => `${step} 番目の項目はありません`,
		reassigned: (text: string, name: string) =>
			`「${text}」の担当を ${name} さんに変えました`,
		reassignForbidden:
			"担当を変えられるのは、その項目の担当の人と管理者だけです",
		alreadyDone: "この項目はもう完了しています",
		notActive: "このチェックリストはもう終わっているか、取り消されています",
		cancelled: (name: string) => `「${name}」を取り消しました`,
		noActiveRuns: "進行中のチェックリストはありません",
		statuses: {
			active: "進行中",
			completed: "完了",
			cancelled: "取り消し",
		},
		subject: "参加した本人",
	},
	en: {
		unknownOperation: (given: string, operations: readonly string[]) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		slackOnly: "Checklists work on Slack only",
		notAdmin:
			"Only admins of the agent can register, change or delete a checklist",
		required: (field: string) => `Give ${field}`,
		tooLong: (field: string, max: number) =>
			`Keep ${field} within ${max} characters`,
		invalidTemplate: (reason: string) =>
			`The checklist cannot be registered like this: ${reason}`,
		nameTaken: (name: string) => `A checklist named "${name}" exists already`,
		templateNotFound: (given: string, names: readonly string[]) =>
			names.length === 0
				? `No checklist was found: ${given} (none is registered)`
				: `No checklist was found: ${given} (registered: ${names.join(", ")})`,
		nothingToRevise: "Give what to change",
		triggerInvalid:
			"Give trigger as one of team_join, member_joined_channel and schedule",
		stepsCount: (max: number) => `Give 1 to ${max} steps`,
		stepInvalid: (step: number) =>
			`Step ${step} is not written right: give its text and assignee`,
		dueInvalid: (step: number, max: number) =>
			`Give the due day of step ${step} as 0 to ${max} business days`,
		conditionInvalid: (step: number) =>
			`Give the condition of step ${step} as one of github, google and channel`,
		channelOfThreadUnknown:
			"The channel of this thread is not known; give channel",
		channelNotPublic: "Post it in a public channel",
		cancelForbidden: "Only admins of the agent can call off a checklist",
		slackUnreadable: (reason: string) =>
			`People and channels could not be read from Slack (${reason})`,
		postFailed:
			"The confirmation card could not be posted. Please ask again in a moment",
		drafted:
			"A confirmation card was posted. Nothing takes effect until an admin presses its button",
		deleted: (name: string) =>
			`Deleted "${name}". Those already started go on to their end`,
		noTemplates: "No checklist is registered",
		runIdRequired: "Give run_id; status lists the checklists in progress",
		runNotFound: (id: number) => `The checklist run ${id} was not found`,
		stepRequired: "Give step as a number from 1",
		stepNotFound: (step: number) => `There is no step ${step}`,
		reassigned: (text: string, name: string) =>
			`"${text}" is now assigned to ${name}`,
		reassignForbidden: "Only the step's assignee and admins can reassign it",
		alreadyDone: "This step is done already",
		notActive: "This checklist is over or was called off",
		cancelled: (name: string) => `Called off "${name}"`,
		noActiveRuns: "No checklist is in progress",
		statuses: {
			active: "in progress",
			completed: "completed",
			cancelled: "called off",
		},
		subject: "the person who joined",
	},
});
