import type { LocaleSource } from "../i18n/locale";
import type { Env } from "../types";
import { DiscordMessageSearch } from "./discord";
import { SlackMessageSearch } from "./slack";
import type { MessageSearcher } from "./types";

/**
 * Builds the searchers of `search_messages` from the env: Slack's when `SLACK_BOT_TOKEN` is set, Discord's when
 * `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID` are. A platform left out has no `search_messages`.
 *
 * @param locale The thread's language, which the searchers' reasons are in; defaults to `ja`.
 * @returns The searchers by platform, for `ConversationDeps.chatSearch`.
 */
export function chatSearchFor(
	env: Readonly<Partial<Env>>,
	locale?: LocaleSource,
): Partial<Record<"slack" | "discord", MessageSearcher>> {
	const searchers: Partial<Record<"slack" | "discord", MessageSearcher>> = {};
	const slackToken = env.SLACK_BOT_TOKEN?.trim() ?? "";
	if (slackToken !== "") {
		searchers.slack = new SlackMessageSearch({ botToken: slackToken, locale });
	}
	const discordToken = env.DISCORD_BOT_TOKEN?.trim() ?? "";
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (discordToken !== "" && guildId !== "") {
		searchers.discord = new DiscordMessageSearch({
			botToken: discordToken,
			guildId,
			locale,
		});
	}
	return searchers;
}
