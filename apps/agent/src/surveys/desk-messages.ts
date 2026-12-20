import { dictionary, type Locale } from "../i18n/locale";
import type {
	SurveyAnswerOutcome,
	SurveyOperationOutcome,
	SurveyRefusal,
	SurveyStatus,
} from "./types";

/**
 * The words the survey desk tells people: why an operation on a question was not done, for the one who pressed its
 * button or asked for it, and the notices posted to its requester when posting its card or results went wrong.
 * `channel` is a Slack channel ID, written as a link to it; nothing here mentions anyone.
 *
 * @example
 *   surveyDeskWords(locale).refusal("past_deadline");
 */
export const surveyDeskWords = dictionary({
	ja: {
		forbidden:
			"この質問を操作できるのは、頼んだ人（送った後は agent の管理者も）だけ。",
		notFound: "この質問は見つからない。",
		status: (status: SurveyStatus): string => {
			switch (status) {
				case "pending":
					return "この質問はまだ送っていない。";
				case "superseded":
					return "この確認カードは新しいカードに差し替えたので、送らない。新しいカードから送って。";
				case "discarded":
					return "この質問はやめたので、送らない。";
				case "sending":
				case "open":
					return "この質問はもう送った。";
				case "closing":
				case "closed":
					return "この質問は締め切った。";
				case "cancelled":
					return "この質問は取り消した。";
				case "failed":
					return "この質問は送れなかった。もう一度頼んで。";
			}
		},
		refusal: (reason: SurveyRefusal): string => {
			switch (reason) {
				case "past_deadline":
					return "締め切りを過ぎているので送らない。締め切りを直して頼み直して。";
				case "channel_not_public":
					return "投稿先が公開チャンネルではないので送らない。投稿先を変えて。";
				case "unreadable":
					return "Slack から宛先やチャンネルのメンバーを読めなかったので送らない。少し置いてもう一度押して。";
				case "too_many_targets":
					return "一度に聞けるのは 100 人まで。宛先を絞って。";
				case "no_targets":
					return "聞く人が 1 人もいなくなるので、そうはしない。";
				case "audience_changed":
					return "宛先のメンバーが確認カードを出した後に変わったので、送らずに新しい確認カードを出した。見直して送って。";
				case "not_in_channel":
					return "投稿先のチャンネルにいない人がいるので送らない。投稿先を変えるか、その人を外して。";
				case "answered":
					return "もう回答があるので、質問・答え方・選択肢・結果の見せ方は変えない。今の質問を締めて聞き直すか決めて。";
			}
		},
		answer: (
			kind: Exclude<SurveyAnswerOutcome["kind"], "recorded">,
		): string => {
			switch (kind) {
				case "not_found":
					return "この質問は見つからない。";
				case "not_open":
					return "この質問はもう回答を受け付けていない。";
				case "not_target":
					return "この質問はあなた宛てではないので、回答できない。";
				case "invalid":
					return "回答が質問に合っていない。選び直して。";
			}
		},
		postFailed: (reason: string) => `Slack に投稿できなかった（${reason}）。`,
		questionUnknown: (channel: string) =>
			`質問カードを <#${channel}> に出せたか確かめられなかった。2 度出さないよう送り直していない。出ていなければ、もう一度頼んで。`,
		questionLate: (channel: string) =>
			`<#${channel}> に質問カードを出す途中で締め切りを過ぎたので、送らなかった。締め切りを直して頼み直して。`,
		resultsUnknown:
			"集計を出せたか確かめられなかった。2 度出さないよう出し直していない。このスレッドに無ければ、状況を聞いて。",
		resultsFailed: (reason: string) =>
			`質問は締め切ったが、集計を出せなかった（${reason}）。状況を聞けば人数は返せる。`,
		additionFailed: (reason: string) =>
			`足した人を質問に加えたが、知らせを出せなかった（${reason}）。もう一度［加える］を押すと知らせる。`,
		turnedOff:
			"このチャンネルでは質問と回答集めが止められているので送らない。管理者に聞いて。",
		noModal: "ここでは回答の入力画面を開けない。",
		modalFailed: (code: string) =>
			`回答の入力画面を開けなかった（${code}）。もう一度［回答する］を押して。`,
	},
	en: {
		forbidden:
			"Only the person who asked for this question (and, once it is sent, the agent's admins) can do that.",
		notFound: "This question was not found.",
		status: (status: SurveyStatus): string => {
			switch (status) {
				case "pending":
					return "This question has not been sent yet.";
				case "superseded":
					return "This confirmation card was replaced by a newer one, so nothing was sent. Send it from the new card.";
				case "discarded":
					return "This question was discarded, so nothing was sent.";
				case "sending":
				case "open":
					return "This question was already sent.";
				case "closing":
				case "closed":
					return "This question is closed.";
				case "cancelled":
					return "This question was withdrawn.";
				case "failed":
					return "This question could not be sent. Please ask again.";
			}
		},
		refusal: (reason: SurveyRefusal): string => {
			switch (reason) {
				case "past_deadline":
					return "Its deadline has passed, so nothing was sent. Change the deadline and ask again.";
				case "channel_not_public":
					return "The channel to post in is not a public channel, so nothing was sent. Pick another channel.";
				case "unreadable":
					return "Slack's groups or channel members could not be read, so nothing was sent. Please press it again in a while.";
				case "too_many_targets":
					return "A question can ask up to 100 people. Narrow down whom to ask.";
				case "no_targets":
					return "That would leave no one to ask, so nothing was changed.";
				case "audience_changed":
					return "Whom the question reaches changed after its confirmation card, so nothing was sent and a new card was posted. Check it and send.";
				case "not_in_channel":
					return "Some people asked are not in the channel, so nothing was sent. Pick another channel or take them off.";
				case "answered":
					return "Someone already answered, so the question, how it is answered, its options and how results are shown stay as they are. Decide whether to close it and ask anew.";
			}
		},
		answer: (kind: Exclude<SurveyAnswerOutcome["kind"], "recorded">) => {
			switch (kind) {
				case "not_found":
					return "This question was not found.";
				case "not_open":
					return "This question no longer takes answers.";
				case "not_target":
					return "This question is not addressed to you, so you cannot answer it.";
				case "invalid":
					return "The answer does not fit the question. Please choose again.";
			}
		},
		postFailed: (reason: string) => `Posting to Slack failed (${reason}).`,
		questionUnknown: (channel: string) =>
			`I could not tell whether the question card was posted in <#${channel}>, and did not post it again so as not to post it twice. If it is not there, please ask again.`,
		questionLate: (channel: string) =>
			`The deadline passed while posting the question card in <#${channel}>, so it was not sent. Change the deadline and ask again.`,
		resultsUnknown:
			"I could not tell whether the results were posted, and did not post them again so as not to post them twice. If they are not in this thread, ask me for its status.",
		resultsFailed: (reason: string) =>
			`The question is closed, but its results could not be posted (${reason}). Ask me for its status to get the counts.`,
		additionFailed: (reason: string) =>
			`The people were added to the question, but telling them failed (${reason}). Press Add again to tell them.`,
		turnedOff:
			"Questions are turned off in this channel, so nothing was sent. Ask an admin.",
		noModal: "The answer form cannot be opened here.",
		modalFailed: (code: string) =>
			`The answer form could not be opened (${code}). Press Answer again.`,
	},
});

/**
 * Returns what to tell the one who asked for an operation on a question that was not done, e.g. in a message only
 * the one who pressed a button sees.
 *
 * @returns The text, or `null` when the operation was done.
 */
export function surveyOutcomeText(
	outcome: SurveyOperationOutcome,
	locale: Locale,
): string | null {
	const words = surveyDeskWords(locale);
	switch (outcome.kind) {
		case "done":
			return null;
		case "forbidden":
			return words.forbidden;
		case "not_found":
			return words.notFound;
		case "conflict":
			return words.status(outcome.survey.status);
		case "failed":
			return outcome.added === true
				? words.additionFailed(outcome.reason)
				: words.postFailed(outcome.reason);
		case "refused":
			return words.refusal(outcome.reason);
	}
}

/** Returns what to tell, only to them, the one whose answer was not recorded, or `null` when it was. */
export function surveyAnswerText(
	outcome: SurveyAnswerOutcome,
	locale: Locale,
): string | null {
	return outcome.kind === "recorded"
		? null
		: surveyDeskWords(locale).answer(outcome.kind);
}
