import type { ThreadFileDownloader } from "../../conversation/tools/create-freee-expense";
import type { LocaleSource } from "../../i18n/locale";
import type { Env, Platform } from "../../types";
import { ThreadFileError } from "../files";
import { threadFileWords } from "../files-messages";
import { discordPlatform } from "./discord";
import { slackPlatform } from "./slack";
import { teamsPlatform } from "./teams";
import { type ChatPlatform, missingSecrets } from "./types";

/**
 * The platforms the agent talks on, by name. A {@link Platform} missing here is unknown everywhere: in the
 * configuration, in stored IDs and on `POST /webhooks/:platform`.
 */
const REGISTRY: ReadonlyMap<string, ChatPlatform> = new Map(
	[slackPlatform, teamsPlatform, discordPlatform].map((platform) => [
		platform.name,
		platform,
	]),
);

/** The platforms the agent talks on, for validating user input and configuration. */
export const PLATFORMS: readonly Platform[] = [...REGISTRY.values()].map(
	(platform) => platform.name,
);

/** Returns `value` as a {@link Platform}, or `null` if the agent does not talk on it. */
export function parsePlatform(value: string): Platform | null {
	return REGISTRY.get(value)?.name ?? null;
}

/** Returns the module of the platform named `name`, or `null` if the agent does not talk on it. */
export function chatPlatform(name: string): ChatPlatform | null {
	return REGISTRY.get(name) ?? null;
}

/**
 * Returns the module of the platform a Chat SDK thread ID (`<platform>:…`) is on, from its prefix. Only the prefix
 * is read: the rest is the platform's own, and may contain colons (Teams: `19:…@thread.tacv2`).
 *
 * @returns The module, or `null` if the ID has no prefix or names a platform the agent does not talk on.
 */
export function platformOfThread(threadId: string): ChatPlatform | null {
	const separator = threadId.indexOf(":");
	return separator <= 0 ? null : chatPlatform(threadId.slice(0, separator));
}

/** How a platform's secrets are set in an environment. */
export interface PlatformSetup {
	/** Every secret of the platforms in `configured` is set: the agent talks on these. */
	configured: Platform[];
	/** The secrets left unset of each platform that has some of its secrets set but not all, by platform. */
	partial: { platform: Platform; missing: string[] }[];
}

/** Sorts the registered platforms by how their secrets are set in `env` (see {@link PlatformSetup}). */
export function platformSetup(env: Env): PlatformSetup {
	const setup: PlatformSetup = { configured: [], partial: [] };
	for (const platform of REGISTRY.values()) {
		const missing = missingSecrets(platform, env);
		if (missing.length === 0) {
			setup.configured.push(platform.name);
		} else if (missing.length < platform.secrets.length) {
			setup.partial.push({ platform: platform.name, missing });
		}
	}
	return setup;
}

/** Returns the modules of the platforms whose every secret is set in `env`: those the agent talks on. */
export function configuredPlatforms(env: Env): ChatPlatform[] {
	return [...REGISTRY.values()].filter(
		(platform) => missingSecrets(platform, env).length === 0,
	);
}

/**
 * Returns the downloader of the files attached to posts in the thread `threadId`, with `env`'s secrets. A thread
 * on a platform without one, or on none the agent knows, gets a downloader that refuses every file with a reason
 * for the user, so that the conversation still answers the posts.
 *
 * @param locale The thread's language, which the reasons for a file that cannot be read are in.
 */
export function threadFileDownloader(
	threadId: string,
	env: Env,
	locale: LocaleSource,
): ThreadFileDownloader {
	const platform = platformOfThread(threadId);
	return (
		platform?.fileDownloader(env, locale) ??
		refusingDownloader(platform, locale)
	);
}

function refusingDownloader(
	platform: ChatPlatform | null,
	locale: LocaleSource,
): ThreadFileDownloader {
	return {
		async download(file) {
			const current = locale();
			throw new ThreadFileError(
				"unsupported_url",
				platform?.unreadableFileReason?.(current) ??
					threadFileWords(current).notOnThisChat(file.name),
			);
		},
	};
}
