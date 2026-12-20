import { DEFAULT_TIME_ZONE, dayStart } from "../i18n/time-zone";
import { isBusinessDay } from "../meetings/slots";
import type { ChatUser } from "../types";
import { surveyDeskWords } from "./desk-messages";
import { changesWhatIsAsked, type SurveyStore } from "./store";
import {
	MAX_SURVEY_TARGETS,
	type NewSurvey,
	type NewSurveyTarget,
	type SlackNameReader,
	type Survey,
	type SurveyAnswer,
	type SurveyAnswerInput,
	type SurveyAnswerOutcome,
	type SurveyAudience,
	type SurveyAudienceMembers,
	type SurveyCardInput,
	type SurveyChannelMembers,
	type SurveyDesk,
	type SurveyOperationOutcome,
	type SurveyPost,
	type SurveyPoster,
	type SurveyRecipient,
	type SurveyRefusal,
	type SurveyRevision,
	type SurveyStatus,
	type SurveyStatusReport,
	type SurveyTarget,
} from "./types";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const REMIND_BEFORE_MS = 24 * HOUR_MS;
const LONG_ENOUGH_MS = 48 * HOUR_MS;
const OPENS_MS = 9 * HOUR_MS;
// The sweep runs every five minutes, so a reminder due in the last five minutes before 18:00 would be posted after it.
const LAST_REMINDER_MS = 18 * HOUR_MS - 5 * MINUTE_MS;

/**
 * How long a process holds a question while it posts its card or results. One that stops before letting go leaves
 * it to the sweep once this passes, which runs every five minutes.
 */
export const SURVEY_LEASE_MS = 3 * MINUTE_MS;

/**
 * Returns when to remind those who have not answered a question sent at `sentAt` with the deadline `deadlineAt`:
 * 24 hours before the deadline when it is 48 hours or more away, else halfway between. A time outside 9:00–18:00 JST
 * of a business day (a weekday that is not a Japanese day off) moves back to the latest such time before it.
 *
 * @param sentAt When it is sent, in Unix epoch milliseconds, as `deadlineAt` is.
 * @returns The time, before `deadlineAt`, or `null` for no reminder: when the time moved back is before `sentAt`.
 */
export function surveyReminderAt(
	sentAt: number,
	deadlineAt: number,
): number | null {
	const span = deadlineAt - sentAt;
	if (span <= 0) {
		return null;
	}
	const due =
		span >= LONG_ENOUGH_MS
			? deadlineAt - REMIND_BEFORE_MS
			: sentAt + Math.floor(span / 2);
	let day = dayStart(due, DEFAULT_TIME_ZONE);
	const time = due - day;
	if (isBusinessDay(day, DEFAULT_TIME_ZONE) && time >= OPENS_MS) {
		const moved = day + Math.min(time, LAST_REMINDER_MS);
		return moved >= sentAt ? moved : null;
	}
	for (day -= DAY_MS; day + LAST_REMINDER_MS >= sentAt; day -= DAY_MS) {
		if (isBusinessDay(day, DEFAULT_TIME_ZONE)) {
			return day + LAST_REMINDER_MS;
		}
	}
	return null;
}

/** What {@link StoreSurveyDesk} works with. */
export interface SurveyDeskDeps {
	store: SurveyStore;
	poster: SurveyPoster;
	names: SlackNameReader;
	audience: SurveyAudience;
	/** Whether a chat user is an admin of the agent (`AdminCheck`); it does not throw. */
	isAdmin: (user: ChatUser) => Promise<boolean>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * {@link SurveyDesk} over a {@link SurveyStore}: moves one question from its confirmation card to its results, posting
 * its cards with a {@link SurveyPoster}. Also what the sweep (`patrolSurveys`) runs: {@link StoreSurveyDesk.remind},
 * {@link StoreSurveyDesk.resume} and `close` with no one acting.
 *
 * A question is posted at most once: the store's status and lease let one process send or close it, and one taken over
 * from a process that stopped midway is not posted again when that process may have posted it already; its requester
 * is told instead. Rewriting a card is never what fails an operation: a card that could not be rewritten is logged.
 *
 * The methods throw only when the store does, or when what is given does not fit a question (see `SurveyStore`).
 */
export class StoreSurveyDesk implements SurveyDesk {
	readonly #store: SurveyStore;
	readonly #poster: SurveyPoster;
	readonly #names: SlackNameReader;
	readonly #audience: SurveyAudience;
	readonly #isAdmin: (user: ChatUser) => Promise<boolean>;
	readonly #now: () => number;

	constructor(deps: SurveyDeskDeps) {
		this.#store = deps.store;
		this.#poster = deps.poster;
		this.#names = deps.names;
		this.#audience = deps.audience;
		this.#isAdmin = deps.isAdmin;
		this.#now = deps.now ?? Date.now;
	}

