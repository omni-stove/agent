import type { LocaleSource } from "../i18n/locale";
import { graphAppConfig } from "../microsoft/graph-token";
import type { Env, Platform } from "../types";
import { DiscordThreadHistory } from "./discord";
import { SlackThreadHistory } from "./slack";
import { TeamsThreadHistory } from "./teams";
import type { ThreadHistoryReader } from "./types";

/**
 * Builds the readers of `chat_thread`'s `read_this` from the env: Slack's when `SLACK_BOT_TOKEN` is set, Discord's when
 * `DISCORD_BOT_TOKEN` is, and Teams' (a meeting chat's transcript) when `TEAMS_APP_ID`, `TEAMS_APP_PASSWORD` and
 * `TEAMS_APP_TENANT_ID` all are.
 *
 * @param locale The thread's language, which the readers' reasons are in.
 * @returns The readers by platform.
 */
export function threadHistoryFor(
	env: Readonly<Partial<Env>>,
	locale: LocaleSource,
): Partial<Record<Platform, ThreadHistoryReader>> {
	const readers: Partial<Record<Platform, ThreadHistoryReader>> = {};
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
	const teams = graphAppConfig(env);
	if (teams !== null) {
		readers.teams = new TeamsThreadHistory({ config: teams, locale });
	}
	return readers;
}
