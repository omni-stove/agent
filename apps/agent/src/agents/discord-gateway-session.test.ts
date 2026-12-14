import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATEWAY_TOKEN_HEADER } from "../chat/discord-signature";
import {
	CONNECTION_LIFETIME_MS,
	DiscordGatewaySession,
	FORWARD_RETRY_DELAY_MS,
	forwardedMessage,
	GATEWAY_INTENTS,
	GATEWAY_URL,
	type GatewaySocketHandlers,
	HELLO_TIMEOUT_MS,
	MAX_RESUME_FAILURES,
	RECONNECT_DELAY_MS,
	WATCH_INTERVAL_MS,
} from "./discord-gateway-session";

const TOKEN = "bot-token";
const WEBHOOK = "https://agent.example/webhooks/discord";
const START = 1_700_000_000_000;
const HEARTBEAT_INTERVAL = 40_000;
const RESUME_URL = "wss://resume.discord.gg";
const BOT = "1100000000000000000";
const GUILD = "1200000000000000000";

interface FakeSocket {
	url: string;
	handlers: GatewaySocketHandlers;
	sent: { op: number; d: unknown }[];
	closed: { code: number; reason: string } | null;
}

function fakeGateway(
	guildId = GUILD,
	options: {
		/** Another instance's storage, to play a restart of the Durable Object. */
		values?: Map<string, unknown>;
		/** Answers the forwarded requests; 200 by default. */
		answer?: () => Promise<Response>;
	} = {},
) {
	const clock = { now: START };
	const values = options.values ?? new Map<string, unknown>();
	const alarms: number[] = [];
	const sockets: FakeSocket[] = [];
	const forwarded: Request[] = [];
	const lookups: string[] = [];
	const session = new DiscordGatewaySession({
		storage: {
			async get<T>(key: string) {
				return values.get(key) as T | undefined;
			},
			async put<T>(key: string, value: T) {
				values.set(key, value);
			},
			async delete(key: string) {
				return values.delete(key);
			},
			async setAlarm(time: number) {
				alarms.push(time);
			},
		},
		token: TOKEN,
		guildId,
		connect: async (url, handlers) => {
			const socket: FakeSocket = { url, handlers, sent: [], closed: null };
			sockets.push(socket);
			return {
				send: (data) => {
					socket.sent.push(JSON.parse(data));
				},
				close: (code, reason) => {
					socket.closed = { code, reason };
				},
			};
		},
		forward: async (request) => {
			forwarded.push(request);
			return options.answer === undefined
				? new Response(null, { status: 200 })
				: options.answer();
		},
		fetch: (async (input: RequestInfo | URL) => {
			lookups.push(String(input));
			return Response.json({ id: "1900000000000000000", type: 0 });
		}) as typeof fetch,
		now: () => clock.now,
		random: () => 0.5,
	});
	return { clock, values, alarms, sockets, forwarded, lookups, session };
}

type Fake = ReturnType<typeof fakeGateway>;

