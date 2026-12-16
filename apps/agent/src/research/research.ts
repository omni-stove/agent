import type {
	NoticeHandler,
	NoticePayload,
	NoticePoster,
} from "../agents/thread-session";
import type { MessagesClient } from "../conversation/conversation";
import type { Locale, LocaleSource } from "../i18n/locale";
import { failedAttempts, sendRetryDelay } from "../notices/retry";
import { mention } from "../questions/card";
import type { ChatUser, ModelTokens } from "../types";
import type { XSearcher } from "../x-search/client";
import { researchWords } from "./messages";
import type { ResearchRunLedger } from "./runs";
import {
	type ResearchFailure,
	ResearchQuestionError,
	type ResearchSource,
	researchQuestion,
} from "./search";
import {
	MAX_RESEARCH_QUESTIONS,
	type ResearchStarter,
	type ResearchStartOutcome,
} from "./starter";
import type { ResearchQuestion, ResearchRequest, ResearchStore } from "./store";
import { writeResearchSummary } from "./summary";

/** The `kind` of the notices that research a question; register {@link BackgroundResearch.handleQuestion} under it. */
export const RESEARCH_QUESTION_KIND = "research_question";

/**
 * The `kind` of the notices that end a request when its time is up, and retry its post; register
 * {@link BackgroundResearch.handleFinish} under it.
 */
export const RESEARCH_FINISH_KIND = "research_finish";

/** How long after it was asked a request is summarized with whatever answers it has by then. */
export const RESEARCH_DEADLINE_MS = 30 * 60 * 1000;

/** How many requests one person may make in {@link RESEARCH_LIMIT_WINDOW_MS}, across threads. */
export const RESEARCH_LIMIT_PER_PERSON = 5;

export const RESEARCH_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

const MAX_TOPIC_LENGTH = 1000;
const MAX_RESEARCH_QUESTION_LENGTH = 1000;

// The Agents SDK runs the schedules that are due one after another in the Durable Object's single alarm, awaiting
// each, so notices scheduled for the same time do not run side by side. A notice therefore researches the questions
// of its wave together, kept under the six connections a Worker invocation may have open at once.
const WAVE_SIZE = 5;

/** How long a question is waited for before it is failed as `timeout`. */
export const QUESTION_TIMEOUT_MS = 5 * 60 * 1000;

// A question still `running` this long after it was taken up belongs to a run that died with the Agent. Waves are
// spaced by it, so that an alarm runs one wave and the summary within the 15 minutes an alarm may take.
const QUESTION_LEASE_MS = QUESTION_TIMEOUT_MS + 60 * 1000;

const SUMMARY_TIMEOUT_MS = 3 * 60 * 1000;

// Past the deadline and every retry of the post (`sendRetryDelay`), so a request still `running` then has lost its
// notices and would otherwise hold the thread for good.
const ABANDON_AFTER_MS = 12 * 60 * 60 * 1000;

// Each answer of the summary written without the model is cut to this, so that ten of them fit in one post.
const MAX_FALLBACK_ANSWER_LENGTH = 1500;

