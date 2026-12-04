import { type Locale, parseLocale } from "../i18n/locale";
import type { ChannelsFile } from "../types";
import { type ChatChannel, channelKey } from "./resolver";

/**
 * Finds the language `channel`'s binding names (its `locale`): the language of the channel's own posts, and of a
 * thread in it whose first post does not tell its language.
 *
 * @param config The bindings (see `ChannelBindingStore.load`).
 * @returns The language, or `null` when the channel is not bound or its binding names none (the caller then
 *   falls back to `DEFAULT_LOCALE`).
 */
export function channelLocale(
	channel: ChatChannel,
	config: ChannelsFile,
): Locale | null {
	const key = channelKey(channel);
	const binding = config.channels.find((entry) => channelKey(entry) === key);
	return parseLocale(binding?.locale);
}
