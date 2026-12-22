import { dictionary } from "../../i18n/locale";

/**
 * The note handed to the planner when `request`'s `change` plans a request again without an instruction. Read by
 * the planner rather than by people in the thread, so it stays in Japanese in every thread, as the rest of the
 * re-plan comment does (`replanComment`).
 */
export const REPLAN_WITHOUT_INSTRUCTION =
	"指示はありません。同じ依頼のまま、もう一度計画してください。";

/**
 * The words `request`'s `change` writes for the thread that the request actions it hands over to do not already
 * have: refusals of a target it cannot route, in each language.
 *
 * @example
 *   changeRequestWords(locale).unknownTarget("#abc");
 */
export const changeRequestWords = dictionary({
	ja: {
		unknownTarget: (target: string) =>
			`${target} が Issue か PR のどれを指すのか分かりませんでした。#12・owner/name#12・GitHub の URL のどれかで指定してください`,
		unknownTargetRepo:
			"どの repo の Issue か PR か分かりませんでした。owner/name#12 か GitHub の URL で指定してください",
		pullWithoutChannelRepo: (pull: string) =>
			`このチャンネルには repo が結び付いていないため、${pull} は直せません。repo を結び付けたチャンネルで頼んでください`,
		correctionNeeded: (issue: string) =>
			`${issue} にはまだ worker が動いていないため、やり直すものがありません。直したい内容を伝えてくれれば、${issue} の本文に追記します`,
	},
	en: {
		unknownTarget: (target) =>
			`Could not tell which issue or pull request ${target} means. Give it as #12, owner/name#12 or its GitHub URL`,
		unknownTargetRepo:
			"Could not tell which repo the issue or pull request is in. Give it as owner/name#12 or its GitHub URL",
		pullWithoutChannelRepo: (pull) =>
			`This channel has no repo bound to it, so ${pull} cannot be fixed here. Ask in a channel bound to the repo`,
		correctionNeeded: (issue) =>
			`The worker has not run on ${issue} yet, so there is nothing to redo. Say what to change and it is added to the body of ${issue}`,
	},
});
