import type { LocaleSource } from "../i18n/locale";
import type { Env } from "../types";
import { SlackChannelHistory } from "./slack";
import type { ChannelHistoryReader } from "./types";

/**
 * Builds the reader of Slack's public channels from the env, for `channel_history`.
 *
 * @param locale The thread's language, which the reasons of the channels not read are in.
 * @returns The reader over `SLACK_BOT_TOKEN`, or `undefined` when it is not set, so that `channel_history` is not
 *   offered.
 * @feature channel_history
 */
export function channelHistoryFor(
	env: Readonly<Partial<Env>>,
	locale: LocaleSource,
): ChannelHistoryReader | undefined {
	const botToken = env.SLACK_BOT_TOKEN?.trim() ?? "";
	return botToken === ""
		? undefined
		: new SlackChannelHistory({ botToken, locale });
}
