import { Agent, getAgentByName } from "agents";
import type { ApprovalChat } from "../approvals/poster";
import type { BookingActionPayload } from "../bookings/card";
import type { BookingOutcome } from "../bookings/desk";
import type { CalendarChangeActionPayload } from "../calendar-changes/card";
import type { CalendarChangeOutcome } from "../calendar-changes/desk";
import type { ChecklistChat } from "../checklists/slack";
import type { ConversationTurn } from "../conversation/conversation";
import type { DecisionActionPayload } from "../decisions/card";
import type { DecisionOutcome } from "../decisions/desk";
import type { Locale } from "../i18n/locale";
import type {
	ImageDetails,
	ImageDraft,
	ImageForm,
	ImageRequestOutcome,
	ImageRequestRecord,
} from "../images/store";
import type { ImageUse } from "../images/uses";
import { workersImapConnect } from "../imap/socket";
import type { MeetingPrepPress } from "../meeting-prep/actions";
import type { MeetingPrepActionPayload } from "../meeting-prep/card";
import type { MeetingActionPayload } from "../meetings/card";
import type { MeetingOutcome } from "../meetings/desk";
import { rescheduleLapsedNotices } from "../notices/notices";
import { NoticeStore } from "../notices/store";
import type { PlannerWebhook } from "../planner/types";
import type { HandoverActionPayload } from "../progress/card";
import type { HandoverOutcome } from "../progress/desk";
import type { QuestionActionPayload } from "../questions/card";
import type { AnswerOutcome } from "../questions/desk";
import {
	planReminders,
	type ReminderCard,
	type ReminderTarget,
} from "../reminders/reminders";
import type { SurveyChat } from "../surveys/poster";
import type {
	ChatUser,
	Env,
	IssueThreadLink,
	ThreadFile,
	ThreadGitHubEvent,
	ThreadPost,
	UnattendedRunInput,
	WorkflowResultEnvelope,
} from "../types";
import { INGRESS_NAME } from "./ingress-name";
import { migrateThreadSchema, type SqlRun } from "./thread-schema";
import {
	type NoticePayload,
	type ThreadReply,
	ThreadSession,
} from "./thread-session";

/** The method the reminders' schedules call. */
const REMINDER_CALLBACK = "sendReminder";

/** The method the notices' schedules call. */
const NOTICE_CALLBACK = "sendNotice";

/**
 * The Agent that holds one chat thread's state: its requests, the planner's questions, the workflows' decisions,
 * the handovers, what has been told of its runs and its bookings (see {@link migrateThreadSchema} for the tables).
 *
 * It runs as a sub-agent of `IngressAgent`, named by the Chat SDK thread ID, and is reached only through it; it
 * has no binding of its own and must stay exported from the Worker entry. The schema is migrated on start,
 * before any method runs in the instance, and the reminders users set that lost their schedule are scheduled
 * again then (`rescheduleLapsedNotices`). Each method forwards to the same method of {@link ThreadSession};
 * they take and return plain data, since they cross an RPC boundary.
 *
 * Remembering a question or decision card schedules its reminders here (`this.schedule`, kept in the Agent's
 * SQLite across restarts), and so does the conversation's `request` for the end of a postponement by `pause_reminders`. When
 * one wakes up, {@link sendReminder} posts it through the ingress Agent, which owns the chat adapter. Notices
 * other than those reminders are scheduled through `ThreadSessionDeps.scheduleNotice` and reach
 * {@link sendNotice} the same way.
 */
export class ThreadAgent extends Agent<Env> {
	#session: ThreadSession | undefined;

	async onStart(): Promise<void> {
		const run = this.#sql();
		this.ctx.storage.transactionSync(() => migrateThreadSchema(run));
		// Over a store of its own rather than the session, which needs the Agent's name.
		const rescheduled = await rescheduleLapsedNotices({
			store: new NoticeStore(run),
			scheduleNotice: (at, payload) => this.#scheduleNotice(at, payload),
			hasSchedule: async (scheduleId) =>
				(await this.getSchedule(scheduleId)) !== undefined,
		});
		if (rescheduled.length > 0) {
			console.warn(
				`reminders ${rescheduled.join(", ")} had lost their schedule; scheduled again`,
			);
		}
	}

	/** See {@link ThreadSession.locale}. */
	locale(): Locale {
		return this.#threadSession().locale();
	}

	/** See {@link ThreadSession.converse}. */
	converse(turn: ConversationTurn): Promise<ThreadReply> {
		return this.#threadSession().converse(turn);
	}

	/** See {@link ThreadSession.runUnattended}; the ingress Agent runs the API's turns through this. */
	runUnattended(input: UnattendedRunInput): Promise<string | null> {
		return this.#threadSession().runUnattended(input);
	}

