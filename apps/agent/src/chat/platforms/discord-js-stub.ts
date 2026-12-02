/**
 * Stands in for `discord.js` in the Worker bundle (wrangler.jsonc `alias`). `@chat-adapter/discord` imports
 * discord.js only for its Gateway listener (`startGatewayListener`), which this Worker never calls: the
 * `DiscordGateway` Durable Object holds the connection instead (src/agents/discord-gateway.ts).
 *
 * Exports the four names the adapter imports. The enums are empty, and `Client` throws when constructed, so a
 * call to `startGatewayListener` fails loudly instead of running without discord.js.
 */
export class Client {
	constructor() {
		throw new Error(
			"discord.js is not bundled into this Worker; use the DiscordGateway Durable Object",
		);
	}
}

export const Events = {};
export const GatewayIntentBits = {};
export const Partials = {};
