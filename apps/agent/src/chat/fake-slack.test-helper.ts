import type { CardElement } from "chat";
import type { QuestionActionEvent } from "../questions/actions";
import type {
	ChatIngress,
	ChatMessage,
	ChatThread,
	ThreadPoster,
} from "./ingress";

/** The agent's own Slack user ID in the fake workspace. */
export const BOT_USER_ID = "U0AGENT";

/** A message as the fake Slack received it from the agent. */
export type SlackMessage = { markdown: string } | CardElement | string;

/** One thing the agent did to Slack. */
export interface SlackOutbound {
	kind: "post" | "edit" | "ephemeral";
	threadId: string;
	/** The posted or edited message's ts; empty for an ephemeral message. */
	messageId: string;
	/** Who an ephemeral message was shown to. */
	user?: string;
	message: SlackMessage;
}

/** A reaction the agent put on a post and has not taken off: `emoji` is the Chat SDK emoji name. */
export interface SlackReaction {
	threadId: string;
	messageId: string;
	emoji: string;
}

/** Removes `reaction` from `reactions`, as the platform takes a reaction off; one not on the post is left alone. */
export function takeOff(
	reactions: SlackReaction[],
	reaction: SlackReaction,
): void {
	const index = reactions.findIndex(
		(each) =>
			each.threadId === reaction.threadId &&
			each.messageId === reaction.messageId &&
			each.emoji === reaction.emoji,
	);
	if (index !== -1) {
		reactions.splice(index, 1);
	}
}

/** Returns whether a message the agent sent is a card rather than text. */
export function isCard(message: SlackMessage): message is CardElement {
	return typeof message === "object" && !("markdown" in message);
}

/**
 * A stand-in for Slack and the Chat SDK with its Slack adapter, in front of a {@link ChatIngress}.
 *
 * `fetch` takes a Slack request as the adapter would after its own signature check (the Worker's routes have
 * already checked it): `url_verification` gets its challenge back; an `app_mention` reaches `mention`, and a
 * `message` in a subscribed thread reaches `message`; a `block_actions` payload (form-encoded, as Interactivity
 * sends it) reaches `action` once per action. Like the SDK, it answers at once and runs the handler in the
 * background; await {@link settled} before looking at the results.
 *
 * Everything the agent posts, edits or shows ephemerally is kept in `outbound`, the reactions it puts on posts in
 * `reactions`, and `poster` is what the ingress posts planner results and redraws cards with.
 */
export function fakeSlackChat() {
	const outbound: SlackOutbound[] = [];
	const reactions: SlackReaction[] = [];
	const subscribed = new Set<string>();
	const pending = new Set<Promise<void>>();
	const failures: unknown[] = [];
	let sequence = 0;
	let ingress: ChatIngress | null = null;

	const post = async (threadId: string, message: SlackMessage) => {
		sequence += 1;
		const messageId = `1700000100.${String(sequence).padStart(6, "0")}`;
		outbound.push({ kind: "post", threadId, messageId, message });
		return { id: messageId };
	};
	/**
	 * How the fake answers messages for one user: `ephemeral` shows them (`shown`), cannot (`unsupported`, the
	 * SDK's `null`) or throws (`fails`); `dm` opens DMs (`works`) or throws (`fails`).
	 */
	const privacy = {
		ephemeral: "shown" as "shown" | "unsupported" | "fails",
		dm: "works" as "works" | "fails",
	};
	const poster: ThreadPoster = {
		postMessage: post,
		async editMessage(threadId, messageId, message) {
			outbound.push({ kind: "edit", threadId, messageId, message });
		},
		async openDM(userId) {
			if (privacy.dm === "fails") {
				throw new Error("cannot_dm_bot");
			}
			return `slack:D${userId}:`;
		},
	};

	const thread = (threadId: string): ChatThread => ({
		id: threadId,
		post: (message) => post(threadId, message),
		async postEphemeral(user, message) {
			if (privacy.ephemeral === "fails") {
				throw new Error("user_not_in_channel");
			}
			if (privacy.ephemeral === "unsupported") {
				return null;
			}
			outbound.push({
				kind: "ephemeral",
				threadId,
				messageId: "",
				user,
				message,
			});
			return { id: "", threadId, usedFallback: false };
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
			throw new Error("connect the fake Slack to a ChatIngress first");
		}
		return ingress;
	};

	async function fetch(request: Request): Promise<Response> {
		const raw = await request.text();
		const contentType = request.headers.get("Content-Type") ?? "";
		if (contentType.startsWith("application/x-www-form-urlencoded")) {
			const payload = JSON.parse(
				new URLSearchParams(raw).get("payload") ?? "null",
			) as BlockActions | null;
			if (payload?.type === "block_actions") {
				const threadId = `slack:${payload.channel.id}:${payload.message.thread_ts ?? payload.message.ts}`;
				for (const action of payload.actions) {
					background(
						connected().action(
							actionEvent(threadId, payload, action, outbound),
						),
					);
				}
			}
			return new Response(null, { status: 200 });
		}
		const body = JSON.parse(raw) as SlackEnvelope;
		if (body.type === "url_verification") {
			return Response.json({ challenge: body.challenge });
		}
		if (body.type === "event_callback") {
			const { event } = body;
			const threadId = `slack:${event.channel}:${event.thread_ts ?? event.ts}`;
			const message: ChatMessage = {
				id: event.ts,
				text: event.text,
				isMention: event.text.includes(`<@${BOT_USER_ID}>`),
				author: { userId: event.user, isMe: event.user === BOT_USER_ID },
				raw: event,
			};
			if (event.type === "app_mention") {
				background(connected().mention(thread(threadId), message));
			} else if (event.type === "message" && subscribed.has(threadId)) {
				background(connected().message(thread(threadId), message));
			}
		}
		return new Response(null, { status: 200 });
	}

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
		fetch,
		settled,
		poster,
		outbound,
		reactions,
		subscribed,
		privacy,
		/** Routes Slack's events to `target` from now on. */
		connect(target: ChatIngress) {
			ingress = target;
		},
	};
}

interface SlackEvent {
	type: "app_mention" | "message";
	user: string;
	text: string;
	channel: string;
	ts: string;
	thread_ts?: string;
	/** Slack puts it only on the events of posts that mention the app. */
	action_token?: string;
}

type SlackEnvelope =
	| { type: "url_verification"; challenge: string }
	| { type: "event_callback"; event: SlackEvent };

interface BlockActions {
	type: "block_actions";
	user: { id: string };
	channel: { id: string };
	message: { ts: string; thread_ts?: string };
	actions: { action_id: string; value?: string }[];
}

function actionEvent(
	threadId: string,
	payload: BlockActions,
	action: BlockActions["actions"][number],
	outbound: SlackOutbound[],
): QuestionActionEvent {
	return {
		actionId: action.action_id,
		value: action.value,
		user: { userId: payload.user.id },
		threadId,
		messageId: payload.message.ts,
		adapter: {
			name: "slack",
			async editMessage(editedThread, messageId, message) {
				outbound.push({
					kind: "edit",
					threadId: editedThread,
					messageId,
					message,
				});
			},
		},
		thread: {
			async post(message) {
				outbound.push({ kind: "post", threadId, messageId: "", message });
			},
			async postEphemeral(user, message) {
				outbound.push({
					kind: "ephemeral",
					threadId,
					messageId: "",
					user,
					message,
				});
			},
		},
	};
}
