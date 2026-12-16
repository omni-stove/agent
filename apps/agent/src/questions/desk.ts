import { GitHubError } from "../github/errors";
import { replan } from "../github/parent-issue";
import type { LocaleSource } from "../i18n/locale";
import type {
	ChatUser,
	GitHubOperations,
	PlannerQuestion,
	QuestionAnswer,
	QuestionRecord,
	RequestEventLog,
	RequestRecord,
	UserRegistry,
} from "../types";
import type { QuestionActionPayload } from "./card";
import { answersComment, userKey } from "./comment";
import { QuestionError } from "./errors";
import { questionWords } from "./messages";
import type { ThreadStore } from "./store";

/** An answer to one question, or 「残りは全部任せる」 for every unanswered question of the request. */
export type QuestionChoice =
	| { questionId: string; answer: QuestionAnswer }
	| { rest: "delegated" };

/**
 * What came of an answer.
 *
 * - `unregistered`: the user is not registered; nothing was recorded.
 * - `rejected`: the answer does not fit (no such request or question, an unknown option, blank text, or no
 *   request waiting for answers); nothing was recorded. `reason` can be shown to the user.
 * - `closed`: the request no longer takes answers (it is being re-planned, filed or cancelled); nothing was
 *   recorded.
 * - `recorded`: the answer was recorded and questions remain.
 * - `replanned`: that was the last answer; every answer was posted to the parent issue in one comment and
 *   `planning` was put on again. The request is `planning`.
 * - `replan_failed`: every question is answered, but posting them failed; `reason` can be posted to the
 *   thread. The request stays `waiting`, so {@link QuestionDesk.resend} (the card's 「送り直す」) tries again.
 *
 * `closed`, `recorded`, `replanned` and `replan_failed` carry the request and its questions to redraw the card
 * with. Rejections are returned rather than thrown because the outcome crosses the sub-agent RPC boundary,
 * where error classes are lost.
 */
export type AnswerOutcome =
	| { kind: "unregistered" }
	| { kind: "rejected"; reason: string }
	| {
			kind: "closed" | "recorded";
			request: RequestRecord;
			questions: QuestionRecord[];
	  }
	| {
			kind: "replanned";
			request: RequestRecord;
			questions: QuestionRecord[];
			commentUrl: string;
	  }
	| {
			kind: "replan_failed";
			request: RequestRecord;
			questions: QuestionRecord[];
			reason: string;
	  };

type CardOutcome = Extract<AnswerOutcome, { kind: "closed" | "recorded" }>;

/**
 * Takes a thread's answers to the planner's questions, from the card's buttons and from free-form replies, and
 * hands them back to the planner once all are in.
 *
 * Answers are written to the thread's SQLite without going through the model. Only registered users may
 * answer, and only while the request is `waiting`. When the last answer comes in, the request moves to
 * `planning` before GitHub is called, so two answers arriving together post the comment once.
 *
 * @feature answer_question
 */
export class QuestionDesk {
	readonly #store: ThreadStore;
	readonly #users: UserRegistry;
	readonly #github: GitHubOperations;
	readonly #events: RequestEventLog;
	readonly #threadId: string;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `events` records each round of questions asked (`question_asked`) under `threadId`, the Chat
	 *   SDK thread ID of the thread whose SQLite `store` is. `locale` is the thread's language, which the reasons
	 *   it returns and throws are in.
	 */
	constructor(deps: {
		store: ThreadStore;
		users: UserRegistry;
		github: GitHubOperations;
		events: RequestEventLog;
		threadId: string;
		locale: LocaleSource;
	}) {
		this.#store = deps.store;
		this.#users = deps.users;
		this.#github = deps.github;
		this.#events = deps.events;
		this.#threadId = deps.threadId;
		this.#locale = deps.locale;
	}

