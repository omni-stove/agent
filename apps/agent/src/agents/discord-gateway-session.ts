import { GATEWAY_TOKEN_HEADER } from "../chat/discord-signature";

/** Where a new session connects; a resumed one goes to the `resume_gateway_url` its READY gave. */
export const GATEWAY_URL = "wss://gateway.discord.gg";

/** The Gateway's API version and encoding, added to every Gateway URL. */
const GATEWAY_QUERY = "?v=10&encoding=json";

const DISCORD_API = "https://discord.com/api/v10";

/**
 * GUILDS (channels and threads, to tell a thread's parent), GUILD_MESSAGES, DIRECT_MESSAGES and MESSAGE_CONTENT (the
 * posts' text). MESSAGE_CONTENT must also be enabled for the bot in the Developer Portal. Reactions are left out: the
 * agent has no handler for them, and each would wake the ingress Agent.
 */
export const GATEWAY_INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15);

/**
 * How often the alarm checks that the connection is up. Each alarm is also an event of the Durable Object, which
 * the runtime may otherwise evict while only an outgoing WebSocket is open.
 */
export const WATCH_INTERVAL_MS = 30_000;

/**
 * How long one connection is used before the alarm replaces it. Cloudflare does not promise how long a Durable
 * Object keeps an outgoing WebSocket; replacing it on the agent's own schedule, with a resume so that no event is
 * lost, keeps the drop from coming at a moment the runtime picks.
 */
export const CONNECTION_LIFETIME_MS = 30 * 60_000;

/** How long to wait before connecting again after Discord or the network closed the connection. */
export const RECONNECT_DELAY_MS = 2_000;

/** The close code the agent closes with: anything but 1000 and 1001 keeps the session resumable. */
const RESUMABLE_CLOSE = 4000;

// Authentication failed, or the shard, version or intents are wrong: connecting again would fail the same way.
const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
// The sequence was invalid or the session timed out: only a new session (IDENTIFY) is taken.
const SESSION_LOST_CLOSE_CODES = new Set([4007, 4009]);

const OP = {
	dispatch: 0,
	heartbeat: 1,
	identify: 2,
	resume: 6,
	reconnect: 7,
	invalidSession: 9,
	hello: 10,
	heartbeatAck: 11,
} as const;

/** Channel types that are threads: announcement, public and private threads. */
const THREAD_TYPES = new Set([10, 11, 12]);
const DM_CHANNEL_TYPE = 1;

const SESSION_KEY = "session";
const WEBHOOK_URL_KEY = "webhookUrl";
const HALTED_KEY = "halted";

/** The part of the Durable Object's storage the session keeps its state and its alarm in. */
export interface GatewayStorage {
	get<T>(key: string): Promise<T | undefined>;
	put<T>(key: string, value: T): Promise<void>;
	delete(key: string): Promise<boolean>;
	setAlarm(scheduledTime: number): Promise<void>;
}

/** An open WebSocket to the Gateway. */
export interface GatewaySocket {
	send(data: string): void;
	close(code: number, reason: string): void;
}

/** What the Gateway's WebSocket calls back with. */
export interface GatewaySocketHandlers {
	/** A text frame. */
	onMessage(data: string): void;
	/** The socket closed, whoever closed it. */
	onClose(code: number, reason: string): void;
}

/**
 * Opens a WebSocket to `url` (a `wss://` Gateway URL with its query) and calls `handlers` with what it receives.
 *
 * @throws If the socket cannot be opened.
 */
export type ConnectGateway = (
	url: string,
	handlers: GatewaySocketHandlers,
) => Promise<GatewaySocket>;

/** The Gateway session, kept across restarts of the Durable Object so that it is resumed rather than started anew. */
interface StoredSession {
	sessionId: string;
	resumeUrl: string;
	/** The last dispatch's sequence number, `null` before the first. */
	seq: number | null;
	/** The bot's own user ID, from READY: its own posts are not forwarded, and mentions of it are flagged. */
	botUserId: string;
}

