import { discordPlatform } from "../chat/platforms/discord";
import { missingSecrets } from "../chat/platforms/types";
import type { Env } from "../types";

/** The instance name of the single `DiscordGateway` (binding `DISCORD_GATEWAY`). */
export const DISCORD_GATEWAY_NAME = "default";

/** The Worker's path Discord's events reach, under its public origin. */
export const DISCORD_WEBHOOK_PATH = "/webhooks/discord";

/** What the Worker asks of the `DiscordGateway` Durable Object (src/agents/discord-gateway.ts). */
export interface DiscordGatewayHandle {
	/**
	 * Connects to Discord's Gateway unless it is already connected; see `DiscordGateway.ensureRunning`.
	 *
	 * @param webhookUrl The Worker's {@link DISCORD_WEBHOOK_PATH} on its public origin; omitted, the one given last.
	 */
	ensureRunning(webhookUrl?: string): Promise<void>;
}

/**
 * Returns the one `DiscordGateway` of `env`, or `null` when Discord is not on (one of its secrets is unset), so
 * that a deployment without Discord never creates the Durable Object.
 *
 * Kept apart from src/agents/discord-gateway.ts, which imports `cloudflare:workers`, so that the Worker's routes
 * (src/app.ts) can use it under Node in tests.
 */
export function discordGatewayFor(env: Env): DiscordGatewayHandle | null {
	if (missingSecrets(discordPlatform, env).length > 0) {
		return null;
	}
	const namespace = env.DISCORD_GATEWAY;
	return namespace.get(namespace.idFromName(DISCORD_GATEWAY_NAME));
}
