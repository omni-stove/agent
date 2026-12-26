import { dictionary } from "../i18n/locale";

/**
 * The words of an approval's cards, its decision modal and its posts, by the approval's language. The subject, the
 * details, the terms, the materials, people's names and reasons are shown as written and are not here.
 *
 * None of them recommends a decision or judges whether to approve: the cards show the materials and what was not
 * found, and leave the decision to the approver.
 *
 * @example
 *   approvalWords(approval.locale).confirmation.send;
 */
export const approvalWords = dictionary({
	ja: {
		fields: {
			requester: "頼んだ人",
			approver: "承認者",
			subject: "件名",
			details: "内容",
			conditions: "条件",
			deadline: "期限",
			noDeadline: "指定なし",
		},
		materials: {
			heading: "判断材料",
			similarCases: "類似する過去の案件",
			policies: "関連する規程",
			differences: "今回との差分",
			none: (reason: string) => `見つからなかった（${reason}）`,
			unavailable: (reason: string) => `調べられなかった（${reason}）`,
			outcome: (outcome: string) => `（${outcome}）`,
			more: (count: number) => `ほか ${count} 件`,
			gathering: "集めている途中。",
			aspects: { amount: "金額", counterparty: "相手先", terms: "条件" },
			current: (value: string) => `今回「${value}」`,
			other: (source: string, value: string) => `${source} では「${value}」`,
		},
		confirmation: {
			title: "この内容で承認を頼む？",
			send: "送る",
			discard: "やめる",
			hint: "［送る］を押すまで、承認者には知らせない。直したいところは、このスレッドに返信して。",
			ended: {
				sent: "承認者に送った。",
				discarded: "やめた。承認者には知らせていない。",
				withdrawn: "取り下げた。",
				failed: "承認者に送れなかった。",
				revised:
					"直した内容で判断材料を集め直している。できたら新しいカードを出す。",
			},
		},
		request: {
			title: "承認の依頼",
			mention: (approver: string) => `${approver} 承認をお願いしたい`,
			approve: "承認",
			reject: "差し戻し",
			hint: "［承認］か［差し戻し］から決めて。差し戻しには理由が要る。決められるのは承認者だけ。",
			ended: {
				approved: (time: string) => `✅ 承認された（${time}）`,
				rejected: (time: string) => `↩️ 差し戻された（${time}）`,
				withdrawn: "取り下げられた。もう決められない。",
			},
			reason: (reason: string) => `理由: ${reason}`,
		},
		reminder: (approver: string, subject: string, count: number, max: number) =>
			`${approver} 承認の依頼「${subject}」がまだ決まっていない（催促 ${count}/${max} 回目）。上のカードの［承認］か［差し戻し］から決めて。`,
		escalation: (
			requester: string,
			approver: string,
			subject: string,
			max: number,
		) =>
			`${requester} 「${subject}」は ${approver} に ${max} 回催促したが、まだ決まっていない。これ以上は催促しない。直接声をかけるか、取り下げるかを決めて。`,
		result: {
			approved: (requester: string, approver: string, subject: string) =>
				`${requester} 「${subject}」は ${approver} が承認した。`,
			rejected: (requester: string, approver: string, subject: string) =>
				`${requester} 「${subject}」は ${approver} が差し戻した。`,
			reason: (reason: string) => `理由: ${reason}`,
		},
		notice: (requester: string, text: string) => `${requester} ${text}`,
		modal: {
			approveTitle: "承認する",
			rejectTitle: "差し戻す",
			reason: "理由",
			approveReasonHint: "任意。残しておきたいことがあれば書いて",
			rejectReasonHint: "差し戻す理由を書いて（必須）",
			submit: "決める",
			close: "閉じる",
		},
		outcomes: {
			notFound: "その承認の依頼は見つからない。",
			notRequester: "頼んだ人だけが送ったり取り下げたりできる。",
			notApprover: "決められるのは承認者だけ。",
			alreadySent: "もう承認者に送ってある。",
			alreadyEnded: "この依頼はもう決まっているか、取り下げられている。",
			reasonRequired: "差し戻しには理由を書いて。",
			reasonTooLong: (max: number) => `理由は ${max} 文字までにして。`,
			selfApproval: "頼んだ人を承認者にはできない。",
			failed: (reason: string) => `Slack に投稿できなかった: ${reason}`,
			unposted:
				"承認者へのカードを送っている途中で止まり、送れたか分からない。届いていなければ、もう一度頼んで。",
			noModal: "ここからは決める画面を開けない。",
			modalFailed: (code: string) => `決める画面を開けなかった（${code}）。`,
			turnedOff:
				"このチャンネルでは社内承認が止められているので、送らなかった。管理者に使えるようにしてもらって。",
		},
	},
	en: {
		fields: {
			requester: "Requested by",
			approver: "Approver",
			subject: "Subject",
			details: "Details",
			conditions: "Terms",
			deadline: "Due",
			noDeadline: "None",
		},
		materials: {
			heading: "Materials",
			similarCases: "Similar past cases",
			policies: "Applicable rules",
			differences: "How this one differs",
			none: (reason: string) => `None found (${reason})`,
			unavailable: (reason: string) => `Could not be looked up (${reason})`,
			outcome: (outcome: string) => ` (${outcome})`,
			more: (count: number) => `and ${count} more`,
			gathering: "Still being gathered.",
			aspects: {
				amount: "Amount",
				counterparty: "Counterparty",
				terms: "Terms",
			},
			current: (value: string) => `this time "${value}"`,
			other: (source: string, value: string) => `${source}: "${value}"`,
		},
		confirmation: {
			title: "Ask for approval with this?",
			send: "Send",
			discard: "Cancel",
			hint: "The approver is not told until you press Send. Reply in this thread to change anything.",
			ended: {
				sent: "Sent to the approver.",
				discarded: "Cancelled. The approver was not told.",
				withdrawn: "Withdrawn.",
				failed: "Could not send it to the approver.",
				revised:
					"Gathering the materials again for the changes. A new card follows when done.",
			},
		},
		request: {
			title: "Approval request",
			mention: (approver: string) => `${approver} your approval is requested`,
			approve: "Approve",
			reject: "Send back",
			hint: "Decide with Approve or Send back. Sending back needs a reason. Only the approver can decide.",
			ended: {
				approved: (time: string) => `✅ Approved (${time})`,
				rejected: (time: string) => `↩️ Sent back (${time})`,
				withdrawn: "Withdrawn. It can no longer be decided.",
			},
			reason: (reason: string) => `Reason: ${reason}`,
		},
		reminder: (approver: string, subject: string, count: number, max: number) =>
			`${approver} The approval request "${subject}" is still undecided (reminder ${count}/${max}). Decide with Approve or Send back on the card above.`,
		escalation: (
			requester: string,
			approver: string,
			subject: string,
			max: number,
		) =>
			`${requester} "${subject}" is still undecided after ${max} reminders to ${approver}. No more reminders will be sent. Talk to them directly, or withdraw it.`,
		result: {
			approved: (requester: string, approver: string, subject: string) =>
				`${requester} ${approver} approved "${subject}".`,
			rejected: (requester: string, approver: string, subject: string) =>
				`${requester} ${approver} sent back "${subject}".`,
			reason: (reason: string) => `Reason: ${reason}`,
		},
		notice: (requester: string, text: string) => `${requester} ${text}`,
		modal: {
			approveTitle: "Approve",
			rejectTitle: "Send back",
			reason: "Reason",
			approveReasonHint: "Optional. Anything worth keeping on record",
			rejectReasonHint: "Why it is sent back (required)",
			submit: "Decide",
			close: "Close",
		},
		outcomes: {
			notFound: "That approval request was not found.",
			notRequester: "Only the requester can send or withdraw it.",
			notApprover: "Only the approver can decide.",
			alreadySent: "It was already sent to the approver.",
			alreadyEnded: "It was already decided or withdrawn.",
			reasonRequired: "Write a reason to send it back.",
			reasonTooLong: (max: number) =>
				`Keep the reason within ${max} characters.`,
			selfApproval: "The requester cannot be the approver.",
			failed: (reason: string) => `Could not post to Slack: ${reason}`,
			unposted:
				"Sending the card to the approver stopped midway, and whether it went out is unknown. If it did not arrive, ask again.",
			noModal: "The decision form cannot be opened from here.",
			modalFailed: (code: string) =>
				`Could not open the decision form (${code}).`,
			turnedOff:
				"Approvals are turned off in this channel, so it was not sent. Ask an admin to turn them on.",
		},
	},
});
