import type { ChatChannel } from "../channels/resolver";
import type { Locale } from "../i18n/locale";
import {
	type AskRepoOutcome,
	MAX_QUESTION_LENGTH,
} from "../investigations/dispatch";
import { INVESTIGATION_TIMEOUT_MS } from "../investigations/expire";
import { investigationWords } from "../investigations/messages";
import type { InvestigationSettlement } from "../investigations/settled";
import type { InvestigationStore } from "../investigations/store";
import type { InvestigatorResult } from "../investigations/types";
import type { RepoName } from "../types";
import { isMailboxLinkFailure, MailboxError } from "./errors";
import {
	blockText,
	inlineText,
	type MailLink,
	mailReplyWords,
	mentionOf,
} from "./messages";
import type { MailJobChanges, MailReplyStore } from "./store";
import {
	isOpenMailJobStatus,
	type Mailbox,
	type Mailboxes,
	type MailJob,
	type MailJobStatus,
	type MailMessage,
	type MailReplyAdvancer,
	type MailReplyModel,
	type MailReplyPoster,
	type MailReplyStarter,
	type MailReplyStartOutcome,
	type MailThread,
	type MailTriage,
	type NewMailJob,
	type SavedMailDraft,
	type WrittenMailReply,
} from "./types";

/** How long a process holds a message it moves on; another one takes it over once this passes. */
export const MAIL_JOB_LEASE_MS = 10 * 60 * 1000;

/** How many times a message is tried when it fails for a reason that may pass, before it ends at `failed`. */
export const MAX_MAIL_JOB_ATTEMPTS = 5;

/**
 * How long after its question settled a message still waiting for it is taken to have missed the settlement (its
 * listener failed or was not given), and ends without a draft.
 */
export const MISSED_SETTLEMENT_MS = 10 * 60 * 1000;

// When the listener is told of an answer while a sweep holds the message to look at its investigation, the sweep lets
// go within a D1 round trip or two.
const CLAIM_TRIES = 3;
const CLAIM_RETRY_MS = 1000;

/**
 * Asks the repo a question in a thread, as `askRepo` (src/investigations/dispatch.ts) does with the Worker's
 * investigation store and GitHub.
 */
export type MailRepoAsker = (input: {
	repo: RepoName;
	channel: ChatChannel;
	threadId: string;
	locale: Locale;
	/** The GitHub login of who the message is answered for. */
	requestedBy: string;
	question: string;
}) => Promise<AskRepoOutcome>;

/** What {@link MailReplyFlow} reads, writes and calls. */
export interface MailReplyFlowDeps {
	store: MailReplyStore;
	/** The mailbox of each provider; a message is read and answered in its own provider's. */
	mailboxes: Mailboxes;
	model: MailReplyModel;
	poster: MailReplyPoster;
	askRepo: MailRepoAsker;
	/** Where a message waiting for its question looks at the question, in case it missed the settlement. */
	investigations: Pick<InvestigationStore, "find">;
	/**
	 * Lets a message taken by {@link MailReplyFlow.start} be moved on after `start` returns (the Worker's `waitUntil`).
	 * Without it, the next sweep ({@link advanceOpenMailJobs}) moves it on.
	 */
	defer?: (task: Promise<unknown>) => void;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
	/** Waits `ms` milliseconds; defaults to a timer. */
	sleep?: (ms: number) => Promise<void>;
}

/** Raised for a failure that trying again cannot fix; the message ends at `failed` at once. Its message names no mail. */
class PermanentMailError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PermanentMailError";
	}
}

/** Raised when the message was moved by someone else (superseded, or its lease ran out): this process stops. */
class LostMailJobError extends Error {
	constructor() {
		super("the mail job was moved by another process");
		this.name = "LostMailJobError";
	}
}

/** One process's hold on a message, as it moves it on. */
interface Run {
	/** The message as last written. */
	job: MailJob;
	lease: string;
	/** The message's thread, once read in this run. */
	thread?: MailThread;
	/** The triage, once made in this run; it is not kept in D1, as its summary is the mail's content. */
	triage?: MailTriage;
	/**
	 * Whether the triage found the message may be posted in the job's channel, so that a failure of a message without
	 * a thread is told there rather than in the confidential channel.
	 */
	public: boolean;
}