	/**
	 * Creates the question at `pending` and posts its confirmation card, naming those asked who are not in its
	 * channel. Its reminder is set from its deadline here; the one given is not used.
	 */
	async draft(input: NewSurvey): Promise<SurveyOperationOutcome> {
		const checked = await this.#checkDraft(input);
		if ("kind" in checked) {
			return checked;
		}
		return this.#postDraft(input, checked.notInChannel, null);
	}

	async replace(input: {
		id: number;
		by: ChatUser;
		survey: NewSurvey;
	}): Promise<SurveyOperationOutcome> {
		const previous = await this.#store.find(input.id);
		if (previous === null) {
			return { kind: "not_found" };
		}
		if (!isRequester(previous, input.by)) {
			return { kind: "forbidden" };
		}
		if (previous.status !== "pending") {
			return { kind: "conflict", survey: previous };
		}
		const survey = { ...input.survey, requester: previous.requester };
		const checked = await this.#checkDraft(survey);
		if ("kind" in checked) {
			return checked;
		}
		return this.#postDraft(survey, checked.notInChannel, previous);
	}

	/**
	 * Sends the pending question `id`. Whom its recipients reach and its channel are read again first: when the people
	 * asked changed, or one of them is not in the channel, a new confirmation card replaces it and nothing is sent.
	 */
	async send(input: {
		id: number;
		by: ChatUser;
	}): Promise<SurveyOperationOutcome> {
		const survey = await this.#store.find(input.id);
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (!isRequester(survey, input.by)) {
			return { kind: "forbidden" };
		}
		if (survey.status !== "pending") {
			return { kind: "conflict", survey };
		}
		if (this.#now() >= survey.deadlineAt) {
			return { kind: "refused", reason: "past_deadline", survey };
		}
		const [recipients, targets] = await Promise.all([
			this.#store.recipients(survey.id),
			this.#store.targets(survey.id),
		]);
		let readings: Map<string, SurveyAudienceMembers>;
		let channel: SurveyChannelMembers | null;
		try {
			[readings, channel] = await Promise.all([
				this.#read(recipients),
				this.#audience.channelMembers(survey.channelId),
			]);
		} catch (error) {
			console.error(`could not read whom the survey ${survey.id} asks`, error);
			return { kind: "refused", reason: "unreadable", survey };
		}
		if (channel === null) {
			return { kind: "refused", reason: "channel_not_public", survey };
		}
		const active = activeIds(targets);
		const removed = new Set(
			targets
				.filter((target) => target.removedAt !== null)
				.map((target) => target.userId),
		);
		const asked: NewSurveyTarget[] =
			recipients.length === 0
				? targets.filter((target) => target.removedAt === null)
				: reached(recipients, readings, removed);
		const refusal = countRefusal(asked.length);
		if (refusal !== null) {
			return { kind: "refused", reason: refusal, survey };
		}
		const changed = !sameMembers(
			asked.map((target) => target.userId),
			active,
		);
		const notInChannel = outsideChannel(
			channel,
			asked.map((target) => target.userId),
		);
		if (changed || notInChannel.length > 0) {
			const redrafted = await this.#postDraft(
				{
					...draftOf(survey),
					recipients,
					targets: asked,
					excluded: [...removed],
				},
				notInChannel,
				survey,
			);
			if (redrafted.kind !== "done") {
				return redrafted;
			}
			return {
				kind: "refused",
				reason: changed ? "audience_changed" : "not_in_channel",
				survey: redrafted.survey,
			};
		}
		const sending = await this.#store.advance({
			id: survey.id,
			from: "pending",
			to: "sending",
			holdMs: SURVEY_LEASE_MS,
		});
		if (sending === null) {
			return this.#conflict(survey);
		}
		return this.#postQuestion(
			sending,
			mentionsOf(recipients, readings, active),
			false,
		);
	}

	async discard(input: {
		id: number;
		by: ChatUser;
	}): Promise<SurveyOperationOutcome> {
		const survey = await this.#store.find(input.id);
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (!isRequester(survey, input.by)) {
			return { kind: "forbidden" };
		}
		const discarded = await this.#store.advance({
			id: survey.id,
			from: "pending",
			to: "discarded",
		});
		if (discarded === null) {
			return this.#conflict(survey);
		}
		await this.#updateConfirmation(discarded);
		return { kind: "done", survey: discarded };
	}

	/**
	 * Records the answer, then rewrites the question card's count and closes the question once everyone still asked
	 * answered. The answer is kept when either of those fails; the sweep closes it then.
	 */
	async answer(input: {
		id: number;
		by: ChatUser;
		answer: SurveyAnswerInput;
	}): Promise<SurveyAnswerOutcome> {
		if (input.by.platform !== "slack") {
			return { kind: "not_target" };
		}
		const outcome = await this.#store.answer({
			id: input.id,
			userId: input.by.userId,
			answer: input.answer,
		});
		if (outcome.kind === "recorded") {
			try {
				await this.#afterAnswers(input.id);
			} catch (error) {
				console.error(
					`could not follow up the answer to the survey ${input.id}`,
					error,
				);
			}
		}
		return outcome;
	}

	/**
	 * Changes the open question `id`. What is asked, how it is answered and how answers are shown change only while no
	 * one asked has answered; otherwise nothing changes and `answered` is returned, for the caller to ask whether to
	 * close it and ask anew. A new deadline sets the reminder again unless one was sent. People taken off are no
	 * longer reminded nor counted; people to add get a confirmation card, and until its 加える is pressed the question is
	 * not closed for everyone asked having answered, only at its deadline or when told to. When the card cannot be
	 * posted, it is no longer waited on.
	 */
	async revise(input: {
		id: number;
		by: ChatUser;
		revision: SurveyRevision;
	}): Promise<SurveyOperationOutcome> {
		const survey = await this.#store.find(input.id);
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (!(await this.#mayManage(survey, input.by))) {
			return { kind: "forbidden" };
		}
		if (survey.status !== "open") {
			return { kind: "conflict", survey };
		}
		const { revision } = input;
		const now = this.#now();
		if (revision.deadlineAt !== undefined && revision.deadlineAt <= now) {
			return { kind: "refused", reason: "past_deadline", survey };
		}
		const asksAnew = changesWhatIsAsked(revision);
		if (asksAnew && (await this.#store.answers(survey.id)).length > 0) {
			return { kind: "refused", reason: "answered", survey };
		}
		const active = activeIds(await this.#store.targets(survey.id));
		const removing = unique(revision.removeTargets ?? []).filter((userId) =>
			active.includes(userId),
		);
		const remaining = active.filter((userId) => !removing.includes(userId));
		const adding = unique(revision.addTargets ?? []).filter(
			(userId) => userId !== "" && !active.includes(userId),
		);
		const refusal = countRefusal(remaining.length + adding.length);
		if (remaining.length === 0) {
			return { kind: "refused", reason: "no_targets", survey };
		}
		if (refusal !== null) {
			return { kind: "refused", reason: refusal, survey };
		}
		const change: SurveyRevision = {
			question: revision.question,
			answerType: revision.answerType,
			options: revision.options,
			visibility: revision.visibility,
			deadlineAt: revision.deadlineAt,
			remindAt:
				revision.remindAt === undefined
					? remindAtAfter(survey, revision.deadlineAt, this.#now())
					: revision.remindAt,
			removeTargets: removing.length > 0 ? removing : undefined,
		};
		const changes = Object.values(change).some((value) => value !== undefined);
		let revised = survey;
		if (changes || adding.length > 0) {
			// The people to add are waited on in the change that takes others off, so that taking off the last one who
			// had not answered does not close it before the card adding them is pressed.
			const changed = await this.#store.revise({
				id: survey.id,
				revision: change,
				awaiting: adding,
			});
			if (changed === null) {
				const current = await this.#store.find(survey.id);
				if (current === null) {
					return { kind: "not_found" };
				}
				if (
					current.status === "open" &&
					asksAnew &&
					(await this.#store.answers(survey.id)).length > 0
				) {
					return { kind: "refused", reason: "answered", survey: current };
				}
				return { kind: "conflict", survey: current };
			}
			revised = changed;
			if (changes) {
				await this.#updateQuestion(revised);
			}
		}
		if (adding.length > 0) {
			try {
				await this.#poster.postAdditionConfirmation({
					...(await this.#card(revised, undefined, adding)),
					userIds: adding,
				});
			} catch (error) {
				console.error(
					`could not post the card adding people to the survey ${survey.id}`,
					error,
				);
				await this.#store.stopAwaiting({ id: survey.id, userIds: adding });
				return { kind: "failed", reason: reasonOf(error) };
			}
		}
		if (removing.length > 0) {
			const closed = await this.#closeIfAllAnswered(revised);
			if (closed !== null) {
				return { kind: "done", survey: closed };
			}
		}
		return { kind: "done", survey: revised };
	}

	async add(input: {
		id: number;
		by: ChatUser;
		userIds: string[];
	}): Promise<SurveyOperationOutcome> {
		const survey = await this.#store.find(input.id);
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (!(await this.#mayManage(survey, input.by))) {
			return { kind: "forbidden" };
		}
		if (survey.status !== "open") {
			return { kind: "conflict", survey };
		}
		const now = this.#now();
		if (now >= survey.deadlineAt) {
			return { kind: "refused", reason: "past_deadline", survey };
		}
		const targets = await this.#store.targets(survey.id);
		const active = activeIds(targets);
		const requested = unique(input.userIds).filter((userId) => userId !== "");
		const adding = requested.filter((userId) => !active.includes(userId));
		const untold = targets
			.filter(
				(target) =>
					target.removedAt === null &&
					target.notifiedAt === null &&
					requested.includes(target.userId),
			)
			.map((target) => target.userId);
		if (adding.length === 0 && untold.length === 0) {
			return { kind: "done", survey };
		}
		let revised = survey;
		if (adding.length > 0) {
			// A refused addition must not keep the survey waiting for people who will never be added.
			const refuse = async (
				reason: SurveyRefusal,
			): Promise<SurveyOperationOutcome> => {
				await this.#store.stopAwaiting({ id: survey.id, userIds: adding });
				return { kind: "refused", reason, survey };
			};
			const refusal = countRefusal(active.length + adding.length);
			if (refusal !== null) {
				return refuse(refusal);
			}
			let channel: SurveyChannelMembers | null;
			try {
				channel = await this.#audience.channelMembers(survey.channelId);
			} catch (error) {
				console.error(
					`could not read the channel of the survey ${survey.id}`,
					error,
				);
				return refuse("unreadable");
			}
			if (channel === null) {
				return refuse("channel_not_public");
			}
			if (outsideChannel(channel, adding).length > 0) {
				return refuse("not_in_channel");
			}
			const changed = await this.#store.revise({
				id: survey.id,
				revision: { addTargets: adding },
			});
			if (changed === null) {
				return this.#conflict(survey);
			}
			revised = changed;
		}
		// Marked before posting, so that two presses at once tell each person once.
		const told = await this.#store.markNotified({
			id: survey.id,
			userIds: [...adding, ...untold],
			at: now,
		});
		if (adding.length > 0) {
			await this.#updateQuestion(revised);
		}
		if (told.length > 0) {
			try {
				await this.#poster.postAddition({ survey: revised, userIds: told });
			} catch (error) {
				console.error(
					`could not tell the people added to the survey ${survey.id}`,
					error,
				);
				await this.#store.unmarkNotified({
					id: survey.id,
					userIds: told,
					at: now,
				});
				return { kind: "failed", reason: reasonOf(error), added: true };
			}
		}
		return { kind: "done", survey: revised };
	}

	async status(input: {
		id: number;
		by: ChatUser;
	}): Promise<SurveyStatusReport | null> {
		const survey = await this.#store.find(input.id);
		if (survey === null || !(await this.#mayManage(survey, input.by))) {
			return null;
		}
		const [recipients, targets, answers] = await Promise.all([
			this.#store.recipients(survey.id),
			this.#store.targets(survey.id),
			this.#store.answers(survey.id),
		]);
		return {
			survey,
			recipients,
			targets,
			answers: survey.visibility === "aggregate" ? anonymous(answers) : answers,
			answeredUserIds: answeredOf(targets, answers),
		};
	}

	/**
	 * Closes the open question `id` and posts its results once. With `aggregate`, the answers are then forgotten. When
	 * the results could not be posted, its requester is told and it is closed all the same.
	 *
	 * What closes it with no one acting says why, so that a question changed since it was read stays open:
	 * `deadlineBy` closes it only while its deadline is at or before that time, and `allAnswered` only when everyone
	 * still asked answered and no card adding people waits to be pressed, read again right before it closes. Otherwise
	 * `conflict` is returned with it as it is.
	 */
	async close(input: {
		id: number;
		by: ChatUser | null;
		deadlineBy?: number;
		allAnswered?: boolean;
	}): Promise<SurveyOperationOutcome> {
		const survey = await this.#store.find(input.id);
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (input.by !== null && !(await this.#mayManage(survey, input.by))) {
			return { kind: "forbidden" };
		}
		if (survey.status !== "open") {
			return { kind: "conflict", survey };
		}
		if (input.allAnswered === true && !(await this.#allAnswered(survey.id))) {
			return { kind: "conflict", survey };
		}
		const closing = await this.#store.advance({
			id: survey.id,
			from: "open",
			to: "closing",
			holdMs: SURVEY_LEASE_MS,
			deadlineBy: input.deadlineBy,
		});
		if (closing === null) {
			return this.#conflict(survey);
		}
		return { kind: "done", survey: await this.#finishClosing(closing) };
	}

	async cancel(input: {
		id: number;
		by: ChatUser;
	}): Promise<SurveyOperationOutcome> {
		const survey = await this.#store.find(input.id);
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (!(await this.#mayManage(survey, input.by))) {
			return { kind: "forbidden" };
		}
		const cancelled = await this.#store.advance({
			id: survey.id,
			from: "open",
			to: "cancelled",
		});
		if (cancelled === null) {
			return this.#conflict(survey);
		}
		await this.#updateQuestion(cancelled);
		return { kind: "done", survey: cancelled };
	}

	/**
	 * Sends the reminder of the open question `id` once, mentioning only those still asked who have not answered;
	 * nothing is posted when everyone has. A reminder that fails to post is not tried again.
	 *
	 * @returns Whether a reminder was posted.
	 */
	async remind(id: number): Promise<boolean> {
		const survey = await this.#store.find(id);
		if (survey === null || survey.status !== "open") {
			return false;
		}
		if (!(await this.#store.markReminded(id))) {
			return false;
		}
		const [targets, answers] = await Promise.all([
			this.#store.targets(id),
			this.#store.answers(id),
		]);
		const answered = new Set(answers.map((answer) => answer.userId));
		const userIds = activeIds(targets).filter(
			(userId) => !answered.has(userId),
		);
		if (userIds.length === 0) {
			return false;
		}
		try {
			await this.#poster.postReminder({ survey, userIds });
		} catch (error) {
			console.error(`could not remind of the survey ${id}`, error);
			return false;
		}
		return true;
	}

	/**
	 * Takes over the question `survey` left at `sending` or `closing` by a process that stopped, and finishes it: posts
	 * what that process did not begin posting, or, when it may have posted it already, ends it without posting again
	 * and tells its requester. A question card due after its deadline is not posted.
	 *
	 * @returns The question as it now is, or `null` when another process holds it or it moved on.
	 */
	async resume(survey: Survey): Promise<Survey | null> {
		const claimed = await this.#store.claim({
			id: survey.id,
			leaseMs: SURVEY_LEASE_MS,
		});
		if (claimed === null) {
			return null;
		}
		if (claimed.status === "closing") {
			return this.#finishClosing(claimed);
		}
		const [recipients, targets] = await Promise.all([
			this.#store.recipients(claimed.id),
			this.#store.targets(claimed.id),
		]);
		let readings: Map<string, SurveyAudienceMembers> | null = null;
		try {
			readings = await this.#read(recipients);
		} catch (error) {
			console.error(
				`could not read whom the survey ${claimed.id} asks; mentioning each person`,
				error,
			);
		}
		const outcome = await this.#postQuestion(
			claimed,
			mentionsOf(recipients, readings, activeIds(targets)),
			true,
		);
		return outcome.kind === "done" || outcome.kind === "conflict"
			? outcome.survey
			: await this.#store.find(claimed.id);
	}

	async #checkDraft(
		input: NewSurvey,
	): Promise<
		| { notInChannel: string[] }
		| Extract<SurveyOperationOutcome, { kind: "refused" }>
	> {
		const asked = unique(input.targets.map((target) => target.userId));
		const refusal = countRefusal(asked.length);
		if (refusal !== null) {
			return { kind: "refused", reason: refusal };
		}
		if (input.deadlineAt <= this.#now()) {
			return { kind: "refused", reason: "past_deadline" };
		}
		let channel: SurveyChannelMembers | null;
		try {
			channel = await this.#audience.channelMembers(input.channelId);
		} catch (error) {
			console.error(`could not read the members of ${input.channelId}`, error);
			return { kind: "refused", reason: "unreadable" };
		}
		if (channel === null) {
			return { kind: "refused", reason: "channel_not_public" };
		}
		return { notInChannel: outsideChannel(channel, asked) };
	}

	/**
	 * Creates `input` at `pending` and posts its confirmation card; then ends `previous`, if any, as `superseded` and
	 * rewrites its card, so that its 送る sends nothing. The new card is posted before the old one ends, so that a
	 * failure leaves the old one standing; when the old one was sent or discarded meanwhile, the new one is discarded.
	 */
	async #postDraft(
		input: NewSurvey,
		notInChannel: readonly string[],
		previous: Survey | null,
	): Promise<SurveyOperationOutcome> {
		const created = await this.#store.create({
			...input,
			remindAt: surveyReminderAt(this.#now(), input.deadlineAt),
		});
		let post: SurveyPost;
		try {
			post = await this.#poster.postConfirmation(
				await this.#card(created, notInChannel),
			);
		} catch (error) {
			console.error(
				`could not post the confirmation card of the survey ${created.id}`,
				error,
			);
			await this.#store.advance({
				id: created.id,
				from: "pending",
				to: "discarded",
			});
			return { kind: "failed", reason: reasonOf(error) };
		}
		const recorded =
			(await this.#store.setConfirmationMessage({
				id: created.id,
				messageId: post.messageId,
			})) ?? created;
		if (previous === null) {
			return { kind: "done", survey: recorded };
		}
		const superseded = await this.#store.advance({
			id: previous.id,
			from: "pending",
			to: "superseded",
		});
		if (superseded === null) {
			const discarded = await this.#store.advance({
				id: created.id,
				from: "pending",
				to: "discarded",
			});
			await this.#updateConfirmation(discarded ?? recorded);
			return this.#conflict(previous);
		}
		await this.#updateConfirmation(superseded);
		return { kind: "done", survey: recorded };
	}

	/**
	 * Posts the question card of `sending`, which this process holds, mentioning `mentions`, and opens it. Nothing is
	 * posted when a process began posting it before; when `resumed`, nor past its deadline. Its requester is told when
	 * it went out or may have, but not to this process's caller.
	 */
	async #postQuestion(
		sending: Survey,
		mentions: SurveyRecipient[],
		resumed: boolean,
	): Promise<SurveyOperationOutcome> {
		const lease = leaseOf(sending);
		const words = surveyDeskWords(sending.locale);
		let card: SurveyCardInput;
		try {
			card = await this.#card(sending);
		} catch (error) {
			await this.#store.release({ id: sending.id, lease });
			throw error;
		}
		if (
			!(await this.#store.markPosting({
				id: sending.id,
				lease,
				post: "question",
			}))
		) {
			const failed = await this.#advanceHeld(sending, "failed");
			await this.#updateConfirmation(failed ?? sending);
			const text = words.questionUnknown(sending.channelId);
			await this.#notice(failed ?? sending, text);
			return { kind: "failed", reason: text };
		}
		if (resumed && this.#now() >= sending.deadlineAt) {
			const failed = (await this.#advanceHeld(sending, "failed")) ?? sending;
			await this.#updateConfirmation(failed);
			await this.#notice(failed, words.questionLate(sending.channelId));
			return { kind: "refused", reason: "past_deadline", survey: failed };
		}
		let post: SurveyPost;
		try {
			post = await this.#poster.postQuestion({ ...card, mentions });
		} catch (error) {
			console.error(
				`could not post the question card of the survey ${sending.id}`,
				error,
			);
			const failed = await this.#advanceHeld(sending, "failed");
			await this.#updateConfirmation(failed ?? sending);
			if (resumed) {
				await this.#notice(
					failed ?? sending,
					words.postFailed(reasonOf(error)),
				);
			}
			return { kind: "failed", reason: reasonOf(error) };
		}
		const open = await this.#advanceHeld(sending, "open", post, mentions);
		if (open === null) {
			console.error(
				`the survey ${sending.id} was posted, but another process moved it before it was opened`,
			);
			return this.#conflict(sending);
		}
		const sentAt = open.sentAt ?? this.#now();
		await this.#store.markNotified({
			id: open.id,
			userIds: activeIds(card.targets),
			at: sentAt,
		});
		const remindAt = surveyReminderAt(sentAt, open.deadlineAt);
		let scheduled = open;
		if (remindAt !== open.remindAt) {
			const revision = { remindAt };
			scheduled = (await this.#store.revise({ id: open.id, revision })) ?? open;
		}
		await this.#updateConfirmation(scheduled);
		return { kind: "done", survey: scheduled };
	}

	/**
	 * Posts the results of `closing`, which this process holds, unless a process began posting them before, and closes
	 * it. Its requester is told when the results did not go out or may not have.
	 */
	async #finishClosing(closing: Survey): Promise<Survey> {
		const lease = leaseOf(closing);
		const words = surveyDeskWords(closing.locale);
		let card: SurveyCardInput;
		let answers: SurveyAnswer[];
		try {
			[card, answers] = await Promise.all([
				this.#card(closing),
				this.#store.answers(closing.id),
			]);
		} catch (error) {
			await this.#store.release({ id: closing.id, lease });
			throw error;
		}
		const posting = await this.#store.markPosting({
			id: closing.id,
			lease,
			post: "results",
		});
		let failure: string | null = posting ? null : words.resultsUnknown;
		if (posting) {
			try {
				await this.#poster.postResults({ ...card, answers });
			} catch (error) {
				console.error(
					`could not post the results of the survey ${closing.id}`,
					error,
				);
				failure = words.resultsFailed(reasonOf(error));
			}
		}
		const closed = await this.#advanceHeld(closing, "closed");
		if (closed === null) {
			console.error(
				`another process moved the survey ${closing.id} while its results were posted`,
			);
			return (await this.#store.find(closing.id)) ?? closing;
		}
		if (failure === null && closed.visibility === "aggregate") {
			await this.#store.forgetAnswers(closed.id);
		}
		await this.#updateQuestion(closed, { ...card, survey: closed });
		if (failure !== null) {
			await this.#notice(closed, failure);
		}
		return closed;
	}

	/** Reads the question and closes it when everyone still asked answered, as answering and taking people off do. */
	async #afterAnswers(id: number): Promise<void> {
		const survey = await this.#store.find(id);
		if (survey === null || survey.status !== "open") {
			return;
		}
		await this.#updateQuestion(survey);
		await this.#closeIfAllAnswered(survey);
	}

	async #closeIfAllAnswered(survey: Survey): Promise<Survey | null> {
		const outcome = await this.close({
			id: survey.id,
			by: null,
			allAnswered: true,
		});
		return outcome.kind === "done" ? outcome.survey : null;
	}

	/** Whether everyone still asked by the question `id` answered and no card adding people to it waits to be pressed. */
	async #allAnswered(id: number): Promise<boolean> {
		const [targets, answers, awaiting] = await Promise.all([
			this.#store.targets(id),
			this.#store.answers(id),
			this.#store.awaitingAdditions(id),
		]);
		const active = activeIds(targets);
		return (
			awaiting.length === 0 &&
			active.length > 0 &&
			answeredOf(targets, answers).length >= active.length
		);
	}

	/**
	 * Moves `survey`, which this process held, to `to`. A lease that ran out while it posted no longer holds it, but no
	 * other process took it over then, so it moves without one.
	 */
	async #advanceHeld(
		survey: Survey,
		to: SurveyStatus,
		questionPost?: SurveyPost,
		mentions?: readonly SurveyRecipient[],
	): Promise<Survey | null> {
		const move = {
			id: survey.id,
			from: survey.status,
			to,
			questionPost,
			mentions,
		};
		return (
			(await this.#store.advance({ ...move, lease: leaseOf(survey) })) ??
			(await this.#store.advance(move))
		);
	}

	async #read(
		recipients: SurveyRecipient[],
	): Promise<Map<string, SurveyAudienceMembers>> {
		const readings = await Promise.all(
			recipients.map((recipient) => this.#audience.members(recipient)),
		);
		return new Map(
			recipients.map((recipient, index) => [keyOf(recipient), readings[index]]),
		);
	}

	async #card(
		survey: Survey,
		notInChannel?: readonly string[],
		alsoNamed: readonly string[] = [],
	): Promise<SurveyCardInput> {
		const [recipients, targets, answers] = await Promise.all([
			this.#store.recipients(survey.id),
			this.#store.targets(survey.id),
			this.#store.answers(survey.id),
		]);
		let names: Map<string, string>;
		try {
			names = await this.#names.names(
				unique([
					survey.requester.userId,
					...targets.map((target) => target.userId),
					...alsoNamed,
				]),
			);
		} catch (error) {
			console.error(
				`could not read the names for the survey ${survey.id}`,
				error,
			);
			names = new Map();
		}
		return {
			survey,
			recipients,
			targets,
			names,
			answeredUserIds: answeredOf(targets, answers),
			...(notInChannel === undefined || notInChannel.length === 0
				? {}
				: { notInChannel }),
		};
	}

	async #updateConfirmation(survey: Survey): Promise<void> {
		if (survey.confirmationMessageId === null) {
			return;
		}
		try {
			await this.#poster.updateConfirmation({
				...(await this.#card(survey)),
				messageId: survey.confirmationMessageId,
			});
		} catch (error) {
			console.error(
				`could not rewrite the confirmation card of the survey ${survey.id}`,
				error,
			);
		}
	}

	async #updateQuestion(survey: Survey, read?: SurveyCardInput): Promise<void> {
		if (survey.questionPost === null) {
			return;
		}
		try {
			const [card, sentMentions] = await Promise.all([
				read ?? this.#card(survey),
				this.#store.questionMentions(survey.id),
			]);
			await this.#poster.updateQuestion({ ...card, sentMentions });
		} catch (error) {
			console.error(
				`could not rewrite the question card of the survey ${survey.id}`,
				error,
			);
		}
	}

	async #notice(survey: Survey, text: string): Promise<void> {
		try {
			await this.#poster.postNotice({ survey, text });
		} catch (error) {
			console.error(
				`could not tell the requester of the survey ${survey.id}: ${text}`,
				error,
			);
		}
	}

	async #mayManage(survey: Survey, by: ChatUser): Promise<boolean> {
		return isRequester(survey, by) || (await this.#isAdmin(by));
	}

	async #conflict(survey: Survey): Promise<SurveyOperationOutcome> {
		const current = await this.#store.find(survey.id);
		return current === null
			? { kind: "not_found" }
			: { kind: "conflict", survey: current };
	}
}

