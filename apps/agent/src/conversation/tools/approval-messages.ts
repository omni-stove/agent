import type { ApprovalRefusal, ApprovalStatus } from "../../approvals/types";
import { dictionary } from "../../i18n/locale";

/** A field of `approval`'s input, named in what the model is told to fix. */
export type ApprovalField =
	| "subject"
	| "details"
	| "label"
	| "value"
	| "approver";

/**
 * The words of the conversation tool `approval`, by the thread's language: the replies to post, and what the model is
 * told when the input has to be fixed or the request cannot be made. None of them judges a request.
 *
 * @example
 *   approvalToolWords(context.locale).created;
 */
export const approvalToolWords = dictionary({
	ja: {
		operationInvalid: (allowed: readonly string[], given: string) =>
			`operation は ${allowed.join("・")} のどれか。受け取ったのは ${given}。承認と差し戻しは承認者がカードのボタンでするので、このツールではできない。`,
		slackOnly: "社内承認は Slack の公開チャンネルでだけ頼める。",
		channelOfThreadUnknown: "このスレッドのチャンネルが分からない。",
		channelRefused:
			"社内承認は公開チャンネルでだけ頼める。判断材料や結果がチャンネルの全員に見えるため、非公開チャンネルや DM では作らない。",
		sensitive:
			"人事・給与など公開できない内容の承認は作らない。依頼の内容も判断材料も、このチャンネルの全員に見える形で出るため。担当の部署に直接頼んで。",
		required: (field: ApprovalField) => `${fieldName(field)} を渡して。`,
		tooLong: (field: ApprovalField, max: number) =>
			`${fieldName(field)} は ${max} 文字までにして。`,
		conditionsInvalid: (max: number) =>
			`conditions は label と value の組の配列で、${max} 件まで。同じ label は 1 度だけ。`,
		deadlineInvalid: (given: string) =>
			`deadline は YYYY-MM-DD か YYYY-MM-DDTHH:MM、期限を外すなら none。受け取ったのは ${given}。`,
		deadlinePast: "期限がもう過ぎている。",
		deadlineTooFar: (days: number) => `期限は ${days} 日以内にして。`,
		approverInvalid: "approver は name を持つオブジェクトにして。",
		selfApproval: "頼んだ人を承認者にはできない。ほかの人を承認者にして。",
		nothingToRevise: "直すところを 1 つ以上渡して。",
		approvalIdInvalid: (given: string) =>
			`approval_id ${given} はこのスレッドの承認の依頼ではない。`,
		noApproval: "このスレッドには承認の依頼が無い。",
		noActiveApproval: "このスレッドには、いま進んでいる承認の依頼が無い。",
		slackFailed:
			"Slack の利用者の一覧を読めなかった。少し待ってからもう一度試して。",
		slackRateLimited:
			"Slack の利用者の一覧を読む回数の上限に当たった。少し待ってから試して。",
		slackNotConfigured:
			"Slack のトークンが設定されていないので、承認者を探せない。",
		scopeMissing: (scope: string) =>
			`承認者を探すには Slack アプリに ${scope} の権限が要る。管理者に追加を頼んで。`,
		notFound: "その承認の依頼は見つからない。",
		forbidden: "頼んだ人だけが、直したり取り下げたりできる。",
		conflict: (status: string) =>
			`この依頼はいま「${status}」なので、それはできない。`,
		failed: (reason: string) => `Slack に投稿できなかった: ${reason}`,
		refused: (reason: ApprovalRefusal): string =>
			reason === "self_approval"
				? "頼んだ人を承認者にはできない。"
				: "差し戻しには理由が要る。",
		created:
			"判断材料（類似する過去の案件・関連する規程・今回との差分）を集めている。できたら、このスレッドに確認カードを出す。［送る］を押すまで承認者には知らせない。",
		regathering:
			"直した内容で判断材料を集め直している。できたら、このスレッドに新しい確認カードを出す。",
		revised: "確認カードを直した。［送る］を押すまで承認者には知らせない。",
		withdrawn: "取り下げた。",
		status: (status: ApprovalStatus) => STATUS_JA[status],
	},
	en: {
		operationInvalid: (allowed: readonly string[], given: string) =>
			`operation is one of ${allowed.join(", ")}; got ${given}. Approving and sending back are done by the approver with the card's buttons, not with this tool.`,
		slackOnly: "Approvals can be asked for only in public Slack channels.",
		channelOfThreadUnknown: "The channel of this thread is not known.",
		channelRefused:
			"Approvals can be asked for only in public channels: the materials and the result are shown to everyone in the channel, so none is made in a private channel or a DM.",
		sensitive:
			"No approval is made for what cannot be made public, such as HR or pay: the request and its materials are shown to everyone in this channel. Ask the team in charge directly.",
		required: (field: ApprovalField) => `Give ${fieldNameEn(field)}.`,
		tooLong: (field: ApprovalField, max: number) =>
			`Keep ${fieldNameEn(field)} within ${max} characters.`,
		conditionsInvalid: (max: number) =>
			`conditions is a list of up to ${max} label and value pairs, each label once.`,
		deadlineInvalid: (given: string) =>
			`deadline is YYYY-MM-DD or YYYY-MM-DDTHH:MM, or none to take it off; got ${given}.`,
		deadlinePast: "The deadline has passed.",
		deadlineTooFar: (days: number) => `Keep the deadline within ${days} days.`,
		approverInvalid: "approver is an object with name.",
		selfApproval:
			"The requester cannot be the approver. Name someone else as the approver.",
		nothingToRevise: "Give at least one thing to change.",
		approvalIdInvalid: (given: string) =>
			`approval_id ${given} is not an approval request of this thread.`,
		noApproval: "This thread has no approval request.",
		noActiveApproval: "This thread has no approval request in progress.",
		slackFailed:
			"Slack's list of users could not be read. Try again in a moment.",
		slackRateLimited:
			"Slack's rate limit was hit while reading its users. Try again in a moment.",
		slackNotConfigured:
			"The Slack token is not set, so the approver cannot be looked up.",
		scopeMissing: (scope: string) =>
			`Looking up the approver needs the ${scope} scope on the Slack app. Ask an admin to add it.`,
		notFound: "That approval request was not found.",
		forbidden: "Only the requester can change or withdraw it.",
		conflict: (status: string) =>
			`It is now "${status}", so that cannot be done.`,
		failed: (reason: string) => `Could not post to Slack: ${reason}`,
		refused: (reason: ApprovalRefusal) =>
			reason === "self_approval"
				? "The requester cannot be the approver."
				: "Sending back needs a reason.",
		created:
			"Gathering the materials (similar past cases, applicable rules, how this one differs). A confirmation card follows in this thread when done; the approver is not told until you press Send.",
		regathering:
			"Gathering the materials again for the changes. A new confirmation card follows in this thread when done.",
		revised:
			"The confirmation card was updated. The approver is not told until you press Send.",
		withdrawn: "Withdrawn.",
		status: (status: ApprovalStatus) => STATUS_EN[status],
	},
});

const STATUS_JA: Record<ApprovalStatus, string> = {
	gathering: "判断材料を集めている",
	pending: "頼んだ人の確認待ち（承認者には未送信）",
	requested: "承認者の判断待ち",
	approved: "承認",
	rejected: "差し戻し",
	withdrawn: "取り下げ",
	failed: "承認者に送れなかった",
};

const STATUS_EN: Record<ApprovalStatus, string> = {
	gathering: "gathering materials",
	pending: "awaiting the requester's confirmation (not sent)",
	requested: "awaiting the approver's decision",
	approved: "approved",
	rejected: "sent back",
	withdrawn: "withdrawn",
	failed: "could not be sent to the approver",
};

function fieldName(field: ApprovalField): string {
	switch (field) {
		case "subject":
			return "subject（件名）";
		case "details":
			return "details（内容）";
		case "label":
			return "conditions の label";
		case "value":
			return "conditions の value";
		case "approver":
			return "approver（承認者）";
	}
}

function fieldNameEn(field: ApprovalField): string {
	switch (field) {
		case "label":
			return "each condition's label";
		case "value":
			return "each condition's value";
		default:
			return field;
	}
}
