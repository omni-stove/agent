import type { ChatChannel } from "../channels/resolver";
import type { RelayChannelCheck } from "../relays/channels";

/**
 * Tells whether `channel` is a public channel of the workspace or server the agent is in, where an API token may be
 * issued and its turns posted. It does not throw: what it cannot tell is `false`.
 */
export type PublicChannelCheck = (channel: ChatChannel) => Promise<boolean>;

/**
 * Builds the {@link PublicChannelCheck} from the check `reminder`'s `send` uses (`relayChannelCheckFor`), so that a
 * token is used where a relayed post could be delivered: not a private, direct, archived or shared channel, and never
 * on Teams, where whether a channel is private cannot be read.
 */
export function publicChannelCheckFrom(
	check: RelayChannelCheck,
): PublicChannelCheck {
	return async (channel) => (await check(channel)).ok;
}
