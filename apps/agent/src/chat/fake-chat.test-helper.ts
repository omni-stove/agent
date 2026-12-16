import type { QuestionActionEvent } from "../questions/actions";
import { GATEWAY_TOKEN_HEADER } from "./discord-signature";
import {
	type SlackMessage,
	type SlackOutbound,
	type SlackReaction,
	takeOff,
} from "./fake-slack.test-helper";
import type {
	ChatIngress,
	ChatMessage,
	ChatThread,
	ThreadPoster,
} from "./ingress";

/** The agent's own Teams ID (the bot's `28:` ID) in the fake tenant. */
export const TEAMS_BOT_ID = "28:agent-bot";

/** The agent's own Discord user ID (its application's bot user) in the fake server. */
export const DISCORD_BOT_ID = "1100000000000000000";

/**
 * Encodes one part of a Teams thread ID as the Chat SDK's Teams adapter does: `teams:<part>:<part>`, base64url, as
 * the conversation ID and the service URL contain colons.
 */
export function teamsPart(value: string): string {
	return Buffer.from(value, "utf8").toString("base64url");
}

/**
 * What the fakes of {@link fakeTeamsChat} and {@link fakeDiscordChat} share: the record of what the agent did, the
 * thread handles and the poster the ingress uses, and the handlers run in the background like the Chat SDK does.
 *
 * Neither Teams nor Discord can show a message to one user alone in a thread, so `postEphemeral` resolves to `null`
 * as the SDK does with `fallbackToDM: false`, and the ingress falls back to a DM, recorded as a post to `dmThread`.
 */
function fakeChat(options: {
	platform: "teams" | "discord";
	nextMessageId: (sequence: number) => string;
	dmThread: (userId: string) => string;
}) {
	const outbound: SlackOutbound[] = [];
	const reactions: SlackReaction[] = [];
	const subscribed = new Set<string>();
	const pending = new Set<Promise<void>>();
	const failures: unknown[] = [];
	let sequence = 0;
	let ingress: ChatIngress | null = null;

	const post = async (threadId: string, message: SlackMessage) => {
		sequence += 1;
		const messageId = options.nextMessageId(sequence);
		outbound.push({ kind: "post", threadId, messageId, message });
		return { id: messageId };
	};
	const edit = async (
		threadId: string,
		messageId: string,
		message: SlackMessage,
	) => {
		outbound.push({ kind: "edit", threadId, messageId, message });
	};
	const poster: ThreadPoster = {
		postMessage: post,
		editMessage: edit,
		async openDM(userId) {
			return options.dmThread(userId);
		},
	};

	const thread = (threadId: string): ChatThread => ({
		id: threadId,
		post: (message) => post(threadId, message),
		async postEphemeral() {
			return null;
		},
		subscribe: async () => {
			subscribed.add(threadId);
		},
		unsubscribe: async () => {
			subscribed.delete(threadId);
		},
		adapter: {
			async addReaction(reactedThread, messageId, emoji) {
				reactions.push({ threadId: reactedThread, messageId, emoji });
			},
			async removeReaction(reactedThread, messageId, emoji) {
				takeOff(reactions, { threadId: reactedThread, messageId, emoji });
			},
		},
	});

	const background = (task: Promise<void>) => {
		const tracked: Promise<void> = task
			.catch((error: unknown) => {
				failures.push(error);
			})
			.finally(() => pending.delete(tracked));
		pending.add(tracked);
	};

	const connected = (): ChatIngress => {
		if (ingress === null) {
			throw new Error(
				`connect the fake ${options.platform} to a ChatIngress first`,
			);
		}
		return ingress;
	};

	/** Hands a post to the ingress as the SDK does: a mention starts a thread, later posts reach subscribed ones. */
	const receive = (threadId: string, message: ChatMessage) => {
		if (message.author.isMe === true) {
			return;
		}
		if (subscribed.has(threadId)) {
			background(connected().message(thread(threadId), message));
		} else if (message.isMention === true) {
			background(connected().mention(thread(threadId), message));
		}
	};

	/** Hands a button press on the card `messageId` in `threadId` to the ingress. */
	const press = (input: {
		threadId: string;
		messageId: string;
		userId: string;
		actionId: string;
		value?: string;
	}) => {
		const event: QuestionActionEvent = {
			actionId: input.actionId,
			value: input.value,
			user: { userId: input.userId },
			threadId: input.threadId,
			messageId: input.messageId,
			adapter: { name: options.platform, editMessage: edit },
			thread: {
				async post(message) {
					outbound.push({
						kind: "post",
						threadId: input.threadId,
						messageId: "",
						message,
					});
				},
				async postEphemeral(user, message) {
					outbound.push({
						kind: "ephemeral",
						threadId: input.threadId,
						messageId: "",
						user,
						message,
					});
				},
			},
		};
		background(connected().action(event));
	};

	/** Waits for every handler started so far (and any they started), and rethrows the first failure. */
	async function settled(): Promise<void> {
		while (pending.size > 0) {
			await Promise.all([...pending]);
		}
		const [failure] = failures.splice(0);
		if (failure !== undefined) {
			throw failure;
		}
	}

	return {
		receive,
		press,
		settled,
		poster,
		outbound,
		reactions,
		subscribed,
		connect(target: ChatIngress) {
			ingress = target;
		},
	};
}

