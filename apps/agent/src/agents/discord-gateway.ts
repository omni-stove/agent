import { DurableObject } from "cloudflare:workers";
import { registerDiscordCommands } from "../chat/platforms/discord-commands";
import type { Env } from "../types";
import {
	type ConnectGateway,
	DiscordGatewaySession,
} from "./discord-gateway-session";

const REGISTRATION_RETRY_MS = 10 * 60 * 1000;

/**
 * The Durable Object that holds the agent's one connection to Discord's Gateway, through which Discord sends
 * messages (only interactions, such as buttons, come by webhook). What it receives is forwarded to the Worker's
 * `/webhooks/discord`, where the Chat SDK's Discord adapter takes it like the events of its own Gateway listener.
 *
 * The adapter's listener (`startGatewayListener`) is not used: it runs discord.js, whose WebSocket is the `ws`
 * package over Node's `http` upgrade, which Workers do not provide. The connection is opened here with the
 * Workers' own WebSocket instead; see {@link DiscordGatewaySession} for what it does.
 *
 * Use one instance (one name) only: each instance holds a connection, and Discord sends every message to each;
 * reach it with `discordGatewayFor` (src/agents/discord-gateway-handle.ts). Call {@link ensureRunning} to start it;
 * its alarm keeps the connection up from then on. The Worker calls it with its URL on `GET /` and on Discord's
 * interactions, and without one from the Cron Trigger.
 */
export class DiscordGateway extends DurableObject<Env> {
	readonly #session: DiscordGatewaySession;
	#commandsRegistered = false;
	#nextRegistrationAt = 0;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.#session = new DiscordGatewaySession({
			storage: ctx.storage,
			token: env.DISCORD_BOT_TOKEN ?? "",
			guildId: env.DISCORD_GUILD_ID ?? "",
			connect: connectWebSocket,
			forward: (request) => this.#toWorker(request),
		});
	}

	/**
	 * Connects to the Gateway unless the connection is already up or being opened, however often it is called, and
	 * schedules the alarm that keeps it up. See {@link DiscordGatewaySession.ensureRunning}. The first call of an
	 * instance, so the first after each deploy, also registers the agent's slash commands, unless `DISCORD_GUILD_ID` is
	 * empty; a failure to is logged and the next try comes after ten minutes.
	 *
	 * @param webhookUrl The Worker's `/webhooks/discord` on its public origin, which the ingress Agent also takes
	 *   as the origin of the links it gives. Omit it to keep the one given last.
	 */
	async ensureRunning(webhookUrl?: string): Promise<void> {
		await this.#session.ensureRunning(webhookUrl);
		if (
			this.#commandsRegistered ||
			(this.env.DISCORD_GUILD_ID?.trim() ?? "") === "" ||
			Date.now() < this.#nextRegistrationAt
		) {
			return;
		}
		this.#commandsRegistered = true;
		try {
			await registerDiscordCommands(this.env);
		} catch (error) {
			this.#commandsRegistered = false;
			this.#nextRegistrationAt = Date.now() + REGISTRATION_RETRY_MS;
			console.error("registering Discord's slash commands failed", error);
		}
	}

	/** Reconnects if the connection is down or old, and schedules the next alarm. */
	async alarm(): Promise<void> {
		await this.#session.alarm();
	}

	#toWorker(request: Request): Promise<Response> {
		// `ctx.exports` calls the Worker's own `fetch` without leaving Cloudflare; a Worker fetching its own
		// workers.dev hostname over the network is refused. Its type is generated from the entry and it is absent
		// under compatibility settings without it, hence the narrowing; without it, the request goes over the network.
		const exports = this.ctx.exports as unknown as
			| { default?: { fetch(request: Request): Promise<Response> } }
			| undefined;
		const worker = exports?.default;
		return worker === undefined ? fetch(request) : worker.fetch(request);
	}
}

const connectWebSocket: ConnectGateway = async (url, handlers) => {
	// Workers open an outgoing WebSocket through fetch, which takes http(s) URLs only.
	const response = await fetch(url.replace(/^wss:/, "https:"), {
		headers: { Upgrade: "websocket" },
	});
	const socket = response.webSocket;
	if (socket === null) {
		await response.body?.cancel();
		throw new Error(
			`the Discord Gateway answered ${response.status} instead of a WebSocket`,
		);
	}
	socket.accept();
	socket.addEventListener("message", (event) => {
		if (typeof event.data === "string") {
			handlers.onMessage(event.data);
		}
	});
	socket.addEventListener("close", (event) => {
		handlers.onClose(event.code, event.reason);
	});
	socket.addEventListener("error", () => {
		handlers.onClose(1006, "the socket failed");
	});
	return {
		send: (data) => socket.send(data),
		close: (code, reason) => socket.close(code, reason),
	};
};