function isRequester(survey: Survey, by: ChatUser): boolean {
	return (
		survey.requester.platform === by.platform &&
		survey.requester.userId === by.userId
	);
}

function leaseOf(survey: Survey): string {
	if (survey.lease === null) {
		throw new Error(`the survey ${survey.id} is not held`);
	}
	return survey.lease.token;
}

/** Returns the refusal for asking `count` people, or `null` when that many may be asked. */
function countRefusal(count: number): SurveyRefusal | null {
	if (count === 0) {
		return "no_targets";
	}
	return count > MAX_SURVEY_TARGETS ? "too_many_targets" : null;
}

/**
 * Returns the new reminder for a deadline moved to `deadlineAt` at `now`, or `undefined` to leave it as it is.
 * A reminder that would fall before `now` is dropped (`null`), as it would go out outside business hours.
 */
function remindAtAfter(
	survey: Survey,
	deadlineAt: number | undefined,
	now: number,
): number | null | undefined {
	if (deadlineAt === undefined) {
		return undefined;
	}
	if (survey.remindedAt === null) {
		const at = surveyReminderAt(survey.sentAt ?? survey.createdAt, deadlineAt);
		return at !== null && at < now ? null : at;
	}
	// It was reminded already, and is reminded once; only a reminder the new deadline comes before has to go.
	return survey.remindAt !== null && survey.remindAt >= deadlineAt
		? null
		: undefined;
}