/**
 * Moves one message at a time from its arrival to a draft reply, as far as it can go each time: the 5-minute sweep
 * ({@link advanceOpenMailJobs}) and the settlement of its question ({@link investigationSettled}) both carry on from
 * where the message stands in D1. Each message is read and answered in the mailbox of its own provider
 * ({@link MailReplyFlowDeps.mailboxes}).
 *
 * 1. Its whole thread is read. If its latest message is one the person sent, the message needs nothing.
 * 2. The model triages it. A confidential message, one the model is unsure of, and any later message of a thread that
 *    was confidential are posted only in the workspace's confidential channel, with a summary, a link to the mail and
 *    a mention of the person; nothing goes to the public channel and the repo is not asked.
 * 3. A watch's message needing no reply ends without a post, to be listed by {@link postNotNeededDigests}.
 * 4. Otherwise its subject, summary and link are posted as a new thread in the watch's channel, or in the thread of
 *    an earlier message of the same mail thread. A question about the product is asked of the repo from there.
 * 5. With the answer, or from the thread alone, the reply is written and saved as a draft in the mailbox, and its link
 *    and what to check before sending are posted in the same thread; the reply's text is never posted. A question that
 *    failed or timed out ends without a draft, saying so; an answer that comes after a time-out still makes the draft.
 *
 * A link to the mail opens it in the provider's web mail; for a provider without one (IMAP) the post says to open it in
 * the mail app instead. A message asked for by hand is posted in the thread it was asked in, with its subject only; a
 * confidential one gets 「Gmail で直接返信してください」 (its provider's) there (and the confidential channel's post),
 * and one needing no reply is answered anyway.
 *
 * The status moves to `drafting` before the draft is saved, and a message found at `drafting` looks for a draft in
 * the mailbox before saving another; each post is recorded before it is sent (`beginPost`), so a process taking over
 * after a crash sends neither twice. A failure that may pass is tried again by the next sweep up to
 * {@link MAX_MAIL_JOB_ATTEMPTS} times; then, or at once for one that cannot pass, the message ends at `failed` and a
 * link to the mail is posted where it was going (its thread, the watch's channel after a triage, or else the
 * confidential channel). Nothing of the mail's subject, sender or body is written to D1 or the logs.
 */
export class MailReplyFlow implements MailReplyStarter, MailReplyAdvancer {
	readonly #deps: MailReplyFlowDeps;
	readonly #now: () => number;
	readonly #sleep: (ms: number) => Promise<void>;

	constructor(deps: MailReplyFlowDeps) {
		this.#deps = deps;
		this.#now = deps.now ?? Date.now;
		this.#sleep =
			deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	}

