import type { LocaleSource } from "../i18n/locale";
import type { Env } from "../types";
import { DiscordThreadHistory } from "./discord";
import { SlackThreadHistory } from "./slack";
import type { ThreadHistoryReader } from "./types";

/**
 * Builds the readers of `read_this_thread` from the env: Slack's when `SLACK_BOT_TOKEN` is set, Discord's when
 * `DISCORD_BOT_TOKEN` is. Teams has no reader, so its threads get no `read_this_thread`.
 *
 * @param locale The thread's language, which the readers' reasons are in.
 * @returns The readers by platform.
 */
export function threadHistoryFor(
	env: Readonly<Partial<Env>>,
	locale: LocaleSource,
): Partial<Record<"slack" | "discord", ThreadHistoryReader>> {
	const readers: Partial<Record<"slack" | "discord", ThreadHistoryReader>> =
		{};
	const slackToken = env.SLACK_BOT_TOKEN?.trim() ?? "";
	if (slackToken !== "") {
		readers.slack = new SlackThreadHistory({ botToken: slackToken, locale });
	}
	const discordToken = env.DISCORD_BOT_TOKEN?.trim() ?? "";
	if (discordToken !== "") {
		readers.discord = new DiscordThreadHistory({
			botToken: discordToken,
			locale,
		});
	}
	return readers;
}
