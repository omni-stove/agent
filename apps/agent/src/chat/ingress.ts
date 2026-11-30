import type { CardElement } from "chat";
import type {
	CardRedraw,
	ThreadPost,
	ThreadReply,
} from "../agents/thread-session";
import type { ChatChannel } from "../channels/resolver";
import type { ConversationTurn } from "../conversation/conversation";
import type { PlannerWebhook } from "../planner/types";
import {
	handleQuestionAction,
	type QuestionActionEvent,
} from "../questions/actions";
import { type QuestionActionPayload, questionCard } from "../questions/card";
import type { AnswerOutcome } from "../questions/desk";
import type { ChatUser, Platform } from "../types";
import { parsePlatform } from "../users/registry";

/** Posted when a turn could not be handled at all (the thread's state or the user registry failed). */
export const TURN_FAILED_REPLY =
	"処理中にエラーが起きました。しばらくしてからもう一度お願いします";

/** The part of a thread's Agent (`ThreadAgent`, a sub-agent of the ingress) that {@link ChatIngress} calls. */
export interface ThreadHandle {
	converse(turn: ConversationTurn): Promise<ThreadReply>;
	rememberCard(requestId: number, messageId: string): void | Promise<void>;
	pressQuestionButton(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome>;
	receivePlannerResult(webhook: PlannerWebhook): Promise<ThreadPost[]>;
}

/** The part of the Chat SDK's `Thread` that {@link ChatIngress} uses. The SDK's thread satisfies it. */
export interface ChatThread {
	/** The Chat SDK thread ID (Slack: `slack:<channel>:<thread_ts>`). */
	readonly id: string;
	post(message: { markdown: string }): Promise<unknown>;
	subscribe(): Promise<unknown>;
}

/** The part of the Chat SDK's `Message` that {@link ChatIngress} uses. The SDK's message satisfies it. */
export interface ChatMessage {
	text: string;
	author: { userId: string; isMe?: unknown };
}

/** Posts to and edits a thread outside of a chat event: the Chat SDK adapter's `postMessage` and `editMessage`. */
export interface ThreadPoster {
	postMessage(
		threadId: string,
		message: { markdown: string } | CardElement,
	): Promise<{ id: string }>;
	editMessage(
		threadId: string,
		messageId: string,
		message: CardElement,
	): Promise<unknown>;
}

/**
 * The ingress Agent's handling of chat events and planner results, kept free of the Agents runtime so that it
 * runs under Node in tests.
 *
 * - A mention subscribes the thread and is answered as a turn; later posts in a subscribed thread are turns too.
 *   Posts the Chat SDK gathered into one burst are answered together, one turn per run of posts by one author.
 *   When a turn answered a question in words, the question card is redrawn with the answer.
 * - A question card's button goes to the thread's `pressQuestionButton` (no model involved); other buttons are
 *   ignored.
 * - A planner result goes to the thread's `receivePlannerResult`, and what it returns is posted to the thread;
 *   a posted question card is remembered by the thread so that later answers in words can redraw it.
 *
 * @param deps `threads` returns the Agent of a thread by its Chat SDK thread ID; `poster` the adapter that
 *   posts planner results and redraws cards (called only when needed, so the Chat SDK is set up lazily).
 */
export class ChatIngress {
	readonly #threads: (threadId: string) => Promise<ThreadHandle>;
	readonly #poster: () => ThreadPoster | Promise<ThreadPoster>;

	constructor(deps: {
		threads: (threadId: string) => Promise<ThreadHandle>;
		poster: () => ThreadPoster | Promise<ThreadPoster>;
	}) {
		this.#threads = deps.threads;
		this.#poster = deps.poster;
	}

	/**
	 * Handles a mention of the agent (`onNewMention`): subscribes the thread so that its later posts reach
	 * {@link message}, then answers the post.
	 *
	 * @param context The Chat SDK's handler context; posts it holds as skipped by a burst are answered too.
	 */
	async mention(
		thread: ChatThread,
		message: ChatMessage,
		context?: unknown,
	): Promise<void> {
		await thread.subscribe();
		await this.#answer(thread, message, context, true);
	}

	/** Handles a post in a subscribed thread (`onSubscribedMessage`); see {@link mention} for `context`. */
	async message(
		thread: ChatThread,
		message: ChatMessage,
		context?: unknown,
	): Promise<void> {
		await this.#answer(thread, message, context, false);
	}

