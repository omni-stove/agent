import { dictionary } from "../i18n/locale";
import type { RepoName } from "../types";
import type { ProposalStatus } from "./store";

/**
 * The words of the proposal cards and of what their buttons tell, by the channel's language. What is written to
 * GitHub (the issue's body and the expiry comment) is not here: the proposer reads it, in Japanese.
 *
 * @example
 *   proposalWords(locale).adoptButton;
 */
export const proposalWords = dictionary({
	ja: {
		issueLink: (repo: RepoName, issueNumber: number) =>
			`${repo}#${issueNumber}`,
		files: (files: readonly string[]) => `触るところ: ${files.join("、")}`,
		adoptButton: "採用",
		rejectButton: "不採用",
		pending: (days: number) =>
			`採用すると計画に回します。${days} 日返事がなければ未判断として閉じます`,
		statuses: {
			adopted: (by: string) => `${by} が採用しました。計画を始めます`,
			rejecting: (by: string) =>
				`${by} が不採用にしました。理由をこのカードのスレッドに返信してください`,
			rejected: (by: string) =>
				`${by} が不採用にしました。理由は設計で採らなかった案に残します`,
			expired: (_by: string) => "返事がなかったので、未判断として閉じました",
		} satisfies Record<
			Exclude<ProposalStatus, "proposed">,
			(by: string) => string
		>,
		askReason: (who: string) =>
			`${who} 不採用の理由をこのスレッドに返信してください。設計で採らなかった案として repo に 1 行残します（公開の repo に載るので、お客さんの名前は役割に置き換えます）`,
		notFound: "この提案は見つかりませんでした",
		closed: {
			adopted: "この提案はすでに採用されています",
			rejecting: "この提案はすでに不採用にされ、理由を待っています",
			rejected: "この提案はすでに不採用になっています",
			expired: "この提案は返事がなかったので閉じられています",
		} satisfies Record<Exclude<ProposalStatus, "proposed">, string>,
		adoptFailed: (reason: string) =>
			`採用できませんでした（${reason}）。もう一度押してください`,
	},
	en: {
		issueLink: (repo, issueNumber) => `${repo}#${issueNumber}`,
		files: (files) => `Touches: ${files.join(", ")}`,
		adoptButton: "Adopt",
		rejectButton: "Reject",
		pending: (days) =>
			`Adopting it hands it to the planner. Left unanswered for ${days} days, it is closed as undecided.`,
		statuses: {
			adopted: (by) => `${by} adopted it. Planning starts.`,
			rejecting: (by) =>
				`${by} rejected it. Reply with the reason in this card's thread.`,
			rejected: (by) =>
				`${by} rejected it. The reason goes into the design decisions not taken.`,
			expired: () => "Nobody answered, so it was closed as undecided.",
		},
		askReason: (who) =>
			`${who} Reply with why it is rejected in this thread. One line of it goes into the repo as a design decision not taken (the repo is public, so customers' names are replaced with their roles).`,
		notFound: "This proposal could not be found.",
		closed: {
			adopted: "This proposal has already been adopted.",
			rejecting:
				"This proposal has already been rejected and is waiting for the reason.",
			rejected: "This proposal has already been rejected.",
			expired: "This proposal was closed as nobody answered it.",
		},
		adoptFailed: (reason) =>
			`Could not adopt it (${reason}). Press it again.`,
	},
});
