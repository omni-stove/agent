/**
 * Stands in for `@microsoft/signalr` in the Worker bundle (wrangler.jsonc `alias`). `@microsoft/teams.apps`
 * requires it only for Socket Mode (`socket-mode/socket-connection.js`), which runs when the App is given
 * `socketMode`; `@chat-adapter/teams` never passes it, since Teams reaches this Worker by webhook.
 *
 * Exports the names socket-connection.js reads. The enums are empty, and `HubConnectionBuilder` throws when
 * constructed, so a Socket Mode connection fails loudly.
 */
export class HubConnectionBuilder {
	constructor() {
		throw new Error(
			"@microsoft/signalr is not bundled into this Worker; Teams Socket Mode is not supported",
		);
	}
}

export const HubConnectionState = {};
export const HttpTransportType = {};
export const LogLevel = {};
