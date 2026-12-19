import type { Env } from "../../types";
import { commandRequest, commandsOn, commandWords } from "../commands";

const API = "https://discord.com/api/v10";

const CHAT_INPUT = 1;
const STRING_OPTION = 3;

const MAX_DESCRIPTION = 100;

/** Returns the agent's slash commands as Discord's API takes them, in Japanese with English for English clients. */
export function discordCommands() {
	const ja = commandWords("ja");
	const en = commandWords("en");
	const cut = (text: string) => text.slice(0, MAX_DESCRIPTION);
	const english = (text: string) => ({
		"en-US": cut(text),
		"en-GB": cut(text),
	});
	return commandsOn("discord").map((name) => ({
		type: CHAT_INPUT,
		name,
		description: cut(ja[name].description),
		description_localizations: english(en[name].description),
		options: [
			{
				type: STRING_OPTION,
				name: "text",
				description: cut(`例: ${ja[name].example}`),
				description_localizations: english(`e.g. ${en[name].example}`),
				required: commandRequest(name, "", "ja") === null,
			},
		],
	}));
}

/**
 * Registers the agent's slash commands in the server `DISCORD_GUILD_ID`, replacing those the application had there.
 * Registering the same ones again changes nothing.
 *
 * @param fetcher Defaults to the global `fetch`; tests pass a fake.
 * @throws If `DISCORD_GUILD_ID` is unset or Discord refuses.
 */
export async function registerDiscordCommands(
	env: Readonly<Partial<Env>>,
	fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<void> {
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (guildId === "") {
		throw new Error("DISCORD_GUILD_ID is not set");
	}
	const response = await fetcher(
		`${API}/applications/${env.DISCORD_APPLICATION_ID}/guilds/${guildId}/commands`,
		{
			method: "PUT",
			headers: {
				Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(discordCommands()),
		},
	);
	if (!response.ok) {
		throw new Error(
			`Discord refused the slash commands: ${response.status} ${await response.text()}`,
		);
	}
	await response.body?.cancel();
}

/**
 * Replaces the placeholder only the user of a slash command sees, which the adapter answered its interaction `raw`
 * with, by `text`, or takes it away when `text` is `null`.
 *
 * @throws If `raw` is not an interaction or Discord refuses.
 */
export async function answerDiscordCommand(
	raw: unknown,
	text: string | null,
	env: Readonly<Partial<Env>>,
): Promise<void> {
	const token = (raw as { token?: unknown } | null | undefined)?.token;
	if (typeof token !== "string" || token === "") {
		throw new Error("the slash command carries no interaction token");
	}
	const response = await fetch(
		`${API}/webhooks/${env.DISCORD_APPLICATION_ID}/${token}/messages/@original`,
		text === null
			? { method: "DELETE" }
			: {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						content: text,
						allowed_mentions: { parse: [] },
					}),
				},
	);
	if (!response.ok) {
		throw new Error(
			`Discord refused the answer to a slash command: ${response.status}`,
		);
	}
	await response.body?.cancel();
}