/** What the session knows of a channel, to tell the adapter whether a message is in a thread. */
export interface ChannelInfo {
	type: number;
	parentId: string | null;
}

interface Connection {
	socket: GatewaySocket | null;
	openedAt: number;
	/** Whether the last heartbeat was acknowledged; one that was not means the connection is dead. */
	acked: boolean;
	/**
	 * Set once the connection is closed or replaced; what it still receives is ignored and its heartbeat stops.
	 * The heartbeat's timer is not cleared instead because the Workers and Node typings of a timer's handle differ.
	 */
	closed: boolean;
}

interface GatewayPayload {
	op: number;
	d: unknown;
	s: number | null;
	t: string | null;
}

/** A message as the Gateway's MESSAGE_CREATE gives it; only the fields read here are typed. */
export interface GatewayMessage {
	id: string;
	channel_id: string;
	guild_id?: string;
	author?: { id?: string };
	mentions?: { id?: string }[];
	[field: string]: unknown;
}

/** A message forwarded to the adapter: the Gateway's own, with what the adapter's listener adds to it. */
export interface ForwardedMessage extends GatewayMessage {
	/** Whether the message mentions the bot. */
	is_mention: boolean;
	channel_type?: number;
	/** Set when the message was posted in a thread: the thread and the channel it was started in. */
	thread?: { id: string; parent_id: string };
}

/**
 * Builds what is forwarded to the adapter for a MESSAGE_CREATE, in the shape of the events the Chat SDK's Discord
 * adapter forwards from its own Gateway listener.
 *
 * @param message The dispatch's `d`.
 * @param context `botUserId` is the bot's user ID (from READY), `null` before READY; `channel` what is known of the
 *   message's channel, `null` if nothing.
 */
export function forwardedMessage(
	message: GatewayMessage,
	context: { botUserId: string | null; channel: ChannelInfo | null },
): ForwardedMessage {
	const { botUserId, channel } = context;
	const forwarded: ForwardedMessage = {
		...message,
		is_mention:
			botUserId !== null &&
			(message.mentions ?? []).some((user) => user.id === botUserId),
	};
	if (channel !== null) {
		forwarded.channel_type = channel.type;
		if (THREAD_TYPES.has(channel.type) && channel.parentId !== null) {
			forwarded.thread = {
				id: message.channel_id,
				parent_id: channel.parentId,
			};
		}
	}
	return forwarded;
}

/**
 * Keeps one connection to Discord's Gateway and forwards the messages it receives to the Worker's
 * `/webhooks/discord`, where the Chat SDK's Discord adapter takes them as it takes those of its own Gateway listener
 * (`GATEWAY_MESSAGE_CREATE`, authenticated with the bot token in `x-discord-gateway-token`).
 *
 * The connection identifies, heartbeats at the interval HELLO gives and resumes its session after a drop, a
 * RECONNECT or a restart of the Durable Object (the session is in storage). A heartbeat left unacknowledged, an
 * INVALID_SESSION or a close other than for bad credentials or intents makes it connect again. A close for those
 * (4004, 4010 to 4014) stops it until {@link ensureRunning} is called again.
 *
 * The Durable Object `DiscordGateway` (src/agents/discord-gateway.ts) holds one and calls {@link ensureRunning} and
 * {@link alarm}; it is kept apart so that it runs under Node in tests.
 */
export class DiscordGatewaySession {
	readonly #storage: GatewayStorage;
	readonly #token: string;
	readonly #guildId: string;
	readonly #connect: ConnectGateway;
	readonly #forward: (request: Request) => Promise<Response>;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #random: () => number;
	#connection: Connection | null = null;
	#connecting: Promise<void> | null = null;
	#session: StoredSession | null | undefined = undefined;
	readonly #channels = new Map<string, ChannelInfo>();
	#forwarding: Promise<void> = Promise.resolve();