	/** See {@link ThreadSession.rememberCard}; schedules the card's reminders when it waits for answers. */
	async rememberCard(requestId: number, messageId: string): Promise<void> {
		await this.#scheduleReminders(
			this.#threadSession().rememberCard(requestId, messageId),
		);
	}

	/** See {@link ThreadSession.rememberDecisionCard}; schedules the card's reminders while it is undecided. */
	async rememberDecisionCard(
		decisionId: number,
		messageId: string,
	): Promise<void> {
		await this.#scheduleReminders(
			await this.#threadSession().rememberDecisionCard(decisionId, messageId),
		);
	}

	/** See {@link ThreadSession.rememberHandoverCard}. */
	rememberHandoverCard(handoverId: number, messageId: string): void {
		this.#threadSession().rememberHandoverCard(handoverId, messageId);
	}

	/** See {@link ThreadSession.rememberBookingCard}. */
	rememberBookingCard(bookingId: string, messageId: string): void {
		this.#threadSession().rememberBookingCard(bookingId, messageId);
	}

	/** See {@link ThreadSession.pressBookingButton}. */
	pressBookingButton(
		payload: BookingActionPayload,
		user: ChatUser,
		origin: string | null,
	): Promise<BookingOutcome> {
		return this.#threadSession().pressBookingButton(payload, user, origin);
	}

	/** See {@link ThreadSession.rememberMeetingCard}. */
	rememberMeetingCard(proposalId: number, messageId: string): void {
		this.#threadSession().rememberMeetingCard(proposalId, messageId);
	}

	/** See {@link ThreadSession.pressMeetingButton}. */
	pressMeetingButton(
		payload: MeetingActionPayload,
		user: ChatUser,
	): Promise<MeetingOutcome> {
		return this.#threadSession().pressMeetingButton(payload, user);
	}

	/** See {@link ThreadSession.rememberCalendarChangeCard}. */
	rememberCalendarChangeCard(changeId: number, messageId: string): void {
		this.#threadSession().rememberCalendarChangeCard(changeId, messageId);
	}

	/** See {@link ThreadSession.pressCalendarChangeButton}. */
	pressCalendarChangeButton(
		payload: CalendarChangeActionPayload,
		user: ChatUser,
	): Promise<CalendarChangeOutcome> {
		return this.#threadSession().pressCalendarChangeButton(payload, user);
	}

	/** See {@link ThreadSession.pressMeetingPrepButton}. */
	pressMeetingPrepButton(
		payload: MeetingPrepActionPayload,
		user: ChatUser,
	): MeetingPrepPress {
		return this.#threadSession().pressMeetingPrepButton(payload, user);
	}

	/** See {@link ThreadSession.rememberImageCard}. */
	rememberImageCard(requestId: number, messageId: string): void {
		this.#threadSession().rememberImageCard(requestId, messageId);
	}

	/** See {@link ThreadSession.rememberImages}. */
	rememberImages(
		files: readonly ThreadFile[],
		drawn: { use: ImageUse; caption: string },
	): void {
		this.#threadSession().rememberImages(files, drawn);
	}

	/** See {@link ThreadSession.imageRequest}. */
	imageRequest(requestId: number): Promise<ImageForm | null> {
		return this.#threadSession().imageRequest(requestId);
	}

	/** See {@link ThreadSession.completeImageRequest}. */
	completeImageRequest(
		requestId: number,
		details: ImageDetails,
		user: ChatUser,
	): Promise<ImageRequestOutcome> {
		return this.#threadSession().completeImageRequest(requestId, details, user);
	}

	/** See {@link ThreadSession.writeImageDraft}. */
	writeImageDraft(
		requestId: number,
		draftId: number,
	): Promise<ImageDraft | null> {
		return this.#threadSession().writeImageDraft(requestId, draftId);
	}

	/** See {@link ThreadSession.retryImageRequest}. */
	retryImageRequest(requestId: number, user: ChatUser): ImageRequestOutcome {
		return this.#threadSession().retryImageRequest(requestId, user);
	}

	/** See {@link ThreadSession.closeImageRedraws}. */
	closeImageRedraws(): ImageRequestRecord[] {
		return this.#threadSession().closeImageRedraws();
	}

	/** See {@link ThreadSession.drawImageRequest}. */
	drawImageRequest(
		requestId: number,
	): Promise<{ request: ImageRequestRecord | null; posts: ThreadPost[] }> {
		return this.#threadSession().drawImageRequest(requestId);
	}

	/** See {@link ThreadSession.pressQuestionButton}. */
	pressQuestionButton(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome> {
		return this.#threadSession().pressQuestionButton(payload, user);
	}

	/** See {@link ThreadSession.pressDecisionButton}. */
	pressDecisionButton(
		payload: DecisionActionPayload,
		user: ChatUser,
	): Promise<DecisionOutcome> {
		return this.#threadSession().pressDecisionButton(payload, user);
	}

	/** See {@link ThreadSession.pressHandoverButton}. */
	pressHandoverButton(
		payload: HandoverActionPayload,
		user: ChatUser,
	): Promise<HandoverOutcome> {
		return this.#threadSession().pressHandoverButton(payload, user);
	}

	/** See {@link ThreadSession.receivePlannerResult}. */
	receivePlannerResult(webhook: PlannerWebhook): Promise<ThreadPost[]> {
		return this.#threadSession().receivePlannerResult(webhook);
	}

	/** See {@link ThreadSession.receiveResult}. */
	receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<ThreadPost[]> {
		return this.#threadSession().receiveResult(issue, envelope);
	}

	/** See {@link ThreadSession.receiveGitHubEvent}. */
	receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<ThreadPost[]> {
		return this.#threadSession().receiveGitHubEvent(issue, event);
	}

	/**
	 * A reminder's scheduled callback: posts the reminder about `target` to the thread if it is still due, or
	 * schedules it again for when the requester is back from an absence their calendar shows (see
	 * {@link ThreadSession.remind}). A failed post schedules it again minutes to an hour later, since the
	 * schedule's own retries end within seconds; it is counted only once posted.
	 */
	async sendReminder(target: ReminderTarget): Promise<void> {
		const outcome = await this.#threadSession().remind(
			target,
			async (markdown) => {
				const ingress = await getAgentByName(this.env.INGRESS, INGRESS_NAME);
				await ingress.postToThread(this.name, markdown);
			},
		);
		if (outcome.kind === "retrying") {
			console.info(
				`reminder about ${JSON.stringify(target)} in ${this.name}: posting failed, retrying at ${new Date(outcome.until).toISOString()}`,
			);
		} else if (outcome.kind === "skipped") {
			console.info(
				`reminder about ${JSON.stringify(target)} in ${this.name}: skipped (${outcome.reason})`,
			);
		} else if (outcome.kind === "deferred") {
			console.info(
				`reminder about ${JSON.stringify(target)} in ${this.name}: deferred to ${new Date(outcome.until).toISOString()}, the requester being away`,
			);
		}
	}

	/**
	 * A notice's scheduled callback (see `ThreadSessionDeps.scheduleNotice`): hands `payload` to
	 * {@link ThreadSession.receiveNotice}, which posts through the ingress Agent to the thread or to a channel. What
	 * the notice's handler throws is thrown, so that the schedule retries it.
	 */
	async sendNotice(payload: NoticePayload): Promise<void> {
		const ingress = () => getAgentByName(this.env.INGRESS, INGRESS_NAME);
		await this.#threadSession().receiveNotice(payload, {
			thread: async (markdown) => {
				await (await ingress()).postToThread(this.name, markdown);
			},
			channel: async (channel, markdown) => {
				await (await ingress()).postToChannel(channel, markdown);
			},
			posts: async (posts) => {
				await (await ingress()).publishToThread(this.name, posts);
			},
		});
	}

	async #scheduleReminders(card: ReminderCard | null): Promise<void> {
		if (card === null) {
			return;
		}
		for (const reminder of planReminders(card, Date.now())) {
			await this.schedule(reminder.at, REMINDER_CALLBACK, reminder.target);
		}
	}

	async #scheduleNotice(at: Date, payload: NoticePayload): Promise<string> {
		return (await this.schedule(at, NOTICE_CALLBACK, payload)).id;
	}

	#sql(): SqlRun {
		const { storage } = this.ctx;
		return (query, ...bindings) =>
			storage.sql.exec(query, ...bindings).toArray();
	}

	#threadSession(): ThreadSession {
		const ingress = () => getAgentByName(this.env.INGRESS, INGRESS_NAME);
		const channelCards: SurveyChat & ChecklistChat & ApprovalChat = {
			postInThread: async (threadId, message) =>
				(await ingress()).postInThread(threadId, message),
			postInChannel: async (channelId, card) =>
				(await ingress()).postSurveyCard(channelId, card),
			edit: async (threadId, messageId, card) =>
				(await ingress()).editInThread(threadId, messageId, card),
		};
		this.#session ??= new ThreadSession({
			env: this.env,
			run: this.#sql(),
			threadId: this.name,
			schedule: async (at, target) => {
				await this.schedule(at, REMINDER_CALLBACK, target);
			},
			scheduleNotice: (at, payload) => this.#scheduleNotice(at, payload),
			cancelNotice: (scheduleId) => this.cancelSchedule(scheduleId),
			postToChannel: async (channel, markdown) =>
				(await getAgentByName(this.env.INGRESS, INGRESS_NAME)).postToChannel(
					channel,
					markdown,
				),
			postToThread: async (threadId, markdown) =>
				(await getAgentByName(this.env.INGRESS, INGRESS_NAME)).postToThread(
					threadId,
					markdown,
				),
			surveyChat: channelCards,
			checklistChat: channelCards,
			approvalChat: channelCards,
			checklistGitHubLinked: async (user) =>
				(await ingress()).checkChecklistLink(user, "github"),
			defer: (task) => this.ctx.waitUntil(task),
			imapConnect: workersImapConnect,
		});
		return this.#session;
	}
}