function draftOf(survey: Survey): Omit<NewSurvey, "recipients" | "targets"> {
	return {
		requester: survey.requester,
		threadId: survey.threadId,
		channelId: survey.channelId,
		question: survey.question,
		answerType: survey.answerType,
		options: survey.options,
		visibility: survey.visibility,
		deadlineAt: survey.deadlineAt,
		remindAt: survey.remindAt,
		locale: survey.locale,
		timeZone: survey.timeZone,
	};
}

/**
 * Returns whom `recipients` reach by `readings`, each once with the first recipient they are in, leaving out
 * `removed`.
 */
function reached(
	recipients: SurveyRecipient[],
	readings: ReadonlyMap<string, SurveyAudienceMembers>,
	removed: ReadonlySet<string>,
): NewSurveyTarget[] {
	const seen = new Set<string>();
	const asked: NewSurveyTarget[] = [];
	for (const recipient of recipients) {
		for (const userId of readings.get(keyOf(recipient))?.members ?? []) {
			if (!seen.has(userId) && !removed.has(userId)) {
				seen.add(userId);
				asked.push({ userId, via: recipient });
			}
		}
	}
	return asked;
}

/**
 * Returns whom the question card mentions: a user group itself when every member it reaches is asked, and everyone
 * else asked one by one. A channel is never mentioned itself, as that would reach everyone in the channel it is
 * posted in. Without `readings`, everyone is mentioned one by one.
 */