	/**
	 * Takes a message as `received`, and has it moved on after returning when `defer` was given.
	 *
	 * A message already going for the same message of the mailbox (taken by hand, or by another watch; or already
	 * drafted, for a watch's) is not taken twice: the new one ends as `superseded` and `duplicate` returns the one going.
	 * Otherwise, for a watch's message, the older messages of its thread still going end as `superseded`, without a
	 * draft, so that only the newest is answered; one taken by hand ends none.
	 *
	 * @throws If D1 fails.
	 */
	async start(input: NewMailJob): Promise<MailReplyStartOutcome> {
		const { store } = this.#deps;
		const { job, created } = await store.receive(input);
		if (!created) {
			return { status: "duplicate", job };
		}
		const others = (await store.jobsOfThread(threadOf(job))).filter(
			(other) => other.id !== job.id,
		);
		const going = others.find(
			(other) =>
				other.messageId === job.messageId &&
				(isOpenMailJobStatus(other.status) ||
					(job.watchId !== null &&
						(other.status === "drafted" || other.status === "confidential"))),
		);
		if (going !== undefined) {
			await store.advance({ id: job.id, from: "received", to: "superseded" });
			return { status: "duplicate", job: going };
		}
		// One asked for by hand is answered even when a newer message was taken up: whoever asked wants this one.
		if (job.watchId !== null && (await this.#hasNewerMessage(job, others))) {
			const ended = await store.advance({
				id: job.id,
				from: "received",
				to: "superseded",
			});
			return { status: "duplicate", job: ended ?? job };
		}
		// `supersede` goes by job ID, not by the order of arrival, so a job asked for by hand (which may be for an older
		// message) must not end the jobs of newer messages of its thread.
		const superseded =
			job.watchId === null
				? []
				: await store.supersede({ ...threadOf(job), newerId: job.id });
		if (superseded.length > 0) {
			console.info(
				`mail job ${job.id} superseded the jobs ${superseded.map((each) => each.id).join(", ")} of its mail thread`,
			);
		}
		const { defer } = this.#deps;
		if (defer !== undefined) {
			defer(
				this.advance(job.id).catch((error: unknown) => {
					console.error(
						`moving on mail job ${job.id} failed: ${describeError(error)}`,
					);
				}),
			);
		}
		return { status: "started", job };
	}

	/**
	 * Whether its thread holds a message from someone else received after the message of `job`, which a job of `others`
	 * is going for or has finished (a newer message nobody took up does not end this one).
	 */
	async #hasNewerMessage(
		job: MailJob,
		others: readonly MailJob[],
	): Promise<boolean> {
		try {
			const thread = await this.#mailbox(job).readThread(
				job.requester,
				job.mailThreadId,
			);
			const index = thread.messages.findIndex(
				(each) => each.id === job.messageId,
			);
			if (index < 0) {
				return false;
			}
			const newerIds = new Set(
				thread.messages
					.slice(index + 1)
					.filter((each) => !each.fromMe)
					.map((each) => each.id),
			);
			return others.some(
				(other) =>
					newerIds.has(other.messageId) &&
					other.status !== "failed" &&
					other.status !== "superseded",
			);
		} catch (error) {
			// The thread is read again when the message is moved on, where a failure is handled and retried.
			console.warn(
				`the thread of mail job ${job.id} could not be read to find newer messages: ${describeError(error)}`,
			);
			return false;
		}
	}

	/**
	 * Holds the message `jobId` and moves it on as far as it goes now. A failure is handled here (tried again later, or
	 * the message ends at `failed`), so that one message never stops the others.
	 *
	 * @returns The message as it was left, or `null` when it is not recorded, has ended, or another process holds it.
	 * @throws If D1 fails while the failure itself is being recorded.
	 */
	async advance(jobId: number): Promise<MailJob | null> {
		const claimed = await this.#deps.store.claim({
			id: jobId,
			leaseMs: MAIL_JOB_LEASE_MS,
		});
		return claimed === null ? null : this.#run(claimed);
	}

	/**
	 * Takes the settlement of a question a message asked: an answer moves it on to its draft (also after a time-out
	 * ended it), a failure or a time-out ends it without one, saying so in its thread. A settlement of a question no
	 * message waits for is ignored.
	 */
	readonly investigationSettled = async (
		settlement: InvestigationSettlement,
	): Promise<void> => {
		const job = await this.#deps.store.findJobByInvestigation(
			settlement.investigation.id,
		);
		if (job === null) {
			return;
		}
		if (settlement.outcome === "answered") {
			await this.#answered(job, settlement.result);
			return;
		}
		if (job.status !== "investigating") {
			return;
		}
		const claimed = await this.#claimPatiently(job.id);
		if (claimed === null || claimed.status !== "investigating") {
			return;
		}
		await this.#run(claimed, (run) => this.#notInvestigated(run));
	};

	async #answered(job: MailJob, result: InvestigatorResult): Promise<void> {
		const { store } = this.#deps;
		const answer = answerForReply(result, job.locale);
		const changes: MailJobChanges =
			answer === "" ? {} : { investigationAnswer: answer };
		if (
			job.status === "failed" &&
			job.draft === null &&
			job.investigationAnswer === null
		) {
			const later = (await store.jobsOfThread(threadOf(job))).some(
				(other) =>
					other.id > job.id &&
					other.messageId !== job.messageId &&
					other.status !== "failed" &&
					other.status !== "superseded",
			);
			if (later) {
				return;
			}
			// Its question timed out and it ended; the answer that came late still makes the draft.
			const revived = await store.advance({
				id: job.id,
				from: "failed",
				to: "writing",
				changes,
			});
			if (revived !== null) {
				await this.advance(job.id);
			}
			return;
		}
		if (job.status !== "investigating") {
			return;
		}
		const claimed = await this.#claimPatiently(job.id);
		if (claimed === null || claimed.status !== "investigating") {
			console.warn(
				`mail job ${job.id} got the answer of its investigation, but could not be held to take it`,
			);
			return;
		}
		await this.#run(claimed, (run) => this.#move(run, "writing", changes));
	}

	async #claimPatiently(id: number): Promise<MailJob | null> {
		for (let attempt = 1; ; attempt++) {
			const claimed = await this.#deps.store.claim({
				id,
				leaseMs: MAIL_JOB_LEASE_MS,
			});
			if (claimed !== null || attempt >= CLAIM_TRIES) {
				return claimed;
			}
			await this.#sleep(CLAIM_RETRY_MS);
		}
	}

	/** Moves on the message held as `claimed`, after `first` when given, until it ends or has to wait. */
	async #run(
		claimed: MailJob,
		first?: (run: Run) => Promise<void>,
	): Promise<MailJob | null> {
		const lease = claimed.lease?.token;
		if (lease === undefined) {
			throw new Error(`mail job ${claimed.id} was claimed without a lease`);
		}
		const run: Run = { job: claimed, lease, public: false };
		try {
			if (first !== undefined) {
				await first(run);
			}
			while (isOpenMailJobStatus(run.job.status)) {
				const waits = await this.#step(run);
				if (waits) {
					return (
						(await this.#deps.store.release({ id: run.job.id, lease })) ??
						run.job
					);
				}
			}
			return run.job;
		} catch (error) {
			return this.#fail(run, error);
		}
	}

	/** Takes one step from where the message stands; returns whether it has to wait for something else. */
	async #step(run: Run): Promise<boolean> {
		switch (run.job.status) {
			case "received":
				await this.#received(run);
				return false;
			case "investigating":
				return this.#waitForInvestigation(run);
			case "writing":
				await this.#write(run);
				return false;
			case "drafting":
				await this.#redraft(run);
				return false;
			default:
				throw new Error(
					`mail job ${run.job.id} at ${run.job.status} has nothing to do`,
				);
		}
	}

	async #received(run: Run): Promise<void> {
		const { store, model } = this.#deps;
		const { job } = run;
		const { thread, message } = await this.#read(run);
		if (thread.messages.at(-1)?.fromMe === true) {
			await this.#endReplied(run);
			return;
		}
		const earlier = (await store.jobsOfThread(threadOf(job))).filter(
			(other) => other.id < job.id,
		);
		run.triage ??= await model.triage({
			thread,
			messageId: job.messageId,
			repo: job.repo,
			locale: job.locale,
			threadId: job.threadId,
		});
		const triage = run.triage;
		// The triage is asked again on a retry and may differ; once the subject and summary are public, the public flow
		// goes on, since branching off would leave that thread with nothing after them.
		const announced =
			job.posts.includes("summary") ||
			(job.watchId !== null && job.threadId !== null);
		if (
			!announced &&
			(triage.sensitivity !== "low" ||
				earlier.some(
					(other) =>
						other.status === "confidential" ||
						other.posts.some(
							(key) =>
								key === "confidential" ||
								key === "confidential-thread" ||
								key === "confidential-decided",
						),
				) ||
				job.posts.some(
					(key) =>
						key === "confidential" ||
						key === "confidential-thread" ||
						key === "confidential-decided",
				))
		) {
			await this.#confidential(run, triage);
			return;
		}
		run.public = true;
		// One asked for by hand is answered even when the triage finds no reply needed: whoever asked judged it does.
		if (!announced && !triage.needsReply && job.watchId !== null) {
			await this.#tellSupersededElsewhere(run, earlier, null);
			await this.#move(run, "not_needed");
			return;
		}
		const threadId = await this.#announce(run, message, triage, earlier);
		if (run.job.threadId !== threadId) {
			await this.#move(run, "received", { threadId });
		}
		await this.#tellSupersededElsewhere(run, earlier, threadId);
		const question = triage.productQuestion
			? (triage.repoQuestion?.trim() ?? "")
			: "";
		if (question === "") {
			await this.#move(run, "writing", { threadId });
			return;
		}
		const outcome = await this.#deps.askRepo({
			repo: job.repo,
			channel: job.channel,
			threadId,
			locale: job.locale,
			requestedBy: job.requester.githubLogin,
			question: [...question].slice(0, MAX_QUESTION_LENGTH).join(""),
		});
		if (outcome.kind === "failed") {
			await this.#notInvestigated(run, outcome.reason);
			return;
		}
		await this.#move(run, "investigating", {
			investigationId: outcome.investigation.id,
		});
		await this.#post(run, "investigating", () =>
			this.#deps.poster.postToThread(
				threadId,
				investigationWords(job.locale).investigating(job.repo, outcome.runsUrl),
			),
		);
	}

	/** Posts a confidential message only where it may go, and ends it. */
	async #confidential(run: Run, triage: MailTriage): Promise<void> {
		const { store, poster } = this.#deps;
		const { job } = run;
		const words = mailReplyWords(job.locale);
		// Recorded before anything is sent and never forgotten, so that a post failing here cannot lead a retry to
		// triage the message again and announce it publicly.
		const decided = await store.beginPost({
			id: job.id,
			lease: run.lease,
			post: "confidential-decided",
		});
		if (decided === "lost") {
			throw new LostMailJobError();
		}
		const asked = job.watchId === null ? job.threadId : null;
		if (asked !== null) {
			await this.#post(run, "confidential-thread", () =>
				poster.postToThread(asked, words.replyIn(job.provider)),
			);
		}
		const confidential = await store.confidentialChannel(
			job.requester.platform,
		);
		if (confidential !== null) {
			const link = await this.#link(job);
			await this.#post(run, "confidential", () =>
				poster.postToChannel(
					confidential.channel,
					words.confidential(
						mentionOf(job.requester),
						blockText(triage.summary),
						link,
					),
				),
			);
		} else if (asked === null) {
			console.error(
				`mail job ${job.id} is confidential, but no confidential channel is set on ${job.requester.platform}; it is posted nowhere`,
			);
		}
		await this.#move(run, "confidential");
	}

	/**
	 * Tells the Slack threads of the superseded jobs among `earlier`, other than `continuing` (the one the new job goes on
	 * in, or null when it goes on in none), that no draft follows. Only called on the public path, since a confidential
	 * message must not be hinted at in a public thread. It is recorded as one post of the job, so that it is not repeated
	 * when the job is tried again. A failed post is logged and does not stop the new job.
	 */
	async #tellSupersededElsewhere(
		run: Run,
		earlier: readonly MailJob[],
		continuing: string | null,
	): Promise<void> {
		await this.#post(run, "superseded-told", async () => {
			for (const other of earlier) {
				const threadId = other.threadId;
				if (
					other.status !== "superseded" ||
					threadId === null ||
					threadId === continuing
				) {
					continue;
				}
				try {
					const link = await this.#link(other);
					await this.#deps.poster.postToThread(
						threadId,
						mailReplyWords(other.locale).followedUpElsewhere(link),
					);
				} catch (error) {
					console.error(
						`telling the thread of superseded mail job ${other.id} failed: ${describeError(error)}`,
					);
				}
			}
		});
	}

	/**
	 * Posts the message where it is answered, unless it was posted before, and returns the thread to go on in.
	 *
	 * @throws {PermanentMailError} When its post to the channel was begun before but its thread was not recorded.
	 */
	async #announce(
		run: Run,
		message: MailMessage,
		triage: MailTriage,
		earlier: readonly MailJob[],
	): Promise<string> {
		const { poster } = this.#deps;
		const { job } = run;
		const words = mailReplyWords(job.locale);
		const subject = inlineText(message.subject) || words.noSubject;
		if (job.threadId !== null) {
			if (job.watchId === null) {
				const asked = job.threadId;
				await this.#post(run, "summary", () =>
					poster.postToThread(asked, words.started(subject)),
				);
			}
			return job.threadId;
		}
		const link = await this.#link(job);
		const summary = blockText(triage.summary);
		const before = earlier.findLast(
			(other) =>
				other.threadId !== null && sameChannel(other.channel, job.channel),
		)?.threadId;
		if (before !== undefined && before !== null) {
			await this.#post(run, "summary", () =>
				poster.postToThread(before, words.followedUp(subject, summary, link)),
			);
			return before;
		}
		const posted = await this.#post(run, "summary", () =>
			poster.postToChannel(
				job.channel,
				words.announced(subject, summary, link),
			),
		);
		if (posted === undefined) {
			throw new PermanentMailError(
				"its post was begun before, but the thread it made was not recorded",
			);
		}
		return posted;
	}

	/** Looks at the question of a message waiting for it, in case its settlement was missed; returns whether it waits. */
	async #waitForInvestigation(run: Run): Promise<boolean> {
		const id = run.job.investigationId;
		if (id === null) {
			throw new PermanentMailError("it waits for an investigation never asked");
		}
		const investigation = await this.#deps.investigations.find(id);
		if (investigation === null) {
			throw new PermanentMailError(`its investigation ${id} is not recorded`);
		}
		if (
			investigation.settledAt === null ||
			this.#now() - investigation.settledAt < MISSED_SETTLEMENT_MS
		) {
			return true;
		}
		console.warn(
			`mail job ${run.job.id} missed the settlement (${investigation.status}) of its investigation ${id}`,
		);
		await this.#notInvestigated(run);
		return false;
	}

	/** Ends a message whose question could not be answered, saying so in its thread. */
	async #notInvestigated(run: Run, reason?: string): Promise<void> {
		const { job } = run;
		const threadId = job.threadId;
		if (threadId === null) {
			throw new PermanentMailError("it asked the repo without a thread");
		}
		const words = mailReplyWords(job.locale);
		const link = await this.#link(job);
		await this.#post(run, "unavailable", () =>
			this.#deps.poster.postToThread(
				threadId,
				reason === undefined
					? words.notInvestigated(link)
					: words.notInvestigatedBecause(reason, link),
			),
		);
		await this.#move(run, "failed");
	}

	async #write(run: Run): Promise<void> {
		const { thread } = await this.#read(run);
		if (thread.messages.at(-1)?.fromMe === true) {
			await this.#endReplied(run);
			return;
		}
		const written = await this.#compose(run, thread);
		await this.#move(run, "drafting");
		await this.#save(run, written);
	}

	/** Goes on with a message found at `drafting`, whose draft may have been saved before a crash. */
	async #redraft(run: Run): Promise<void> {
		const { job } = run;
		const existing = await this.#mailbox(job).findReplyDraft(job.requester, {
			messageId: job.messageId,
		});
		if (existing !== null) {
			await this.#drafted(run, existing, null);
			return;
		}
		const { thread } = await this.#read(run);
		if (thread.messages.at(-1)?.fromMe === true) {
			await this.#endReplied(run);
			return;
		}
		await this.#save(run, await this.#compose(run, thread));
	}

	async #compose(run: Run, thread: MailThread): Promise<WrittenMailReply> {
		const { model } = this.#deps;
		const { job } = run;
		run.triage ??= await model.triage({
			thread,
			messageId: job.messageId,
			repo: job.repo,
			locale: job.locale,
			threadId: job.threadId,
		});
		const written = await model.writeReply({
			thread,
			messageId: job.messageId,
			triage: run.triage,
			investigationAnswer: job.investigationAnswer,
			repo: job.repo,
			locale: job.locale,
			threadId: job.threadId,
		});
		if (written.body.trim() === "") {
			throw new PermanentMailError("the model wrote an empty reply");
		}
		return written;
	}

	async #save(run: Run, written: WrittenMailReply): Promise<void> {
		const { job } = run;
		const draft = await this.#mailbox(job).saveReplyDraft(job.requester, {
			messageId: job.messageId,
			body: written.body,
		});
		await this.#drafted(run, draft, written.checks);
	}

	/** Posts the draft's link in the message's thread, and ends it with the draft. */
	async #drafted(
		run: Run,
		draft: SavedMailDraft,
		checks: readonly string[] | null,
	): Promise<void> {
		const { job } = run;
		const threadId = job.threadId;
		if (threadId !== null) {
			const words = mailReplyWords(job.locale);
			await this.#post(run, "draft", () =>
				this.#deps.poster.postToThread(
					threadId,
					checks === null
						? words.draftFound(job.provider, draft.url)
						: words.drafted(
								job.provider,
								draft.url,
								checks.map(blockText).filter((check) => check !== ""),
							),
				),
			);
		}
		await this.#move(run, "drafted", { draft });
	}

	/** Ends a message whose thread's latest message is one the person sent: it was replied to already. */
	async #endReplied(run: Run): Promise<void> {
		const { store, poster } = this.#deps;
		const { job } = run;
		// Not one the triage found needs no reply, so it is kept out of the digest of those.
		await store.markDigested([job.id]);
		const threadId = job.threadId;
		const words = mailReplyWords(job.locale);
		if (threadId !== null) {
			await this.#post(run, "replied", () =>
				poster.postToThread(threadId, words.alreadyReplied),
			);
		}
		await this.#move(run, "not_needed");
	}

	/** Reads the message's thread once per run, and the message in it. */
	async #read(run: Run): Promise<{ thread: MailThread; message: MailMessage }> {
		const { job } = run;
		run.thread ??= await this.#mailbox(job).readThread(
			job.requester,
			job.mailThreadId,
		);
		const message = run.thread.messages.find(
			(each) => each.id === job.messageId,
		);
		if (message === undefined) {
			throw new PermanentMailError("the message is not in its mail thread");
		}
		return { thread: run.thread, message };
	}

	#mailbox(job: MailJob): Mailbox {
		return this.#deps.mailboxes(job.provider);
	}

	/** Moves the held message to `to`; it throws {@link LostMailJobError} when the message was moved by someone else. */
	async #move(
		run: Run,
		to: MailJobStatus,
		changes?: MailJobChanges,
	): Promise<void> {
		const moved = await this.#deps.store.advance({
			id: run.job.id,
			from: run.job.status,
			to,
			lease: run.lease,
			...(changes === undefined ? {} : { changes }),
		});
		if (moved === null) {
			throw new LostMailJobError();
		}
		run.job = moved;
	}

	/**
	 * Sends a post with `send` unless the post `key` was begun for the message before, recording it first; a post whose
	 * sending failed is forgotten again, so that it is sent when the message is tried again.
	 *
	 * @returns What `send` returned, or `undefined` when it was begun before and is not sent.
	 */
	async #post<T>(
		run: Run,
		key: string,
		send: () => Promise<T>,
	): Promise<T | undefined> {
		const { store } = this.#deps;
		const begun = await store.beginPost({
			id: run.job.id,
			lease: run.lease,
			post: key,
		});
		if (begun === "lost") {
			throw new LostMailJobError();
		}
		if (begun === "begun_before") {
			return undefined;
		}
		try {
			return await send();
		} catch (error) {
			try {
				await store.forgetPost({ id: run.job.id, lease: run.lease, post: key });
			} catch (forgetting) {
				console.error(
					`the post ${key} of mail job ${run.job.id} failed and stays recorded as sent: ${describeError(forgetting)}`,
				);
			}
			throw error;
		}
	}

	async #link(job: MailJob): Promise<MailLink> {
		return mailLinkOf(this.#deps.mailboxes, job);
	}

	/** Tries the message again later, or ends it at `failed` and tells where it was going. */
	async #fail(run: Run, error: unknown): Promise<MailJob | null> {
		const { store } = this.#deps;
		const { job } = run;
		if (error instanceof LostMailJobError) {
			return store.findJob(job.id);
		}
		const permanent = isPermanentFailure(error);
		const attempt = job.attempts + 1;
		if (!permanent && attempt < MAX_MAIL_JOB_ATTEMPTS) {
			console.warn(
				`mail job ${job.id} failed at ${job.status} (attempt ${attempt} of ${MAX_MAIL_JOB_ATTEMPTS}); it is tried again: ${describeError(error)}`,
			);
			return (
				(await store.recordFailure({ id: job.id, lease: run.lease })) ??
				store.findJob(job.id)
			);
		}
		console.error(
			`mail job ${job.id} failed at ${job.status}${permanent ? "" : ` after ${attempt} attempts`}; it ends: ${describeError(error)}`,
		);
		try {
			await this.#tellFailure(run);
		} catch (telling) {
			console.error(
				`the failure of mail job ${job.id} could not be posted: ${describeError(telling)}`,
			);
		}
		const ended = await store.advance({
			id: job.id,
			from: run.job.status,
			to: "failed",
			lease: run.lease,
		});
		return ended ?? store.findJob(job.id);
	}

	async #tellFailure(run: Run): Promise<void> {
		const { store, poster } = this.#deps;
		const { job } = run;
		const words = mailReplyWords(job.locale);
		const text = words.failed(await this.#link(job));
		const threadId = job.threadId;
		if (threadId !== null) {
			await this.#post(run, "failure", () =>
				poster.postToThread(threadId, text),
			);
			return;
		}
		if (run.public) {
			await this.#post(run, "failure", () =>
				poster.postToChannel(job.channel, text),
			);
			return;
		}
		const confidential = await store.confidentialChannel(
			job.requester.platform,
		);
		if (confidential === null) {
			console.error(
				`mail job ${job.id} failed before its triage, and no confidential channel is set on ${job.requester.platform} to say so`,
			);
			return;
		}
		await this.#post(run, "failure", () =>
			poster.postToChannel(
				confidential.channel,
				`${mentionOf(job.requester)} ${text}`,
			),
		);
	}
}