/** Lets every pending promise run; the session's timers are faked, but setImmediate is not. */
async function settle(): Promise<void> {
	for (let round = 0; round < 5; round++) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

function receive(socket: FakeSocket, payload: object): void {
	socket.handlers.onMessage(JSON.stringify(payload));
}

/** Starts the session and takes it through HELLO and READY on the first socket. */
async function started(fake: Fake): Promise<FakeSocket> {
	await fake.session.ensureRunning(WEBHOOK);
	const socket = fake.sockets[0];
	receive(socket, { op: 10, d: { heartbeat_interval: HEARTBEAT_INTERVAL } });
	await settle();
	receive(socket, {
		op: 0,
		s: 1,
		t: "READY",
		d: {
			session_id: "session-1",
			resume_gateway_url: RESUME_URL,
			user: { id: BOT },
		},
	});
	await settle();
	return socket;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("DiscordGatewaySession.ensureRunning", () => {
	it("何度呼んでも、同時に呼んでも、つながりは1本のままで、alarm を予定する", async () => {
		const fake = fakeGateway();

		await Promise.all([
			fake.session.ensureRunning(WEBHOOK),
			fake.session.ensureRunning(WEBHOOK),
			fake.session.ensureRunning(WEBHOOK),
		]);
		await fake.session.ensureRunning(WEBHOOK);

		expect(fake.sockets).toHaveLength(1);
		expect(fake.sockets[0].url).toBe(`${GATEWAY_URL}/?v=10&encoding=json`);
		expect(fake.sockets[0].closed).toBeNull();
		expect(fake.alarms.at(-1)).toBe(START + WATCH_INTERVAL_MS);
	});

	it("HELLO を受けると bot token と intents で IDENTIFY し、間隔の途中から heartbeat を送る", async () => {
		const fake = fakeGateway();
		const socket = await started(fake);

		expect(socket.sent).toEqual([
			{
				op: 2,
				d: {
					token: TOKEN,
					intents: GATEWAY_INTENTS,
					properties: { os: "cloudflare", browser: "agent", device: "agent" },
				},
			},
		]);

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL / 2);
		expect(socket.sent.at(-1)).toEqual({ op: 1, d: 1 });
	});

	it("bot token が無い、または転送先が URL でなければ、つながずに断る", async () => {
		const fake = fakeGateway();
		await expect(fake.session.ensureRunning("not a url")).rejects.toThrow(
			/not a URL/,
		);
		await expect(
			fake.session.ensureRunning("ftp://agent.example/webhooks/discord"),
		).rejects.toThrow(/not a URL/);

		const blank = new DiscordGatewaySession({
			storage: {
				get: async () => undefined,
				put: async () => undefined,
				delete: async () => false,
				setAlarm: async () => undefined,
			},
			token: " ",
			guildId: GUILD,
			connect: async () => {
				throw new Error("must not connect");
			},
			forward: async () => new Response(null),
		});
		await expect(blank.ensureRunning(WEBHOOK)).rejects.toThrow(
			/DISCORD_BOT_TOKEN/,
		);
		expect(fake.sockets).toHaveLength(0);
	});

	it("転送先を渡さなければ前に渡されたものを使い、一度も渡されていなければつながずに断る", async () => {
		const fake = fakeGateway();
		await expect(fake.session.ensureRunning()).rejects.toThrow(
			/URL is not known yet/,
		);
		expect(fake.sockets).toHaveLength(0);
		expect(fake.alarms).toHaveLength(0);

		const first = await started(fake);
		first.handlers.onClose(1006, "the socket failed");
		await settle();
		await fake.session.ensureRunning();

		expect(fake.values.get("webhookUrl")).toBe(WEBHOOK);
		expect(fake.sockets).toHaveLength(2);
	});
});

describe("DiscordGatewaySession.alarm", () => {
	it("つながる時間が切れる前に次の alarm を予定し、切れたら閉じて resume でつなぎ直す", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		fake.clock.now = START + CONNECTION_LIFETIME_MS - 10_000;
		await fake.session.alarm();
		expect(fake.sockets).toHaveLength(1);
		expect(fake.alarms.at(-1)).toBe(START + CONNECTION_LIFETIME_MS);

		fake.clock.now = START + CONNECTION_LIFETIME_MS;
		await fake.session.alarm();
		expect(first.closed).toEqual({
			code: 4000,
			reason: "the connection reached its lifetime",
		});
		expect(fake.sockets).toHaveLength(2);
		const second = fake.sockets[1];
		expect(second.url).toBe(`${RESUME_URL}/?v=10&encoding=json`);
		expect(fake.alarms.at(-1)).toBe(fake.clock.now + WATCH_INTERVAL_MS);

		receive(second, { op: 10, d: { heartbeat_interval: HEARTBEAT_INTERVAL } });
		await settle();
		expect(second.sent).toEqual([
			{ op: 6, d: { token: TOKEN, session_id: "session-1", seq: 1 } },
		]);
	});

	it("つながりが生きていて若ければ、新しくはつながない", async () => {
		const fake = fakeGateway();
		await started(fake);

		fake.clock.now = START + WATCH_INTERVAL_MS;
		await fake.session.alarm();

		expect(fake.sockets).toHaveLength(1);
		expect(fake.alarms.at(-1)).toBe(START + 2 * WATCH_INTERVAL_MS);
	});

	it("ensureRunning の前には何もしない", async () => {
		const fake = fakeGateway();

		await fake.session.alarm();

		expect(fake.sockets).toHaveLength(0);
		expect(fake.alarms).toHaveLength(0);
	});

	it("Durable Object が作り直されても、保存したセッションを resume する", async () => {
		const fake = fakeGateway();
		await started(fake);
		const restarted = new DiscordGatewaySession({
			storage: {
				get: async <T>(key: string) => fake.values.get(key) as T | undefined,
				put: async <T>(key: string, value: T) => {
					fake.values.set(key, value);
				},
				delete: async (key: string) => fake.values.delete(key),
				setAlarm: async () => undefined,
			},
			token: TOKEN,
			guildId: GUILD,
			connect: async (url, handlers) => {
				const socket: FakeSocket = { url, handlers, sent: [], closed: null };
				fake.sockets.push(socket);
				return {
					send: (data) => {
						socket.sent.push(JSON.parse(data));
					},
					close: () => undefined,
				};
			},
			forward: async () => new Response(null),
		});

		await restarted.alarm();
		const socket = fake.sockets[1];
		receive(socket, { op: 10, d: { heartbeat_interval: HEARTBEAT_INTERVAL } });
		await settle();

		expect(socket.url).toBe(`${RESUME_URL}/?v=10&encoding=json`);
		expect(socket.sent[0]).toMatchObject({
			op: 6,
			d: { session_id: "session-1" },
		});
	});
});