	/** Handles a button press (`onAction`). */
	async action(event: QuestionActionEvent): Promise<void> {
		const handled = await handleQuestionAction(event, async (payload, user) =>
			(await this.#threads(event.threadId)).pressQuestionButton(payload, user),
		);
		if (!handled) {
			console.info(
				`action ${event.actionId} is not a question card's; ignored`,
			);
		}
	}

	/**
	 * Hands a planner result to the thread `threadId` and posts what it returns, in order.
	 *
	 * @throws If the thread or the chat platform fails; the planner webhook then answers 500.
	 */
	async deliverPlannerResult(
		threadId: string,
		webhook: PlannerWebhook,
	): Promise<void> {
		const thread = await this.#threads(threadId);
		const posts = await thread.receivePlannerResult(webhook);
		if (posts.length === 0) {
			return;
		}
		const poster = await this.#poster();
		for (const post of posts) {
			if (post.kind === "markdown") {
				await poster.postMessage(threadId, { markdown: post.text });
				continue;
			}
			const sent = await poster.postMessage(
				threadId,
				questionCard(post.request, post.questions),
			);
			await thread.rememberCard(post.request.id, sent.id);
		}
	}

	async #answer(
		thread: ChatThread,
		message: ChatMessage,
		context: unknown,
		mentioned: boolean,
	): Promise<void> {
		const location = parseThreadId(thread.id);
		if (location === null) {
			console.warn(`thread ${thread.id} is not on a known platform; ignored`);
			return;
		}
		const posts = [...skippedMessages(context), message].filter(
			(post) => post.author.isMe !== true,
		);
		const handle = await this.#threads(thread.id);
		for (const run of authorRuns(posts)) {
			const turn: ConversationTurn = {
				threadId: thread.id,
				threadUrl: location.url,
				channel: location.channel,
				user: { platform: location.channel.platform, userId: run.userId },
				posts: run.texts.map((text) =>
					mentioned ? stripLeadingMention(text) : text,
				),
			};
			let reply: ThreadReply;
			try {
				reply = await handle.converse(turn);
			} catch (error) {
				console.error(`turn in ${thread.id} failed`, error);
				reply = { text: TURN_FAILED_REPLY, toolCalls: [], card: null };
			}
			if (reply.text !== null) {
				await thread.post({ markdown: reply.text });
			}
			if (reply.card !== null) {
				await this.#redraw(thread.id, reply.card);
			}
		}
	}

	// The answer is already recorded and the reply posted, so a card that cannot be edited (deleted, or too old
	// for the platform) only leaves it stale; failing the turn would hide that the answer went through.
	async #redraw(threadId: string, card: CardRedraw): Promise<void> {
		try {
			const poster = await this.#poster();
			await poster.editMessage(
				threadId,
				card.messageId,
				questionCard(card.request, card.questions),
			);
		} catch (error) {
			console.warn(
				`could not redraw the question card ${card.messageId} in ${threadId}`,
				error,
			);
		}
	}
}

/** Where a Chat SDK thread is: its channel and a link to it. */
export interface ThreadLocation {
	channel: ChatChannel;
	/** A permalink to the thread's first post. */
	url: string;
}

/**
 * Reads a Chat SDK thread ID (`<platform>:<channel>:<thread>`; Slack: `slack:C0123:1700000000.000100`).
 *
 * The Slack link goes through slack.com/archives, which opens the thread in the viewer's own workspace, because
 * the workspace's domain is not part of the ID.
 *
 * @returns The thread's channel and link, or `null` if the ID is not on a known platform.
 */
export function parseThreadId(threadId: string): ThreadLocation | null {
	const [platformName, channelId, threadTs] = threadId.split(":");
	const platform: Platform | null =
		platformName === undefined ? null : parsePlatform(platformName);
	if (platform === null || !channelId || !threadTs) {
		return null;
	}
	switch (platform) {
		case "slack":
			return {
				channel: { platform, channelId },
				url: `https://slack.com/archives/${encodeURIComponent(channelId)}/p${threadTs.replace(".", "")}`,
			};
	}
}

/**
 * Removes the mention a post starts with (`<@U0123>` as Slack sends it, or `@name`), which addresses the agent.
 * Mentions later in the post are kept: they name other users, e.g. one to register.
 */
export function stripLeadingMention(text: string): string {
	return text.replace(/^\s*(?:<@[^>\s]+>|@[^\s]+)\s*/, "");
}

/**
 * Returns the posts a burst skipped before the one handed to the handler, oldest first: the Chat SDK passes them
 * as `context.skipped`. Anything else is read as no skipped posts.
 */
function skippedMessages(context: unknown): ChatMessage[] {
	const holder = context as { skipped?: unknown } | null | undefined;
	const skipped = holder?.skipped;
	return Array.isArray(skipped) ? skipped.filter(isChatMessage) : [];
}

function isChatMessage(value: unknown): value is ChatMessage {
	const message = value as Partial<ChatMessage> | null;
	return (
		typeof message?.text === "string" &&
		typeof message.author?.userId === "string"
	);
}

/** Splits posts into runs of consecutive posts by the same author, keeping their order. */
function authorRuns(
	posts: readonly ChatMessage[],
): { userId: string; texts: string[] }[] {
	const runs: { userId: string; texts: string[] }[] = [];
	for (const post of posts) {
		const last = runs.at(-1);
		if (last?.userId === post.author.userId) {
			last.texts.push(post.text);
		} else {
			runs.push({ userId: post.author.userId, texts: [post.text] });
		}
	}
	return runs;
}