/** What {@link BackgroundResearch} works with. */
export interface BackgroundResearchDeps {
	/** The thread's requests and questions. */
	store: ResearchStore;
	/** Who asked for how many, across threads. */
	runs: ResearchRunLedger;
	/** The Chat SDK thread ID. */
	threadId: string;
	/** `ThreadSessionDeps.scheduleNotice`. */
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	/** Searches the web and writes the summary. */
	messages: MessagesClient;
	/** `null` when X search is not set up, when no question may be looked up on X. */
	x: XSearcher | null;
	/** The thread's language, which the summary is written in. */
	locale: LocaleSource;
	/**
	 * Records the tokens the searches and the summary used, as the conversation's (the thread session's usage
	 * recording). Called after each wave and each summary.
	 */
	recordUsage: (usage: readonly ModelTokens[]) => Promise<void>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * The background research of one thread: `web_search`'s `research` hands it up to {@link MAX_RESEARCH_QUESTIONS}
 * questions and what the requester wants to know overall, and it posts one summary to the thread later. Build one
 * per thread session and register {@link handleQuestion} and {@link handleFinish} with `ThreadSession.handleNotices`.
 *
 * - {@link start} refuses while the thread has research running, and when the requester made
 *   {@link RESEARCH_LIMIT_PER_PERSON} requests in the last 24 hours in any thread. Otherwise it records the request,
 *   schedules one notice per question, in waves of 5 spaced 6 minutes apart, and one at the deadline 30 minutes on,
 *   and returns the list of questions at once.
 * - A question's notice takes up the questions of its wave not yet taken and researches them side by side, each
 *   for up to 5 minutes, with more searches than an answer on the spot (`researchQuestion`); a question that fails
 *   is recorded as failed and the others go on. A question taken up by a run that died with the Agent is taken up
 *   again once 6 minutes have passed.
 * - When every question has an answer or has failed, or at the deadline (when the ones left are failed as
 *   `timeout`), `RESEARCH_SUMMARY_MODEL` writes the summary of the answers, which is posted with the links each
 *   answer cites and the mention of the requester, saying which questions got no answer. When it cannot be written,
 *   the answers are posted as they were found; when no question got an answer, that the research failed.
 * - The summary is posted once: a request ends as soon as its post succeeds, and every notice of an ended request
 *   does nothing. A failed post is tried again after `sendRetryDelay`, up to about five hours, and the request then
 *   ends as `failed`. The answers are kept in the thread's SQLite as they come, so an Agent that dies loses none.
 *
 * Every search's and summary's tokens go to {@link BackgroundResearchDeps.recordUsage}.
 *
 * @feature web_search
 */
export class BackgroundResearch implements ResearchStarter {
	readonly sources: readonly ResearchSource[];
	readonly #deps: BackgroundResearchDeps;
	readonly #now: () => number;
	// A notice delivered again while the first delivery is still writing the summary must not post a second one.
	readonly #finishing = new Set<number>();
	// So that a post tried again does not have the summary written again.
	readonly #unposted = new Map<number, string>();

	constructor(deps: BackgroundResearchDeps) {
		this.#deps = deps;
		this.#now = deps.now ?? Date.now;
		this.sources = deps.x === null ? ["web"] : ["web", "x"];
	}

