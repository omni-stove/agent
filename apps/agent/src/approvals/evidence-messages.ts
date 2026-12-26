import { dictionary } from "../i18n/locale";

/**
 * The reasons an approval's materials give for what was not found or could not be looked into, and the words a past
 * approval is shown to the model with, by the approval's language. None of them judges the request.
 *
 * @example
 *   evidenceWords(approval.locale).noFolders;
 */
export const evidenceWords = dictionary({
	ja: {
		noFolders:
			"共有フォルダが登録されていない。管理者が document_folder で登録すると調べられる",
		notLinked: "頼んだ人が Google と連携していない",
		noAccess: "頼んだ人には、登録済みの共有フォルダが見えない",
		searchFailed: (reason: string) =>
			`共有フォルダを検索できなかった: ${reason}`,
		pastFailed: "agent に残っている過去の承認を検索できなかった",
		readFailed: "見つかった文書を読み比べられなかった",
		failed: "集める途中で失敗した",
		gaveUp: "集める途中で何度も止まったので、集めずに出している",
		similarNone:
			"登録済みの共有フォルダの文書にも、agent に残っている過去の承認にも、似た案件は無かった",
		similarNonePastOnly: (reason: string) =>
			`agent に残っている過去の承認に、似た案件は無かった。共有フォルダの文書は調べられなかった: ${reason}`,
		similarNoneDocumentsOnly: (reason: string) =>
			`登録済みの共有フォルダの文書に、似た案件は無かった。${reason}`,
		policiesNone: "登録済みの共有フォルダの文書に、関連する規程は無かった",
		differencesNone: "見つかった案件や規程に、今回と比べられる値は無かった",
		nothingToCompare: "比べる案件や規程が見つからなかった",
		past: {
			title: (subject: string) => `過去の承認「${subject}」`,
			subject: "件名",
			details: "内容",
			conditions: "条件",
			result: "結果",
			reason: "理由",
			approved: "承認",
			rejected: "差し戻し",
		},
	},
	en: {
		noFolders:
			"No shared folder is registered. An admin can register one with document_folder",
		notLinked: "The requester has not linked Google",
		noAccess: "The requester cannot see any of the registered shared folders",
		searchFailed: (reason: string) =>
			`The shared folders could not be searched: ${reason}`,
		pastFailed: "The past approvals kept by the agent could not be searched",
		readFailed: "The documents found could not be read and compared",
		failed: "Gathering failed midway",
		gaveUp:
			"Gathering stopped midway too many times, so this is shown without it",
		similarNone:
			"No similar case in the registered shared folders or the past approvals kept by the agent",
		similarNonePastOnly: (reason: string) =>
			`No similar case in the past approvals kept by the agent. The shared folders could not be searched: ${reason}`,
		similarNoneDocumentsOnly: (reason: string) =>
			`No similar case in the registered shared folders. ${reason}`,
		policiesNone: "No applicable rule in the registered shared folders",
		differencesNone:
			"The cases and rules found have no value to compare with this one",
		nothingToCompare: "No case or rule was found to compare with",
		past: {
			title: (subject: string) => `Past approval "${subject}"`,
			subject: "Subject",
			details: "Details",
			conditions: "Terms",
			result: "Result",
			reason: "Reason",
			approved: "Approved",
			rejected: "Sent back",
		},
	},
});
