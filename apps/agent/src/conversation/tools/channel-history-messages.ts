import { dictionary } from "../../i18n/locale";

/**
 * The reasons `channel_history` refuses a call before reading, relayed to the thread or fixed by the model.
 *
 * @example
 *   channelHistoryToolWords(locale).slackOnly;
 */
export const channelHistoryToolWords = dictionary({
	ja: {
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		slackOnly: "チャンネルの投稿を読めるのは Slack だけです",
		badDay: (field: string, given: string) =>
			`${field} は YYYY-MM-DD の日付で指定してください: ${given}`,
		future: "期間の始まりが今日より後です",
	},
	en: {
		unknownOperation: (given: string, operations: readonly string[]) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		slackOnly: "Channel posts can be read on Slack only",
		badDay: (field: string, given: string) =>
			`Give ${field} as a YYYY-MM-DD date: ${given}`,
		future: "The period starts after today",
	},
});
