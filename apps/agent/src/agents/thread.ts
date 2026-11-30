import { Agent } from "agents";
import { gitHubClientFor } from "../github/client";
import type { AnswerQuestion } from "../questions/answer-question-tool";
import type { QuestionActionPayload } from "../questions/card";
import { type AnswerOutcome, QuestionDesk } from "../questions/desk";
import { ThreadStore } from "../questions/store";
import type {
	ChatUser,
	Env,
	PlannerQuestion,
	QuestionRecord,
	RequestRecord,
} from "../types";
import { D1UserRegistry } from "../users";
import { migrateThreadSchema, type SqlRun } from "./thread-schema";

/**
 * The Agent that holds one chat thread's state: its requests and the planner's questions with their answers
 * (see {@link migrateThreadSchema} for the tables).
 *
 * It runs as a sub-agent of `IngressAgent`, named from the Chat SDK thread ID, and is reached only
 * through it; it has no binding of its own and must stay exported from the Worker entry. The schema is
 * migrated on start, before any method runs in the instance.
 *
 * Methods called through the sub-agent stub take and return plain data, since they cross an RPC boundary.
 */
export class ThreadAgent extends Agent<Env> {
	#store: ThreadStore | undefined;

	onStart(): void {
		const run = this.#sql();
		this.ctx.storage.transactionSync(() => migrateThreadSchema(run));
	}

	/**
	 * Stores the planner's questions for a request and moves it to `waiting`.
	 *
	 * @returns The request and its questions; post `questionCard(request, questions)` to the thread.
	 * @throws {QuestionError} See {@link QuestionDesk.ask}.
	 */
	askQuestions(
		requestId: number,
		questions: PlannerQuestion[],
	): { request: RequestRecord; questions: QuestionRecord[] } {
		return this.#desk().ask(requestId, questions);
	}

	/** Does what a pressed question card button asks for. Pass it to `handleQuestionAction`. */
	pressQuestionButton(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome> {
		return this.#desk().press(payload, user);
	}

	/** Records a free-form answer on the thread's waiting request. Pass it to `answerQuestionTool`. */
	answerQuestion(
		input: Parameters<AnswerQuestion>[0],
	): Promise<AnswerOutcome> {
		return this.#desk().answerWaiting(input);
	}

	#sql(): SqlRun {
		const { storage } = this.ctx;
		return (query, ...bindings) =>
			storage.sql.exec(query, ...bindings).toArray();
	}

	#desk(): QuestionDesk {
		this.#store ??= new ThreadStore(this.#sql());
		return new QuestionDesk({
			store: this.#store,
			users: new D1UserRegistry(this.env.DB),
			github: gitHubClientFor(this.env),
		});
	}
}