describe("DiscordGatewaySession の切断", () => {
	it("heartbeat に ACK が来なければ閉じてつなぎ直す", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL / 2);
		vi.advanceTimersByTime(HEARTBEAT_INTERVAL);
		await settle();

		expect(first.closed?.code).toBe(4000);
		expect(fake.sockets).toHaveLength(2);
	});

	it("ACK が来ていれば heartbeat を続ける", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL / 2);
		receive(first, { op: 11 });
		vi.advanceTimersByTime(HEARTBEAT_INTERVAL);
		await settle();

		expect(first.closed).toBeNull();
		expect(first.sent.filter((payload) => payload.op === 1)).toHaveLength(2);
		expect(fake.sockets).toHaveLength(1);
	});

	it("Discord の RECONNECT では閉じて resume でつなぎ直す", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		receive(first, { op: 7, d: null });
		await settle();

		expect(first.closed?.code).toBe(4000);
		expect(fake.sockets).toHaveLength(2);
		expect(fake.sockets[1].url).toBe(`${RESUME_URL}/?v=10&encoding=json`);
	});

	it("resume できない INVALID_SESSION ではセッションを捨て、待ってから IDENTIFY し直す", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		receive(first, { op: 9, d: false });
		await settle();
		expect(fake.values.has("session")).toBe(false);
		expect(fake.sockets).toHaveLength(1);

		vi.advanceTimersByTime(5_000);
		await settle();
		const second = fake.sockets[1];
		expect(second.url).toBe(`${GATEWAY_URL}/?v=10&encoding=json`);
		receive(second, { op: 10, d: { heartbeat_interval: HEARTBEAT_INTERVAL } });
		await settle();
		expect(second.sent[0]).toMatchObject({ op: 2 });
	});

	it("向こうから切られれば、少し待ってつなぎ直す", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		first.handlers.onClose(1006, "");
		await settle();
		expect(fake.sockets).toHaveLength(1);

		vi.advanceTimersByTime(RECONNECT_DELAY_MS);
		await settle();
		expect(fake.sockets).toHaveLength(2);
	});

	it("resume URL への接続が続けて失敗すれば、セッションを捨てて Gateway の URL で IDENTIFY し直す", async () => {
		const fake = fakeGateway();
		const first = await started(fake);
		first.handlers.onClose(1006, "");
		await settle();

		for (let failure = 1; failure <= MAX_RESUME_FAILURES; failure++) {
			vi.advanceTimersByTime(RECONNECT_DELAY_MS);
			await settle();
			const socket = fake.sockets[failure];
			expect(socket.url).toBe(`${RESUME_URL}/?v=10&encoding=json`);
			socket.handlers.onClose(1006, "");
			await settle();
		}
		expect(fake.values.has("session")).toBe(false);

		vi.advanceTimersByTime(RECONNECT_DELAY_MS);
		await settle();
		const fresh = fake.sockets[MAX_RESUME_FAILURES + 1];
		expect(fresh.url).toBe(`${GATEWAY_URL}/?v=10&encoding=json`);
		receive(fresh, { op: 10, d: { heartbeat_interval: HEARTBEAT_INTERVAL } });
		await settle();
		expect(fresh.sent[0]).toMatchObject({ op: 2 });
	});

	it("resume URL への接続が一度 dispatch を受ければ、失敗の数え直しになる", async () => {
		const fake = fakeGateway();
		const first = await started(fake);
		first.handlers.onClose(1006, "");
		await settle();

		for (let round = 1; round <= MAX_RESUME_FAILURES; round++) {
			vi.advanceTimersByTime(RECONNECT_DELAY_MS);
			await settle();
			const socket = fake.sockets[round];
			expect(socket.url).toBe(`${RESUME_URL}/?v=10&encoding=json`);
			if (round === MAX_RESUME_FAILURES - 1) {
				receive(socket, { op: 0, s: 2, t: "RESUMED", d: {} });
				await settle();
			}
			socket.handlers.onClose(1006, "");
			await settle();
		}
		expect(fake.values.has("session")).toBe(true);
	});

	it("HELLO が来なければ、待つ時間を過ぎたら閉じてつなぎ直す", async () => {
		const fake = fakeGateway();
		await fake.session.ensureRunning(WEBHOOK);
		const first = fake.sockets[0];

		vi.advanceTimersByTime(HELLO_TIMEOUT_MS - 1);
		await settle();
		expect(first.closed).toBeNull();

		vi.advanceTimersByTime(1);
		await settle();
		expect(first.closed).toEqual({
			code: 4000,
			reason: "the Gateway sent no HELLO",
		});
		expect(fake.sockets).toHaveLength(2);

		const second = fake.sockets[1];
		receive(second, { op: 10, d: { heartbeat_interval: HEARTBEAT_INTERVAL } });
		await settle();
		vi.advanceTimersByTime(HELLO_TIMEOUT_MS);
		await settle();
		expect(second.closed).toBeNull();
		expect(second.sent[0]).toMatchObject({ op: 2 });
	});

	it("認証の失敗で切られれば、alarm でもつながず、ensureRunning でまたつなぐ", async () => {
		const fake = fakeGateway();
		const first = await started(fake);

		first.handlers.onClose(4004, "Authentication failed.");
		await settle();
		vi.advanceTimersByTime(RECONNECT_DELAY_MS);
		await settle();
		const alarms = fake.alarms.length;
		await fake.session.alarm();

		expect(fake.sockets).toHaveLength(1);
		expect(fake.alarms).toHaveLength(alarms);

		await fake.session.ensureRunning();
		expect(fake.sockets).toHaveLength(2);
		expect(fake.values.has("halted")).toBe(false);
	});
});