	/**
	 * @param deps `storage` is the Durable Object's; `token` the bot token (`DISCORD_BOT_TOKEN`); `guildId` the one
	 *   guild whose messages are forwarded (`DISCORD_GUILD_ID`; empty, no guild's are), DMs being forwarded whatever
	 *   it is; `connect` opens the WebSocket; `forward` sends a request to the Worker; `fetch` reaches Discord's REST API (defaults to the
	 *   global one); `now` and `random` default to `Date.now` and `Math.random`.
	 */
	constructor(deps: {
		storage: GatewayStorage;
		token: string;
		guildId: string;
		connect: ConnectGateway;
		forward: (request: Request) => Promise<Response>;
		fetch?: typeof fetch;
		now?: () => number;
		random?: () => number;
	}) {
		this.#storage = deps.storage;
		this.#token = deps.token;
		this.#guildId = deps.guildId.trim();
		this.#connect = deps.connect;
		this.#forward = deps.forward;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#now = deps.now ?? Date.now;
		this.#random = deps.random ?? Math.random;
	}

	/**
	 * Connects to the Gateway unless a connection is already up or being opened, and schedules the alarm that keeps
	 * it up. Calling it again, also concurrently, leaves the one connection as it is. It also lifts a stop after a
	 * fatal close, so that it is the way to start again once the credentials are fixed.
	 *
	 * @param webhookUrl The Worker's `/webhooks/discord`, which messages are forwarded to from now on. Omitted, the
	 *   one given last is kept: the Cron Trigger calls it so, as it has no request to take the Worker's origin from.
	 * @throws If the bot token is empty, `webhookUrl` is not an http(s) URL, it is omitted and none was ever given,
	 *   or the Gateway cannot be reached.
	 */
	async ensureRunning(webhookUrl?: string): Promise<void> {
		if (this.#token.trim() === "") {
			throw new Error(
				"DISCORD_BOT_TOKEN is not set; cannot connect to the Gateway",
			);
		}
		const stored = await this.#storage.get<string>(WEBHOOK_URL_KEY);
		if (webhookUrl === undefined) {
			if (stored === undefined) {
				throw new Error(
					"the Worker's URL is not known yet; the Gateway is first started by GET / or a Discord interaction",
				);
			}
		} else {
			const url = URL.parse(webhookUrl);
			if (
				url === null ||
				(url.protocol !== "https:" && url.protocol !== "http:")
			) {
				throw new Error(
					`${webhookUrl} is not a URL messages can be forwarded to`,
				);
			}
			if (stored !== webhookUrl) {
				await this.#storage.put(WEBHOOK_URL_KEY, webhookUrl);
			}
		}
		await this.#storage.delete(HALTED_KEY);
		try {
			await this.#ensureConnected();
		} finally {
			// Scheduled even when connecting failed, so that the alarm tries again.
			await this.#scheduleAlarm();
		}
	}

	/**
	 * The Durable Object's alarm: connects again if the connection is down, replaces it once it has been up for
	 * {@link CONNECTION_LIFETIME_MS}, and schedules the next alarm. Does nothing before {@link ensureRunning} was
	 * first called, nor after a fatal close.
	 */
	async alarm(): Promise<void> {
		if (
			(await this.#storage.get(HALTED_KEY)) !== undefined ||
			(await this.#storage.get(WEBHOOK_URL_KEY)) === undefined
		) {
			return;
		}
		try {
			const connection = this.#connection;
			if (
				connection !== null &&
				this.#now() - connection.openedAt >= CONNECTION_LIFETIME_MS
			) {
				await this.#reconnect("the connection reached its lifetime");
			} else {
				await this.#ensureConnected();
			}
		} catch (error) {
			console.error("connecting to the Discord Gateway failed", error);
		}
		await this.#scheduleAlarm();
	}

	async #scheduleAlarm(): Promise<void> {
		const now = this.#now();
		const connection = this.#connection;
		const rotateAt =
			connection === null
				? Number.POSITIVE_INFINITY
				: connection.openedAt + CONNECTION_LIFETIME_MS;
		await this.#storage.setAlarm(
			Math.max(now, Math.min(now + WATCH_INTERVAL_MS, rotateAt)),
		);
	}