	/**
	 * Takes the questions of `input` to research in the background (see {@link BackgroundResearch}).
	 *
	 * @returns `refused`, with nothing scheduled or counted, when the input cannot be taken as it is (not final), the
	 *   thread has research running or the requester is at the limit (final; the request is then kept as
	 *   `cancelled`).
	 * @throws When D1 or scheduling fails; the request is then cancelled and not counted.
	 */
	async start(
		input: { user: ChatUser; topic: unknown; questions: unknown },
		locale: Locale,
	): Promise<ResearchStartOutcome> {
		const words = researchWords(locale);
		const checked = this.#check(input, locale);
		if (typeof checked === "string") {
			return { kind: "refused", reason: checked, final: false };
		}
		const { store } = this.#deps;
		const abandoned = store.abandon(this.#now() - ABANDON_AFTER_MS);
		if (abandoned.length > 0) {
			console.warn(
				`research ${abandoned.join(", ")} in ${this.#deps.threadId} had lost their notices; failed`,
			);
		}
		if (store.running() !== null) {
			return { kind: "refused", reason: words.busy, final: true };
		}
		const request = store.create({
			requestedBy: input.user,
			topic: checked.topic,
			questions: checked.questions.map(({ question }) => question),
		});
		let reserved: boolean;
		try {
			reserved = await this.#deps.runs.reserve({
				user: input.user,
				threadId: this.#deps.threadId,
				requestId: request.id,
				at: request.createdAt,
				limit: RESEARCH_LIMIT_PER_PERSON,
				windowMs: RESEARCH_LIMIT_WINDOW_MS,
			});
		} catch (error) {
			store.finish(request.id, "cancelled");
			throw error;
		}
		if (!reserved) {
			store.finish(request.id, "cancelled");
			return {
				kind: "refused",
				reason: words.quota(RESEARCH_LIMIT_PER_PERSON),
				final: true,
			};
		}
		const sources = checked.questions.map(({ source }) => source);
		try {
			await this.#deps.scheduleNotice(
				new Date(request.createdAt + RESEARCH_DEADLINE_MS),
				finishPayload(request.id),
			);
			for (const position of sources.keys()) {
				await this.#deps.scheduleNotice(
					new Date(
						request.createdAt +
							Math.floor(position / WAVE_SIZE) * QUESTION_LEASE_MS,
					),
					{
						kind: RESEARCH_QUESTION_KIND,
						requestId: request.id,
						position,
						sources,
					},
				);
			}
		} catch (error) {
			// The notices already scheduled find the request cancelled and do nothing.
			store.finish(request.id, "cancelled");
			try {
				await this.#deps.runs.release(this.#deps.threadId, request.id);
			} catch (releaseError) {
				console.error(
					`research ${request.id} in ${this.#deps.threadId}: could not uncount the request`,
					releaseError,
				);
			}
			throw error;
		}
		return {
			kind: "accepted",
			requestId: request.id,
			reply: words.accepted(
				checked.questions,
				RESEARCH_DEADLINE_MS / (60 * 1000),
			),
		};
	}

	/** The handler of {@link RESEARCH_QUESTION_KIND}; see {@link BackgroundResearch}. */
	readonly handleQuestion: NoticeHandler = async (payload, post) => {
		const requestId = positiveInteger(payload.requestId);
		const own = payload.position === 0 ? 0 : positiveInteger(payload.position);
		if (requestId === null || own === null) {
			console.warn(
				`research notice dropped: no request or position in ${JSON.stringify(payload)}`,
			);
			return;
		}
		const { store } = this.#deps;
		const request = store.get(requestId);
		if (request === null || request.status !== "running") {
			return;
		}
		const now = this.#now();
		const deadline = request.createdAt + RESEARCH_DEADLINE_MS;
		if (now >= deadline) {
			await this.#finish(request, post, 0);
			return;
		}
		const questions = store.questions(requestId);
		const mine = questions.find((question) => question.position === own);
		if (mine === undefined) {
			console.warn(
				`research notice dropped: research ${requestId} has no question ${own}`,
			);
			return;
		}
		const staleBefore = now - QUESTION_LEASE_MS;
		if (mine.status === "running" && mine.updatedAt > staleBefore) {
			// Taken up by a run that may have died with the Agent; looked at again once that run would have ended.
			const at = mine.updatedAt + QUESTION_LEASE_MS;
			if (at < deadline) {
				await this.#deps.scheduleNotice(new Date(at), payload);
			}
			return;
		}
		if (mine.status === "answered" || mine.status === "failed") {
			await this.#finishIfDone(request, post);
			return;
		}
		const wave = Math.floor(own / WAVE_SIZE);
		const claimed = store.claim(
			requestId,
			[
				own,
				...questions
					.filter(
						(question) =>
							question.position !== own &&
							(question.status === "pending" ||
								(question.status === "running" &&
									question.updatedAt <= staleBefore)) &&
							Math.floor(question.position / WAVE_SIZE) === wave,
					)
					.map((question) => question.position),
			],
			staleBefore,
		);
		const sources = parseSources(payload.sources);
		const usage: ModelTokens[] = [];
		await Promise.all(
			claimed.map(async (claimedPosition) => {
				const question = questions.find(
					(each) => each.position === claimedPosition,
				);
				if (question === undefined) {
					return;
				}
				try {
					const finding = await withTimeout(
						researchQuestion(
							{ messages: this.#deps.messages, x: this.#deps.x },
							question.question,
							sources[claimedPosition] ?? "web",
							(tokens) => usage.push(tokens),
						),
						QUESTION_TIMEOUT_MS,
					);
					store.answer(
						requestId,
						claimedPosition,
						finding.answer,
						finding.sources,
					);
				} catch (error) {
					if (!(error instanceof ResearchQuestionError)) {
						console.error(
							`research ${requestId} in ${this.#deps.threadId}: question ${claimedPosition} failed`,
							error,
						);
					}
					store.fail(
						requestId,
						claimedPosition,
						error instanceof ResearchQuestionError ? error.kind : "failed",
					);
				}
			}),
		);
		await this.#record(usage);
		await this.#finishIfDone(request, post);
	};

	/** The handler of {@link RESEARCH_FINISH_KIND}; see {@link BackgroundResearch}. */
	readonly handleFinish: NoticeHandler = async (payload, post) => {
		const requestId = positiveInteger(payload.requestId);
		if (requestId === null) {
			console.warn(
				`research notice dropped: no request in ${JSON.stringify(payload)}`,
			);
			return;
		}
		const request = this.#deps.store.get(requestId);
		if (request === null || request.status !== "running") {
			return;
		}
		if (!this.#due(request)) {
			return;
		}
		await this.#finish(request, post, failedAttempts(payload));
	};

	/** Whether `request` is to be summarized now: every question is answered or failed, or its time is up. */
	#due(request: ResearchRequest): boolean {
		return (
			this.#now() >= request.createdAt + RESEARCH_DEADLINE_MS ||
			this.#deps.store
				.questions(request.id)
				.every(
					(question) =>
						question.status === "answered" || question.status === "failed",
				)
		);
	}

	async #finishIfDone(
		request: ResearchRequest,
		post: NoticePoster,
	): Promise<void> {
		const current = this.#deps.store.get(request.id);
		if (current?.status === "running" && this.#due(current)) {
			await this.#finish(current, post, 0);
		}
	}

	/**
	 * Posts the summary of `request` and ends it, or schedules the post again when it fails.
	 *
	 * @param attempts The failed posts so far.
	 */
	async #finish(
		request: ResearchRequest,
		post: NoticePoster,
		attempts: number,
	): Promise<void> {
		if (this.#finishing.has(request.id)) {
			return;
		}
		this.#finishing.add(request.id);
		try {
			const { store } = this.#deps;
			if (this.#now() >= request.createdAt + RESEARCH_DEADLINE_MS) {
				store.expire(request.id, "timeout");
			}
			const questions = store.questions(request.id);
			const markdown =
				this.#unposted.get(request.id) ??
				(await this.#summaryPost(request, questions));
			if (store.get(request.id)?.status !== "running") {
				return;
			}
			try {
				await post.thread(markdown);
			} catch (error) {
				this.#unposted.set(request.id, markdown);
				const failures = attempts + 1;
				const delay = sendRetryDelay(failures);
				if (delay === null) {
					console.error(
						`research ${request.id} in ${this.#deps.threadId}: the summary could not be posted (${failures} in a row); giving up`,
						error,
					);
					store.finish(request.id, "failed");
					this.#unposted.delete(request.id);
					return;
				}
				const retryAt = this.#now() + delay;
				console.warn(
					`research ${request.id} in ${this.#deps.threadId}: the summary could not be posted (${failures} in a row); retrying at ${new Date(retryAt).toISOString()}`,
					error,
				);
				await this.#deps.scheduleNotice(
					new Date(retryAt),
					finishPayload(request.id, failures),
				);
				return;
			}
			// Right after the post, with nothing awaited in between, so that no later notice finds it running.
			store.finish(
				request.id,
				questions.some((question) => question.answer !== null)
					? "done"
					: "failed",
			);
			this.#unposted.delete(request.id);
		} finally {
			this.#finishing.delete(request.id);
		}
	}

	/** Writes what to post for `request`: the summary with its sources, the answers as found, or the failure. */
	async #summaryPost(
		request: ResearchRequest,
		questions: readonly ResearchQuestion[],
	): Promise<string> {
		const locale = this.#deps.locale();
		const words = researchWords(locale);
		const to = mention(request.requestedBy);
		const lines = questions.map((question) =>
			question.answer === null
				? words.unansweredLine(
						question.position + 1,
						question.question,
						words.reasons[failureOf(question.error)],
					)
				: words.answeredLine(
						question.position + 1,
						question.question,
						question.sources,
					),
		);
		if (questions.every((question) => question.answer === null)) {
			return words.allFailed(to, request.topic, lines.join("\n"));
		}
		const sources = [words.sourcesHeading, ...lines].join("\n");
		const usage: ModelTokens[] = [];
		try {
			const body = await withTimeout(
				writeResearchSummary(
					this.#deps.messages,
					{ topic: request.topic, questions },
					locale,
					(tokens) => usage.push(tokens),
				),
				SUMMARY_TIMEOUT_MS,
			);
			return words.summary(to, request.topic, body, sources);
		} catch (error) {
			console.error(
				`research ${request.id} in ${this.#deps.threadId}: the summary could not be written; posting the answers`,
				error,
			);
			const answers = questions.flatMap((question) =>
				question.answer === null
					? []
					: [
							words.answerBlock(
								question.position + 1,
								question.question,
								truncate(question.answer, MAX_FALLBACK_ANSWER_LENGTH),
							),
						],
			);
			return words.answersAsFound(
				to,
				request.topic,
				[...answers, sources].join("\n\n"),
			);
		} finally {
			await this.#record(usage);
		}
	}

	/** Records `usage`; a failure is logged and the usage dropped, as it must not stop the research. */
	async #record(usage: readonly ModelTokens[]): Promise<void> {
		if (usage.length === 0) {
			return;
		}
		try {
			await this.#deps.recordUsage(usage);
		} catch (error) {
			console.error(
				`research in ${this.#deps.threadId}: could not record the usage`,
				error,
			);
		}
	}

	/** Returns the input as it is taken, or why it cannot be, in `locale`. */
	#check(
		input: { topic: unknown; questions: unknown },
		locale: Locale,
	):
		| {
				topic: string;
				questions: { question: string; source: ResearchSource }[];
		  }
		| string {
		const words = researchWords(locale);
		const topic = typeof input.topic === "string" ? input.topic.trim() : "";
		if (topic === "") {
			return words.topicMissing;
		}
		if ([...topic].length > MAX_TOPIC_LENGTH) {
			return words.topicTooLong(MAX_TOPIC_LENGTH);
		}
		const items = input.questions;
		if (
			!Array.isArray(items) ||
			items.length === 0 ||
			items.length > MAX_RESEARCH_QUESTIONS
		) {
			return words.questionCount(MAX_RESEARCH_QUESTIONS);
		}
		const questions: { question: string; source: ResearchSource }[] = [];
		for (const [index, item] of items.entries()) {
			const fields =
				typeof item === "object" && item !== null
					? (item as Record<string, unknown>)
					: {};
			const question =
				typeof fields.question === "string" ? fields.question.trim() : "";
			if (question === "") {
				return words.questionMissing(index + 1);
			}
			if ([...question].length > MAX_RESEARCH_QUESTION_LENGTH) {
				return words.questionTooLong(index + 1, MAX_RESEARCH_QUESTION_LENGTH);
			}
			const source: ResearchSource = fields.source === "x" ? "x" : "web";
			if (source === "x" && this.#deps.x === null) {
				return words.xUnavailable(index + 1);
			}
			questions.push({ question, source });
		}
		return { topic, questions };
	}
}

function finishPayload(requestId: number, attempt = 0): NoticePayload {
	return attempt > 0
		? { kind: RESEARCH_FINISH_KIND, requestId, attempt }
		: { kind: RESEARCH_FINISH_KIND, requestId };
}

/**
 * Settles as `promise` does, or rejects with a `timeout` {@link ResearchQuestionError} after `ms`. The work behind
 * `promise` is not stopped, as the Messages API client takes no signal here; only its result is no longer waited for.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	// Once the timeout has won, a later rejection of `promise` has no one to handle it.
	promise.catch(() => undefined);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new ResearchQuestionError("timeout")), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function failureOf(error: string | null): ResearchFailure {
	switch (error) {
		case "refused":
		case "no_answer":
		case "unavailable":
		case "timeout":
			return error;
		default:
			return "failed";
	}
}

function parseSources(value: unknown): ResearchSource[] {
	return Array.isArray(value)
		? value.map((each): ResearchSource => (each === "x" ? "x" : "web"))
		: [];
}

function positiveInteger(value: unknown): number | null {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0
		? value
		: null;
}

function truncate(text: string, max: number): string {
	const chars = [...text];
	return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}
