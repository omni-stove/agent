import { createSlackAdapter } from "@chat-adapter/slack";
import { Agent } from "agents";
import { createChatSdkState } from "agents/chat-sdk";
import { Chat } from "chat";
import { ChatIngress, type ThreadHandle } from "../chat/ingress";
import type { ConversationTurn } from "../conversation/conversation";
import type { PlannerWebhook } from "../planner/types";
import type { QuestionActionPayload } from "../questions/card";
import type { AnswerOutcome } from "../questions/desk";
import { type AgentStatus, agentStatus } from "../status";
import type { ChatUser, Env } from "../types";
import { ThreadAgent } from "./thread";
import type { ThreadPost, ThreadReply } from "./thread-session";

/** How long the Chat SDK waits for a pause in a user's posts before answering them together. */
const BURST_DEBOUNCE_MS = 1500;

/** The name the bot goes by in the Chat SDK. */
const BOT_USER_NAME = "agent";

/**
 * Builds the Chat SDK `Chat` with the Slack adapter, its state in `ChatSdkStateAgent` sub-agents, and the
 * handlers that route events to `ingress`.
 *
 * Call it inside a request or RPC call of the ingress Agent, where `createChatSdkState()` finds the Agent.
 *
 * @returns The `Chat`, and the adapter that posts outside of a webhook.
 */
function createBot(env: Env, ingress: ChatIngress) {
	const slack = createSlackAdapter({
		botToken: env.SLACK_BOT_TOKEN,
		signingSecret: env.SLACK_SIGNING_SECRET,
	});
	const chat = new Chat({
		userName: BOT_USER_NAME,
		adapters: { slack },
		state: createChatSdkState(),
		concurrency: { strategy: "burst", debounceMs: BURST_DEBOUNCE_MS },
	});
	chat.onNewMention((thread, message, context?: unknown) =>
		ingress.mention(thread, message, context),
	);
	chat.onSubscribedMessage((thread, message, context?: unknown) =>
		ingress.message(thread, message, context),
	);
	chat.onAction(async (event) => {
		// The SDK has no thread for a press outside of one (e.g. a message in a DM-less surface); there is nowhere to answer.
		const { thread } = event;
		if (thread === null) {
			return;
		}
		await ingress.action({ ...event, thread });
	});
	return { chat, slack };
}

type Bot = ReturnType<typeof createBot>;

/**
 * The single Agent (instance name `default`, binding `INGRESS`) that receives chat webhooks and planner results.
 *
 * It owns the Chat SDK `Chat` with the Slack adapter; the SDK keeps its subscriptions, locks and deduplication in
 * `ChatSdkStateAgent` sub-agents (`createChatSdkState()`). Each thread's state lives in a `ThreadAgent` sub-agent
 * named by the thread ID. What is done with events is in {@link ChatIngress}.
 *
 * Reached from the Worker entry: `fetch` with a Slack request already verified there, `receivePlannerResult`
 * from the planner webhook, `status` for `GET /`.
 */
export class IngressAgent extends Agent<Env> {
	#bot: Bot | undefined;
	#ingress: ChatIngress | undefined;

	/**
	 * Passes a Slack request (Events API or Interactivity) to the Chat SDK. The SDK answers at once and runs the
	 * handlers in the background, as Slack expects an answer within 3 seconds.
	 */
	async onRequest(request: Request): Promise<Response> {
		const { chat } = this.#chatBot();
		return chat.webhooks.slack(request, {
			waitUntil: (task: Promise<unknown>) => this.ctx.waitUntil(task),
		});
	}

	/** Hands a planner result to the thread `threadId` and posts what comes of it there. */
	async receivePlannerResult(
		threadId: string,
		webhook: PlannerWebhook,
	): Promise<void> {
		await this.#chatIngress().deliverPlannerResult(threadId, webhook);
	}

	/** Returns whether the agent is ready to take requests. */
	async status(): Promise<AgentStatus> {
		return agentStatus(this.name, this.env);
	}

	#chatBot(): Bot {
		this.#bot ??= createBot(this.env, this.#chatIngress());
		return this.#bot;
	}

	#chatIngress(): ChatIngress {
		this.#ingress ??= new ChatIngress({
			threads: (threadId) => this.#thread(threadId),
			poster: async () => {
				const { chat, slack } = this.#chatBot();
				// Webhooks set the adapter up on their own, but a planner result is posted outside of one.
				await chat.initialize();
				return slack;
			},
		});
		return this.#ingress;
	}

	async #thread(threadId: string): Promise<ThreadHandle> {
		const thread = await this.subAgent(ThreadAgent, threadId);
		// The stub's methods are typed through RPC serialization; the values are the plain data they return.
		return {
			converse: (turn: ConversationTurn) =>
				thread.converse(turn) as Promise<ThreadReply>,
			rememberCard: (requestId: number, messageId: string) =>
				thread.rememberCard(requestId, messageId) as Promise<void>,
			pressQuestionButton: (payload: QuestionActionPayload, user: ChatUser) =>
				thread.pressQuestionButton(payload, user) as Promise<AnswerOutcome>,
			receivePlannerResult: (webhook: PlannerWebhook) =>
				thread.receivePlannerResult(webhook) as Promise<ThreadPost[]>,
		};
	}
}