	async #ensureConnected(): Promise<void> {
		if (this.#connection !== null) {
			return;
		}
		this.#connecting ??= this.#open().finally(() => {
			this.#connecting = null;
		});
		await this.#connecting;
	}

	async #open(): Promise<void> {
		const session = await this.#loadSession();
		const base = (session?.resumeUrl ?? GATEWAY_URL).replace(/\/+$/, "");
		const connection: Connection = {
			socket: null,
			openedAt: this.#now(),
			acked: true,
			closed: false,
		};
		const socket = await this.#connect(`${base}/${GATEWAY_QUERY}`, {
			onMessage: (data) => this.#receive(connection, data),
			onClose: (code, reason) => {
				this.#closed(connection, code, reason).catch(logReconnectFailure);
			},
		});
		connection.socket = socket;
		if (connection.closed) {
			throw new Error("the Discord Gateway closed the connection as it opened");
		}
		this.#connection = connection;
	}

	#receive(connection: Connection, data: string): void {
		if (connection.closed) {
			return;
		}
		const payload = parsePayload(data);
		if (payload === null) {
			console.warn("ignored a Gateway frame that is not a payload");
			return;
		}
		switch (payload.op) {
			case OP.hello:
				this.#hello(connection, payload.d).catch((error: unknown) => {
					console.error("starting the Discord Gateway session failed", error);
				});
				break;
			case OP.heartbeatAck:
				connection.acked = true;
				break;
			case OP.heartbeat:
				this.#heartbeat(connection);
				break;
			case OP.dispatch:
				this.#dispatch(payload).catch((error: unknown) => {
					console.error(`handling the Gateway's ${payload.t} failed`, error);
				});
				break;
			case OP.reconnect:
				this.#reconnect("Discord asked to reconnect").catch(
					logReconnectFailure,
				);
				break;
			case OP.invalidSession:
				this.#invalidSession(payload.d === true).catch(logReconnectFailure);
				break;
		}
	}

	async #hello(connection: Connection, data: unknown): Promise<void> {
		const interval = (data as { heartbeat_interval?: unknown } | null)
			?.heartbeat_interval;
		if (typeof interval !== "number" || !(interval > 0)) {
			throw new Error("the Gateway's HELLO has no heartbeat interval");
		}
		this.#startHeartbeat(connection, interval);
		const session = await this.#loadSession();
		if (session === null) {
			this.#send(connection, {
				op: OP.identify,
				d: {
					token: this.#token,
					intents: GATEWAY_INTENTS,
					properties: { os: "cloudflare", browser: "agent", device: "agent" },
				},
			});
		} else {
			this.#send(connection, {
				op: OP.resume,
				d: {
					token: this.#token,
					session_id: session.sessionId,
					seq: session.seq,
				},
			});
		}
	}

	#startHeartbeat(connection: Connection, interval: number): void {
		const beat = () => {
			if (connection.closed) {
				return;
			}
			if (!connection.acked) {
				this.#reconnect("a heartbeat was not acknowledged").catch(
					logReconnectFailure,
				);
				return;
			}
			connection.acked = false;
			this.#heartbeat(connection);
			setTimeout(beat, interval);
		};
		// Discord asks for the first heartbeat at a random point of the interval, so that clients do not beat together.
		setTimeout(beat, interval * this.#random());
	}

	#heartbeat(connection: Connection): void {
		this.#send(connection, {
			op: OP.heartbeat,
			d: this.#session?.seq ?? null,
		});
	}

	async #dispatch(payload: GatewayPayload): Promise<void> {
		const session = this.#session;
		if (session !== null && session !== undefined && payload.s !== null) {
			session.seq = payload.s;
			await this.#storage.put(SESSION_KEY, session);
		}
		const data = payload.d as Record<string, unknown> | null;
		if (data === null || typeof data !== "object") {
			return;
		}
		switch (payload.t) {
			case "READY":
				await this.#ready(data, payload.s);
				break;
			case "GUILD_CREATE":
				for (const channel of [
					...asArray(data.channels),
					...asArray(data.threads),
				]) {
					this.#rememberChannel(channel);
				}
				break;
			case "THREAD_LIST_SYNC":
				for (const channel of asArray(data.threads)) {
					this.#rememberChannel(channel);
				}
				break;
			case "CHANNEL_CREATE":
			case "CHANNEL_UPDATE":
			case "THREAD_CREATE":
			case "THREAD_UPDATE":
				this.#rememberChannel(data);
				break;
			case "CHANNEL_DELETE":
			case "THREAD_DELETE":
				if (typeof data.id === "string") {
					this.#channels.delete(data.id);
				}
				break;
			case "MESSAGE_CREATE":
				this.#queueMessage(data as GatewayMessage);
				break;
		}
	}

	async #ready(
		data: Record<string, unknown>,
		seq: number | null,
	): Promise<void> {
		const user = data.user as { id?: unknown } | undefined;
		if (
			typeof data.session_id !== "string" ||
			typeof data.resume_gateway_url !== "string" ||
			typeof user?.id !== "string"
		) {
			throw new Error("the Gateway's READY lacks the session");
		}
		this.#session = {
			sessionId: data.session_id,
			resumeUrl: data.resume_gateway_url,
			seq,
			botUserId: user.id,
		};
		await this.#storage.put(SESSION_KEY, this.#session);
	}

	#rememberChannel(channel: unknown): void {
		const { id, type, parent_id } = (channel ?? {}) as Record<string, unknown>;
		if (typeof id === "string" && typeof type === "number") {
			this.#channels.set(id, {
				type,
				parentId: typeof parent_id === "string" ? parent_id : null,
			});
		}
	}

	// Forwarded one after another, so that the adapter sees a thread's posts in the order they were made.
	#queueMessage(message: GatewayMessage): void {
		if (
			typeof message.id !== "string" ||
			typeof message.channel_id !== "string"
		) {
			return;
		}
		const botUserId = this.#session?.botUserId ?? null;
		if (botUserId !== null && message.author?.id === botUserId) {
			return;
		}
		// Anyone can invite the bot to their own server, whose posts would otherwise reach the Worker like the
		// configured guild's. DMs pass: the Worker checks that their author is a member.
		if (message.guild_id !== undefined && message.guild_id !== this.#guildId) {
			console.warn(
				`ignored a Discord message from the guild ${message.guild_id}, which is not DISCORD_GUILD_ID`,
			);
			return;
		}
		this.#forwarding = this.#forwarding
			.then(() => this.#forwardMessage(message, botUserId))
			.catch((error: unknown) => {
				console.error(
					`forwarding the Discord message ${message.id} failed`,
					error,
				);
			});
	}

	async #forwardMessage(
		message: GatewayMessage,
		botUserId: string | null,
	): Promise<void> {
		const webhookUrl = await this.#storage.get<string>(WEBHOOK_URL_KEY);
		if (webhookUrl === undefined) {
			console.warn("no webhook URL to forward Discord messages to");
			return;
		}
		const channel = await this.#channelOf(message);
		const request = new Request(webhookUrl, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				[GATEWAY_TOKEN_HEADER]: this.#token,
			},
			body: JSON.stringify({
				type: "GATEWAY_MESSAGE_CREATE",
				timestamp: this.#now(),
				data: forwardedMessage(message, { botUserId, channel }),
			}),
		});
		const response = await this.#forward(request);
		await response.body?.cancel();
		if (!response.ok) {
			console.error(
				`the Worker answered ${response.status} to the Discord message ${message.id}`,
			);
		}
	}

	/**
	 * Returns what is known of the message's channel. A channel the Gateway has not described, such as a thread
	 * opened while the Durable Object was not running, is read from the REST API once.
	 */
	async #channelOf(message: GatewayMessage): Promise<ChannelInfo | null> {
		if (message.guild_id === undefined) {
			return { type: DM_CHANNEL_TYPE, parentId: null };
		}
		const known = this.#channels.get(message.channel_id);
		if (known !== undefined) {
			return known;
		}
		try {
			const response = await this.#fetch(
				`${DISCORD_API}/channels/${encodeURIComponent(message.channel_id)}`,
				{ headers: { Authorization: `Bot ${this.#token}` } },
			);
			if (!response.ok) {
				await response.body?.cancel();
				console.warn(
					`Discord answered ${response.status} for the channel ${message.channel_id}`,
				);
				return null;
			}
			this.#rememberChannel(await response.json());
		} catch (error) {
			console.warn(`reading the channel ${message.channel_id} failed`, error);
			return null;
		}
		return this.#channels.get(message.channel_id) ?? null;
	}

	async #invalidSession(resumable: boolean): Promise<void> {
		if (!resumable) {
			await this.#forgetSession();
		}
		// Discord asks for a wait of one to five seconds before identifying again.
		await this.#reconnect(
			"Discord invalidated the session",
			1_000 + this.#random() * 4_000,
		);
	}

	/** Closes the connection, if any, and opens another after `delayMs`, resuming the session if there is one. */
	async #reconnect(reason: string, delayMs = 0): Promise<void> {
		const connection = this.#connection;
		if (connection !== null) {
			console.log(`reconnecting to the Discord Gateway: ${reason}`);
			this.#release(connection);
			try {
				connection.socket?.close(RESUMABLE_CLOSE, reason);
			} catch (error) {
				console.warn("closing the Discord Gateway's socket failed", error);
			}
		}
		if (delayMs > 0) {
			await sleep(delayMs);
		}
		await this.#ensureConnected();
	}

	async #closed(
		connection: Connection,
		code: number,
		reason: string,
	): Promise<void> {
		if (connection.closed) {
			return;
		}
		this.#release(connection);
		if (FATAL_CLOSE_CODES.has(code)) {
			console.error(
				`the Discord Gateway refused the bot (${code} ${reason}); not connecting again until ensureRunning`,
			);
			await this.#storage.put(HALTED_KEY, `${code} ${reason}`);
			return;
		}
		if (SESSION_LOST_CLOSE_CODES.has(code)) {
			await this.#forgetSession();
		}
		console.warn(
			`the Discord Gateway closed the connection (${code} ${reason})`,
		);
		await sleep(RECONNECT_DELAY_MS);
		if ((await this.#storage.get(HALTED_KEY)) === undefined) {
			await this.#ensureConnected();
		}
	}

	/** Marks `connection` closed, which stops its heartbeat, and forgets it if it is the current one. */
	#release(connection: Connection): void {
		connection.closed = true;
		if (this.#connection === connection) {
			this.#connection = null;
		}
	}

	async #loadSession(): Promise<StoredSession | null> {
		if (this.#session === undefined) {
			this.#session =
				(await this.#storage.get<StoredSession>(SESSION_KEY)) ?? null;
		}
		return this.#session;
	}

	async #forgetSession(): Promise<void> {
		this.#session = null;
		await this.#storage.delete(SESSION_KEY);
	}

	#send(connection: Connection, payload: { op: number; d: unknown }): void {
		try {
			connection.socket?.send(JSON.stringify(payload));
		} catch (error) {
			console.warn(
				`sending op ${payload.op} to the Discord Gateway failed`,
				error,
			);
		}
	}
}

function logReconnectFailure(error: unknown): void {
	console.error("reconnecting to the Discord Gateway failed", error);
}

function parsePayload(data: string): GatewayPayload | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(data);
	} catch {
		return null;
	}
	if (parsed === null || typeof parsed !== "object") {
		return null;
	}
	const { op, d, s, t } = parsed as Record<string, unknown>;
	if (typeof op !== "number") {
		return null;
	}
	return {
		op,
		d: d ?? null,
		s: typeof s === "number" ? s : null,
		t: typeof t === "string" ? t : null,
	};
}

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