function mentionsOf(
	recipients: SurveyRecipient[],
	readings: ReadonlyMap<string, SurveyAudienceMembers> | null,
	active: string[],
): SurveyRecipient[] {
	const asked = new Set(active);
	const covered = new Set<string>();
	const mentions: SurveyRecipient[] = [];
	for (const recipient of recipients) {
		const reading = readings?.get(keyOf(recipient));
		if (
			recipient.kind === "usergroup" &&
			reading !== undefined &&
			reading.whole &&
			reading.members.length > 0 &&
			reading.members.every((userId) => asked.has(userId))
		) {
			mentions.push(recipient);
			for (const userId of reading.members) {
				covered.add(userId);
			}
		}
	}
	for (const userId of active) {
		if (!covered.has(userId)) {
			mentions.push({ kind: "user", id: userId });
		}
	}
	return mentions;
}

/**
 * Returns those of `userIds` who are not in `channel`, for refusing to ask them there. When its members were not all
 * read it returns none, as one missing from them may be in it: refusing then would stop a question in a large workspace
 * for people who are there.
 */
function outsideChannel(
	channel: SurveyChannelMembers,
	userIds: readonly string[],
): string[] {
	if (!channel.complete) {
		return [];
	}
	const inChannel = new Set(channel.members);
	return userIds.filter((userId) => !inChannel.has(userId));
}