	/**
	 * Stores the planner's questions for a request and moves it to `waiting`, so the card can be posted.
	 *
	 * When the request moves to `waiting`, a `question_asked` event is recorded with the number of unanswered
	 * questions as `detail.questions`. A result delivered again finds the request already `waiting` and records
	 * nothing, so a card posted again for it is not counted twice.
	 *
	 * @returns The request and its questions, for `questionCard`.
	 * @throws {QuestionError} If the request does not exist, there are no questions, or they are malformed
	 *   (see {@link ThreadStore.record}).
	 */
	async ask(
		requestId: number,
		questions: readonly PlannerQuestion[],
	): Promise<{ request: RequestRecord; questions: QuestionRecord[] }> {
		if (questions.length === 0) {
			throw new QuestionError(this.#words().noQuestionsInResult);
		}
		this.#requireRequest(requestId);
		const recorded = this.#store.record(requestId, questions);
		const unanswered = recorded.filter((question) => question.answer === null);
		// Nothing to wait for when the planner returns only questions already answered; `waiting` would
		// strand the request with no button to press.
		const asked =
			unanswered.length > 0 &&
			this.#store.transition(requestId, "planning", "waiting");
		const request = this.#requireRequest(requestId);
		if (asked) {
			await this.#events.record({
				threadId: this.#threadId,
				repo: request.repo,
				issueNumber: request.issueNumber,
				kind: "question_asked",
				detail: { questions: unanswered.length },
			});
		}
		return { request, questions: recorded };
	}

	/** Records `choice` by `user` on the request, and re-plans if it was the last answer. */
	async answer(input: {
		requestId: number;
		choice: QuestionChoice;
		user: ChatUser;
	}): Promise<AnswerOutcome> {
		if ((await this.#users.find(input.user)) === null) {
			return { kind: "unregistered" };
		}
		return rejecting(() => {
			const request = this.#requireRequest(input.requestId);
			if (request.status !== "waiting") {
				return this.#outcome("closed", request.id);
			}
			const { choice } = input;
			if ("rest" in choice) {
				for (const question of this.#store.list(request.id)) {
					if (question.answer === null) {
						this.#store.answer({
							requestId: request.id,
							questionId: question.questionId,
							answer: { kind: "delegated" },
							answeredBy: input.user,
						});
					}
				}
			} else {
				this.#store.answer({
					requestId: request.id,
					questionId: choice.questionId,
					answer: choice.answer,
					answeredBy: input.user,
				});
			}
			return this.#replanIfComplete(request.id);
		});
	}

	/** Does what a question card's button asks for (see {@link QuestionActionPayload}). */
	press(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome> {
		const requestId = payload.request;
		switch (payload.kind) {
			case "option":
				return this.answer({
					requestId,
					choice: {
						questionId: payload.question,
						answer: { kind: "option", optionId: payload.option },
					},
					user,
				});
			case "delegate":
				return this.answer({
					requestId,
					choice: {
						questionId: payload.question,
						answer: { kind: "delegated" },
					},
					user,
				});
			case "delegate_rest":
				return this.answer({ requestId, choice: { rest: "delegated" }, user });
			case "resend":
				return this.resend({ requestId, user });
		}
	}

	/**
	 * Records a free-form answer on the thread's request that is waiting for answers. This is what the
	 * conversation model's `answer_question` calls.
	 */
	async answerWaiting(input: {
		questionId: string;
		answer: QuestionAnswer;
		user: ChatUser;
	}): Promise<AnswerOutcome> {
		const request = this.#store.latestRequestIn("waiting");
		if (request === null) {
			return { kind: "rejected", reason: this.#words().noWaitingQuestion };
		}
		return this.answer({
			requestId: request.id,
			choice: { questionId: input.questionId, answer: input.answer },
			user: input.user,
		});
	}

	/**
	 * Posts the answers to the parent issue again after {@link answer} returned `replan_failed`. If their comment
	 * was posted and only putting `planning` back on failed, the comment is not posted again unless an answer
	 * changed since.
	 *
	 * @returns `recorded` if questions are still unanswered (nothing is posted), otherwise as {@link answer}.
	 */
	async resend(input: {
		requestId: number;
		user: ChatUser;
	}): Promise<AnswerOutcome> {
		if ((await this.#users.find(input.user)) === null) {
			return { kind: "unregistered" };
		}
		return rejecting(() => {
			const request = this.#requireRequest(input.requestId);
			if (request.status !== "waiting") {
				return this.#outcome("closed", request.id);
			}
			return this.#replanIfComplete(request.id);
		});
	}

	async #replanIfComplete(requestId: number): Promise<AnswerOutcome> {
		const questions = this.#store.list(requestId);
		if (
			questions.length === 0 ||
			questions.some((question) => question.answer === null)
		) {
			return this.#outcome("recorded", requestId);
		}
		if (!this.#store.transition(requestId, "waiting", "planning")) {
			return this.#outcome("closed", requestId);
		}
		const request = this.#requireRequest(requestId);
		try {
			if (request.issueNumber === null) {
				throw new Error(`request ${requestId} has no parent issue`);
			}
			const comment = answersComment(questions, await this.#logins(questions));
			const { url } = await replan(this.#github, {
				repo: request.repo,
				issue: request.issueNumber,
				comment,
				postedUrl: this.#store.answersCommentUrl(requestId),
				onPosted: (posted) => this.#store.noteAnswersComment(requestId, posted),
			});
			this.#store.noteAnswersComment(requestId, null);
			return { kind: "replanned", request, questions, commentUrl: url };
		} catch (error) {
			this.#store.transition(requestId, "planning", "waiting");
			if (error instanceof GitHubError) {
				return {
					...this.#outcome("recorded", requestId),
					kind: "replan_failed",
					reason: error.reason,
				};
			}
			throw error;
		}
	}

	async #logins(
		questions: readonly QuestionRecord[],
	): Promise<Map<string, string>> {
		const answerers = new Map<string, ChatUser>();
		for (const { answer } of questions) {
			if (answer !== null) {
				answerers.set(userKey(answer.answeredBy), answer.answeredBy);
			}
		}
		const logins = new Map<string, string>();
		for (const [key, user] of answerers) {
			const registered = await this.#users.find(user);
			if (registered !== null) {
				logins.set(key, registered.githubLogin);
			}
		}
		return logins;
	}

	#outcome(kind: CardOutcome["kind"], requestId: number): CardOutcome {
		return {
			kind,
			request: this.#requireRequest(requestId),
			questions: this.#store.list(requestId),
		};
	}

	#requireRequest(requestId: number): RequestRecord {
		const request = this.#store.request(requestId);
		if (request === null) {
			throw new QuestionError(this.#words().requestNotInThread);
		}
		return request;
	}

	#words() {
		return questionWords(this.#locale());
	}
}

// `step` runs synchronously up to its first await, so the status check, the writes and the move to
// `planning` happen with no other event of the thread in between.
async function rejecting(
	step: () => AnswerOutcome | Promise<AnswerOutcome>,
): Promise<AnswerOutcome> {
	try {
		return await step();
	} catch (error) {
		if (error instanceof QuestionError) {
			return { kind: "rejected", reason: error.message };
		}
		throw error;
	}
}