/** What {@link advanceOpenMailJobs} did. */
export interface MailJobSweepReport {
	/** The messages it held and moved on. */
	advanced: number;
}

/** The most messages {@link advanceOpenMailJobs} moves on in one sweep, besides those waiting for their question. */
export const MAX_MAIL_JOBS_PER_SWEEP = 10;

/**
 * Moves on the messages still going that no process holds: up to {@link MAX_MAIL_JOBS_PER_SWEEP} of those to triage,
 * write or save, the least recently moved first, and those waiting for a question settled long enough ago that its
 * settlement was missed. The rest wait for the next sweep. Call it from the 5-minute scheduled job, after
 * `patrolMailWatches`.
 *
 * @param deps `now` is Unix epoch milliseconds, defaulting to `Date.now`.
 * @throws If D1 fails to list the messages; a message that fails is handled by `flow.advance` and does not stop the
 *   others.
 */
export async function advanceOpenMailJobs(deps: {
	store: Pick<MailReplyStore, "openJobs">;
	flow: Pick<MailReplyAdvancer, "advance">;
	now?: () => number;
}): Promise<MailJobSweepReport> {
	const now = (deps.now ?? Date.now)();
	const moving = await deps.store.openJobs({
		updatedBefore: now,
		limit: MAX_MAIL_JOBS_PER_SWEEP,
		statuses: ["received", "writing", "drafting"],
	});
	// A message waiting for its question does not change until the question settles, so it would stay first in line.
	const waiting = await deps.store.openJobs({
		updatedBefore: now - INVESTIGATION_TIMEOUT_MS - MISSED_SETTLEMENT_MS,
		limit: MAX_MAIL_JOBS_PER_SWEEP,
		statuses: ["investigating"],
	});
	let advanced = 0;
	for (const job of [...moving, ...waiting]) {
		try {
			if ((await deps.flow.advance(job.id)) !== null) {
				advanced++;
			}
		} catch (error) {
			console.error(
				`moving on mail job ${job.id} failed: ${describeError(error)}`,
			);
		}
	}
	return { advanced };
}

