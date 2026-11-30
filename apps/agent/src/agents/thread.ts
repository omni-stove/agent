import { Agent } from "agents";
import type { ConversationTurn } from "../conversation/conversation";
import type { PlannerWebhook } from "../planner/types";
import type { QuestionActionPayload } from "../questions/card";
import type { AnswerOutcome } from "../questions/desk";
import type { ChatUser, Env } from "../types";
import { migrateThreadSchema, type SqlRun } from "./thread-schema";
import {
	type ThreadPost,
	type ThreadReply,
	ThreadSession,
} from "./thread-session";

/**
 * The Agent that holds one chat thread's state: its requests and the planner's questions with their answers
 * (see {@link migrateThreadSchema} for the tables).
 *
 * It runs as a sub-agent of `IngressAgent`, named by the Chat SDK thread ID, and is reached only through it; it
 * has no binding of its own and must stay exported from the Worker entry. The schema is migrated on start,
 * before any method runs in the instance. Each method forwards to the same method of {@link ThreadSession};
 * they take and return plain data, since they cross an RPC boundary.
 */
export class ThreadAgent extends Agent<Env> {
	#session: ThreadSession | undefined;

	onStart(): void {
		const run = this.#sql();
		this.ctx.storage.transactionSync(() => migrateThreadSchema(run));
	}

	/** See {@link ThreadSession.converse}. */
	converse(turn: ConversationTurn): Promise<ThreadReply> {
		return this.#threadSession().converse(turn);
	}

	/** See {@link ThreadSession.rememberCard}. */
	rememberCard(requestId: number, messageId: string): void {
		this.#threadSession().rememberCard(requestId, messageId);
	}

	/** See {@link ThreadSession.pressQuestionButton}. */
	pressQuestionButton(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome> {
		return this.#threadSession().pressQuestionButton(payload, user);
	}

	/** See {@link ThreadSession.receivePlannerResult}. */
	receivePlannerResult(webhook: PlannerWebhook): Promise<ThreadPost[]> {
		return this.#threadSession().receivePlannerResult(webhook);
	}

	#sql(): SqlRun {
		const { storage } = this.ctx;
		return (query, ...bindings) =>
			storage.sql.exec(query, ...bindings).toArray();
	}

	#threadSession(): ThreadSession {
		this.#session ??= new ThreadSession({ env: this.env, run: this.#sql() });
		return this.#session;
	}
}