function keyOf(recipient: SurveyRecipient): string {
	return `${recipient.kind}:${recipient.id}`;
}

function activeIds(targets: readonly SurveyTarget[]): string[] {
	return targets
		.filter((target) => target.removedAt === null)
		.map((target) => target.userId);
}

/** Returns who of those still asked by `targets` answered, in the order they are asked. */
function answeredOf(
	targets: readonly SurveyTarget[],
	answers: readonly SurveyAnswer[],
): string[] {
	const answered = new Set(answers.map((answer) => answer.userId));
	return activeIds(targets).filter((userId) => answered.has(userId));
}

/** Returns `answers` with no person tied to them: no user ID, in the order of what was answered. */
function anonymous(answers: readonly SurveyAnswer[]): SurveyAnswer[] {
	return answers
		.map((answer) => ({ ...answer, userId: "", answeredAt: 0 }))
		.sort((a, b) => {
			const left = JSON.stringify([a.choices, a.text]);
			const right = JSON.stringify([b.choices, b.text]);
			return left < right ? -1 : left > right ? 1 : 0;
		});
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
	const left = new Set(a);
	const right = new Set(b);
	return left.size === right.size && [...left].every((id) => right.has(id));
}

function unique(values: readonly string[]): string[] {
	return [...new Set(values)];
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