/** A Bot Framework activity as the fake Teams adapter reads it; only the fields it reads are typed. */
export interface TeamsActivity {
	type: "message";
	id: string;
	/** `id` is `19:…@thread.tacv2;messageid=<root>` for a post in a channel thread. */
	conversation: { id: string; tenantId: string };
	serviceUrl: string;
	from: { id: string };
	text?: string;
	entities?: { type: string; mentioned?: { id: string } }[];
	/** The card a submit came from. */
	replyToId?: string;
	/** What an `Action.Submit` of an agent card sends: the button's ID and value. */
	value?: { actionId: string; value?: string };
}

/**
 * A stand-in for Teams and the Chat SDK with its Teams adapter, in front of a {@link ChatIngress}.
 *
 * `fetch` takes an activity as the adapter would after checking its JWT (the Worker's routes have checked that it
 * carries one): a message that mentions {@link TEAMS_BOT_ID} reaches `mention`, a later message in that thread
 * `message`, and a card's submit (`value` with the button's `actionId`) `action`. It answers at once and runs the
 * handler in the background; await `settled` before looking at the results. Thread IDs are the adapter's
 * (`teams:<base64url conversation ID>:<base64url service URL>`); posted message IDs are numbers, as Teams' are.
 */
export function fakeTeamsChat(serviceUrl: string) {
	const chat = fakeChat({
		platform: "teams",
		nextMessageId: (sequence) => String(1700000100000 + sequence),
		dmThread: (userId) =>
			`teams:${teamsPart(`a:dm-${userId}`)}:${teamsPart(serviceUrl)}`,
	});
	async function fetch(request: Request): Promise<Response> {
		const activity = (await request.json()) as TeamsActivity;
		const threadId = `teams:${teamsPart(activity.conversation.id)}:${teamsPart(activity.serviceUrl)}`;
		if (activity.value !== undefined) {
			chat.press({
				threadId,
				messageId: activity.replyToId ?? "",
				userId: activity.from.id,
				actionId: activity.value.actionId,
				value: activity.value.value,
			});
		} else {
			chat.receive(threadId, {
				id: activity.id,
				text: activity.text ?? "",
				isMention: (activity.entities ?? []).some(
					(entity) =>
						entity.type === "mention" && entity.mentioned?.id === TEAMS_BOT_ID,
				),
				author: {
					userId: activity.from.id,
					isMe: activity.from.id === TEAMS_BOT_ID,
				},
			});
		}
		return new Response(null, { status: 200 });
	}
	return { ...chat, fetch };
}

/** A message the Gateway forwarded (`GATEWAY_MESSAGE_CREATE`), as the fake Discord adapter reads it. */
export interface DiscordForwarded {
	type: "GATEWAY_MESSAGE_CREATE";
	data: {
		id: string;
		channel_id: string;
		guild_id: string;
		author: { id: string };
		content: string;
		is_mention: boolean;
		thread?: { id: string; parent_id: string };
	};
}

/** An interaction Discord sends to the Worker, as the fake Discord adapter reads it. */
export interface DiscordInteraction {
	/** 1 is Discord's PING, 3 a component (a button). */
	type: 1 | 3;
	guild_id?: string;
	/** The channel the card is in: the thread, whose `parent_id` is the channel it was started in. */
	channel?: { id: string; parent_id: string };
	member?: { user: { id: string } };
	message?: { id: string };
	/** `custom_id` carries the button's ID and value as JSON `{"a": actionId, "v": value}`. */
	data?: { custom_id: string };
}

/**
 * A stand-in for Discord and the Chat SDK with its Discord adapter, in front of a {@link ChatIngress}.
 *
 * `fetch` takes what reaches `/webhooks/discord` after the Worker's check: a post forwarded from the Gateway
 * (carrying {@link GATEWAY_TOKEN_HEADER}) that mentions the bot starts a thread from that post, reaching `mention`
 * under `discord:<guild>:<channel>:<post>`, and a later post in that thread reaches `message`; an interaction is a
 * PING, answered with a PONG, or a button, reaching `action` and answered with DEFERRED_UPDATE_MESSAGE (type 6), as
 * the card is edited afterwards. Handlers run in the background; await `settled` before looking at the results.
 * Posted message IDs are snowflakes, as Discord's are.
 */
export function fakeDiscordChat() {
	const chat = fakeChat({
		platform: "discord",
		nextMessageId: (sequence) =>
			String(1600000000000000000n + BigInt(sequence)),
		dmThread: (userId) => `discord:@me:9${userId.slice(1)}`,
	});
	async function fetch(request: Request): Promise<Response> {
		if (request.headers.has(GATEWAY_TOKEN_HEADER)) {
			const { data } = (await request.json()) as DiscordForwarded;
			const threadId =
				data.thread === undefined
					? `discord:${data.guild_id}:${data.channel_id}:${data.id}`
					: `discord:${data.guild_id}:${data.thread.parent_id}:${data.thread.id}`;
			chat.receive(threadId, {
				id: data.id,
				text: data.content,
				isMention: data.is_mention,
				author: {
					userId: data.author.id,
					isMe: data.author.id === DISCORD_BOT_ID,
				},
			});
			return new Response(null, { status: 200 });
		}
		const interaction = (await request.json()) as DiscordInteraction;
		if (interaction.type === 1) {
			return Response.json({ type: 1 });
		}
		const { a: actionId, v: value } = JSON.parse(
			interaction.data?.custom_id ?? "{}",
		) as { a: string; v?: string };
		chat.press({
			threadId: `discord:${interaction.guild_id}:${interaction.channel?.parent_id}:${interaction.channel?.id}`,
			messageId: interaction.message?.id ?? "",
			userId: interaction.member?.user.id ?? "",
			actionId,
			value,
		});
		return Response.json({ type: 6 });
	}
	return { ...chat, fetch };
}