/**
 * Writes the investigator's answer for the model that writes the reply: the answer and each requirement's verdict and
 * reason, without the files and lines it rests on, which the reply must not name.
 */
export function answerForReply(
	result: InvestigatorResult,
	locale: Locale,
): string {
	const words = investigationWords(locale);
	const findings = result.findings.map(
		(finding) =>
			`- ${words.verdicts[finding.verdict]}: ${oneLine(finding.requirement)} — ${oneLine(finding.reason)}`,
	);
	return [result.answer.trim(), findings.join("\n")]
		.filter((part) => part !== "")
		.join("\n\n");
}

/**
 * Returns where a post sends `job`'s person to see its message: its URL in the provider's web mail, in their account,
 * or none for a provider without web mail. When the URL cannot be had (their link is broken), Gmail's is one to its
 * thread in whichever account the browser opens, and another provider's is none. It does not throw.
 */
export async function mailLinkOf(
	mailboxes: Mailboxes,
	job: MailJob,
): Promise<MailLink> {
	try {
		return {
			provider: job.provider,
			url: await mailboxes(job.provider).messageUrl(
				job.requester,
				job.messageId,
			),
		};
	} catch (error) {
		console.warn(
			`the mail link of mail job ${job.id} could not be had: ${describeError(error)}`,
		);
		return {
			provider: job.provider,
			url:
				job.provider === "gmail"
					? `https://mail.google.com/mail/#all/${encodeURIComponent(job.mailThreadId)}`
					: null,
		};
	}
}

function threadOf(job: MailJob): Pick<
	MailJob,
	"requester" | "provider" | "mailThreadId"
> {
	return {
		requester: job.requester,
		provider: job.provider,
		mailThreadId: job.mailThreadId,
	};
}

function isPermanentFailure(error: unknown): boolean {
	if (error instanceof PermanentMailError) {
		return true;
	}
	return (
		error instanceof MailboxError &&
		(error.kind === "messageNotFound" ||
			(error.kind !== "unauthorized" && isMailboxLinkFailure(error)))
	);
}

/**
 * Describes `error` for the logs without its message, which may quote the mail (a model's output, the provider's
 * answer), except for the errors written here, which name none.
 */
export function describeError(error: unknown): string {
	if (error instanceof PermanentMailError) {
		return error.message;
	}
	if (error instanceof MailboxError) {
		return `${error.name} (${error.kind})`;
	}
	if (error instanceof Error) {
		return error.name;
	}
	return typeof error;
}

function sameChannel(a: ChatChannel, b: ChatChannel): boolean {
	return a.platform === b.platform && a.channelId === b.channelId;
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}