describe("DiscordGatewaySession の転送", () => {
	it("MESSAGE_CREATE を bot token 付きでアダプタの転送の形にして送り、自分の投稿は送らない", async () => {
		const fake = fakeGateway();
		const socket = await started(fake);

		receive(socket, {
			op: 0,
			s: 2,
			t: "GUILD_CREATE",
			d: {
				id: GUILD,
				channels: [{ id: "1300000000000000000", type: 0 }],
				threads: [
					{
						id: "1400000000000000000",
						type: 11,
						parent_id: "1300000000000000000",
					},
				],
			},
		});
		receive(socket, {
			op: 0,
			s: 3,
			t: "MESSAGE_CREATE",
			d: {
				id: "1500000000000000000",
				channel_id: "1400000000000000000",
				guild_id: GUILD,
				author: { id: "1700000000000000000", username: "taro" },
				content: `<@${BOT}> 状況は？`,
				mentions: [{ id: BOT }],
				attachments: [],
			},
		});
		receive(socket, {
			op: 0,
			s: 4,
			t: "MESSAGE_CREATE",
			d: {
				id: "1600000000000000000",
				channel_id: "1400000000000000000",
				guild_id: GUILD,
				author: { id: BOT },
				content: "返事",
			},
		});
		await settle();

		expect(fake.forwarded).toHaveLength(1);
		const [request] = fake.forwarded;
		expect(request.url).toBe(WEBHOOK);
		expect(request.method).toBe("POST");
		expect(request.headers.get(GATEWAY_TOKEN_HEADER)).toBe(TOKEN);
		expect(await request.json()).toEqual({
			type: "GATEWAY_MESSAGE_CREATE",
			timestamp: START,
			data: {
				id: "1500000000000000000",
				channel_id: "1400000000000000000",
				guild_id: GUILD,
				author: { id: "1700000000000000000", username: "taro" },
				content: `<@${BOT}> 状況は？`,
				mentions: [{ id: BOT }],
				attachments: [],
				is_mention: true,
				channel_type: 11,
				thread: {
					id: "1400000000000000000",
					parent_id: "1300000000000000000",
				},
			},
		});
		expect(fake.values.get("session")).toMatchObject({ seq: 4 });
		expect(fake.lookups).toEqual([]);
	});

	it("Gateway から知らされていないチャンネルは REST で一度だけ読む", async () => {
		const fake = fakeGateway();
		const socket = await started(fake);
		const message = {
			channel_id: "1900000000000000000",
			guild_id: GUILD,
			author: { id: "1700000000000000000" },
			content: "まだある？",
		};

		receive(socket, {
			op: 0,
			s: 2,
			t: "MESSAGE_CREATE",
			d: { ...message, id: "2000000000000000000" },
		});
		receive(socket, {
			op: 0,
			s: 3,
			t: "MESSAGE_CREATE",
			d: { ...message, id: "2100000000000000000" },
		});
		await settle();

		expect(fake.lookups).toEqual([
			"https://discord.com/api/v10/channels/1900000000000000000",
		]);
		expect(fake.forwarded).toHaveLength(2);
		const body = (await fake.forwarded[0].json()) as {
			data: Record<string, unknown>;
		};
		expect(body.data).toMatchObject({ channel_type: 0, is_mention: false });
		expect(body.data.thread).toBeUndefined();
	});

	const MENTION = {
		id: "2300000000000000000",
		channel_id: "1300000000000000000",
		guild_id: GUILD,
		author: { id: "1700000000000000000" },
		content: `<@${BOT}> 返事して`,
		mentions: [{ id: BOT }],
	};

	it("転送が済む前に落ちたメッセージは、起動し直したあとに1度だけ転送する", async () => {
		const before = fakeGateway(GUILD, {
			answer: () => new Promise<Response>(() => {}),
		});
		const socket = await started(before);
		receive(socket, { op: 0, s: 2, t: "MESSAGE_CREATE", d: MENTION });
		await settle();
		expect(before.forwarded).toHaveLength(1);
		expect(before.values.get("session")).toMatchObject({ seq: 2 });

		const after = fakeGateway(GUILD, { values: before.values });
		await after.session.alarm();
		await settle();
		await after.session.alarm();
		const resumed = after.sockets[0];
		receive(resumed, {
			op: 10,
			d: { heartbeat_interval: HEARTBEAT_INTERVAL },
		});
		await settle();

		expect(after.forwarded).toHaveLength(1);
		const body = (await after.forwarded[0].json()) as {
			data: { id: string; is_mention: boolean };
		};
		expect(body.data).toMatchObject({ id: MENTION.id, is_mention: true });
		expect(after.values.has("pendingMessages")).toBe(false);
		expect(resumed.sent[0]).toEqual({
			op: 6,
			d: { token: TOKEN, session_id: "session-1", seq: 2 },
		});
	});

	it("Worker が 5xx を返せば間隔を空けてやり直し、届いたらやめる", async () => {
		const statuses = [500, 500, 200];
		const fake = fakeGateway(GUILD, {
			answer: async () => new Response(null, { status: statuses.shift() }),
		});
		const socket = await started(fake);
		receive(socket, { op: 0, s: 2, t: "MESSAGE_CREATE", d: MENTION });
		await settle();
		expect(fake.forwarded).toHaveLength(1);

		vi.advanceTimersByTime(FORWARD_RETRY_DELAY_MS);
		await settle();
		expect(fake.forwarded).toHaveLength(2);

		vi.advanceTimersByTime(2 * FORWARD_RETRY_DELAY_MS);
		await settle();
		expect(fake.forwarded).toHaveLength(3);
		const body = (await fake.forwarded[2].json()) as { data: { id: string } };
		expect(body.data.id).toBe(MENTION.id);
		expect(fake.values.has("pendingMessages")).toBe(false);

		vi.advanceTimersByTime(60_000);
		await settle();
		expect(fake.forwarded).toHaveLength(3);
	});

	it("Worker が 4xx を返せばやり直さない", async () => {
		const fake = fakeGateway(GUILD, {
			answer: async () => new Response(null, { status: 401 }),
		});
		const socket = await started(fake);
		receive(socket, { op: 0, s: 2, t: "MESSAGE_CREATE", d: MENTION });
		await settle();
		vi.advanceTimersByTime(60_000);
		await settle();

		expect(fake.forwarded).toHaveLength(1);
		expect(fake.values.has("pendingMessages")).toBe(false);
	});

	describe("DISCORD_GUILD_ID による絞り込み", () => {
		const OTHER_GUILD = "2200000000000000000";

		async function forwardedIds(
			guildId: string,
			guilds: (string | undefined)[],
		): Promise<string[]> {
			const fake = fakeGateway(guildId);
			const socket = await started(fake);
			guilds.forEach((guild, index) => {
				receive(socket, {
					op: 0,
					s: index + 2,
					t: "MESSAGE_CREATE",
					d: {
						id: `${index}`,
						channel_id: "1300000000000000000",
						...(guild === undefined ? {} : { guild_id: guild }),
						author: { id: "1700000000000000000" },
						content: `<@${BOT}> こんにちは`,
						mentions: [{ id: BOT }],
					},
				});
			});
			await settle();
			return Promise.all(
				fake.forwarded.map(
					async (request) =>
						((await request.json()) as { data: { id: string } }).data.id,
				),
			);
		}

		it("別の guild のメッセージは転送せず、guild ID をログに残す", async () => {
			expect(await forwardedIds(GUILD, [OTHER_GUILD])).toEqual([]);
			expect(console.warn).toHaveBeenCalledWith(
				expect.stringContaining(OTHER_GUILD),
			);
		});

		it("設定の guild のメッセージは転送する", async () => {
			expect(await forwardedIds(GUILD, [GUILD])).toEqual(["0"]);
		});

		it("DM は guild に関わらず転送する", async () => {
			expect(await forwardedIds(GUILD, [undefined])).toEqual(["0"]);
			expect(await forwardedIds("", [undefined])).toEqual(["0"]);
		});

		it("DISCORD_GUILD_ID が空なら guild のメッセージはすべて転送しない", async () => {
			expect(await forwardedIds(" ", [GUILD, OTHER_GUILD])).toEqual([]);
		});
	});
});

describe("forwardedMessage", () => {
	it("DM のメッセージはスレッドなしで、チャンネルの種類だけを添える", () => {
		expect(
			forwardedMessage(
				{
					id: "1",
					channel_id: "2",
					author: { id: "3" },
					mentions: [],
				},
				{ botUserId: BOT, channel: { type: 1, parentId: null } },
			),
		).toEqual({
			id: "1",
			channel_id: "2",
			author: { id: "3" },
			mentions: [],
			is_mention: false,
			channel_type: 1,
		});
	});

	it("READY の前は bot を知らないので、メンションとはみなさない", () => {
		expect(
			forwardedMessage(
				{ id: "1", channel_id: "2", mentions: [{ id: BOT }] },
				{ botUserId: null, channel: null },
			).is_mention,
		).toBe(false);
	});
});
