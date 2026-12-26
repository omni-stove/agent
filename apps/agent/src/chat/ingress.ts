import type { CardElement, ModalElement } from "chat";
import type { CardRedraw, ThreadReply } from "../agents/thread-session";
import {
	type ApprovalActionDeps,
	handleApprovalAction,
	submitApprovalDecision,
} from "../approvals/actions";
import { parseApprovalAction } from "../approvals/card";
import type { ApprovalChat } from "../approvals/poster";
import { handleBookingAction } from "../bookings/actions";
import {
	type BookingActionPayload,
	bookingCard,
	parseBookingAction,
} from "../bookings/card";
import type { BookingOutcome } from "../bookings/desk";
import type { BookingRecord } from "../bookings/store";
import { handleCalendarChangeAction } from "../calendar-changes/actions";
import {
	type CalendarChangeActionPayload,
	calendarChangeCard,
	parseCalendarChangeAction,
} from "../calendar-changes/card";
import type { CalendarChangeOutcome } from "../calendar-changes/desk";
import type { ChatChannel } from "../channels/resolver";
import {
	type ChecklistActionDeps,
	handleChecklistAction,
} from "../checklists/actions";
import { parseChecklistAction } from "../checklists/card";
import type { ChecklistChat } from "../checklists/slack";
import type { ConversationTurn } from "../conversation/conversation";
import { ToolError } from "../conversation/errors";
import {
	deleteTemplate,
	listTemplates,
	replaceTemplate,
	saveTemplate,
	templateSummary,
} from "../conversation/tools/image-template";
import { handleDecisionAction } from "../decisions/actions";
import {
	type DecisionActionPayload,
	decisionCard,
	parseDecisionAction,
} from "../decisions/card";
import type { DecisionOutcome } from "../decisions/desk";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { firstTurnLocale } from "../i18n/thread-locale";
import {
	ASPECT_FIELD,
	DESCRIPTION_FIELD,
	detailsModal,
	fitsTemplateModal,
	imageRequestCard,
	parseAspectField,
	parseDetailsModalMetadata,
	parseImageAction,
	parsePromptFields,
	parseReferenceFields,
	parseRole,
	parseTemplateDeleting,
	parseTemplateField,
	parseTemplateForm,
	parseTemplateModalMetadata,
	parseTemplatePick,
	redrawCard,
	referenceFields,
	TEMPLATE_DESCRIPTION_FIELD,
	TEMPLATE_NAME_FIELD,
	TEMPLATE_PICK_FIELD,
	templateDeleteModal,
	templateFieldId,
	templateListModal,
	templateModal,
} from "../images/card";
import {
	NEW_TEMPLATE_ACTION,
	SUGGEST_PROMPT_ACTION,
	UPLOAD_FIELD,
	UPLOAD_ROLE_FIELD,
} from "../images/fields";
import { imageWords } from "../images/messages";
import {
	detailsRefusal,
	type ImageDetails,
	type ImageDraft,
	type ImageForm,
	type ImageRequestOutcome,
	type ImageRequestRecord,
} from "../images/store";
import { imageTemplateWords } from "../images/template-messages";
import type { ImageTemplateStore } from "../images/templates";
import type { ImageUse } from "../images/uses";
import {
	handleMeetingPrepAction,
	type MeetingPrepPress,
} from "../meeting-prep/actions";
import {
	type MeetingPrepActionPayload,
	meetingPrepCard,
	parseMeetingPrepAction,
} from "../meeting-prep/card";
import { handleMeetingAction } from "../meetings/actions";
import {
	type MeetingActionPayload,
	meetingCard,
	parseMeetingAction,
} from "../meetings/card";
import type { MeetingOutcome } from "../meetings/desk";
import type { PlannerWebhook } from "../planner/types";
import {
	FIRST_FIELD,
	parsePreviewLoginAction,
	parsePreviewLoginSubmit,
	previewLoginCard,
	previewLoginModal,
} from "../preview/login-card";
import { previewLoginWords } from "../preview/login-messages";
import type { PreviewLoginDraft } from "../preview/logins";
import { handleHandoverAction } from "../progress/actions";
import {
	type HandoverActionPayload,
	handoverCard,
	parseHandoverAction,
} from "../progress/card";
import type { HandoverOutcome } from "../progress/desk";
import {
	handleProposalAction,
	type ProposalActionEvent,
} from "../proposals/actions";
import { parseProposalAction } from "../proposals/card";
import type { ProposalDeskDeps } from "../proposals/desk";
import { handleRefixAction, type PressRefixButton } from "../pulls/actions";
import { pullRequestsCard, type RefixActionPayload } from "../pulls/card";
import type { RefixOutcome } from "../pulls/refix";
import {
	handleQuestionAction,
	type QuestionActionEvent,
} from "../questions/actions";
import {
	parseQuestionAction,
	type QuestionActionPayload,
	questionCard,
} from "../questions/card";
import type { AnswerOutcome } from "../questions/desk";
import { notifyRelayReply, type RelayReplyDeps } from "../relays/relays";
import { handleReleaseDemoAction } from "../release-demos/actions";
import { parseReleaseDemoAction } from "../release-demos/card";
import type { ReleaseDemoDeskDeps } from "../release-demos/desk";
import type { ThreadNotices } from "../runs/reconcile";
import { configWords } from "../settings/config-messages";
import {
	applyConfig,
	type ConfigDeps,
	configModal,
	configView,
	parseConfigMetadata,
} from "../settings/modal";
import {
	handleSurveyAction,
	type SurveyActionDeps,
	submitSurveyAnswer,
} from "../surveys/actions";
import { parseSurveyAction } from "../surveys/card";
import { surveyCardWords } from "../surveys/card-messages";
import {
	parseAnswerModalMetadata,
	SURVEY_CHOICE_FIELD,
	SURVEY_CHOICES_FIELD,
	SURVEY_TEXT_FIELD,
} from "../surveys/modal";
import type { SurveyChat } from "../surveys/poster";
import type { SurveyDesk } from "../surveys/types";
import { defuseMentions } from "../turn-api/mentions";
import type {
	ChatUser,
	Env,
	GeneratedImagesPost,
	HandoverRecord,
	IssueThreadLink,
	Platform,
	RepoName,
	ThreadFile,
	ThreadGitHubEvent,
	ThreadPost,
	WorkflowResultEnvelope,
} from "../types";
import type { Outcome } from "../users/access";
import { parsePlatform } from "../users/registry";
import {
	type ChatCommand,
	type CommandName,
	commandRequest,
	parseCommand,
} from "./commands";
import { isLeaveCommand } from "./leave";
import { chatWords } from "./messages";
import { chatPlatform, platformOfThread } from "./platforms";
import { PartlyPostedError } from "./platforms/discord-post";
import { FileInputError } from "./platforms/slack-file-input";
import { withSlackGroupMentions } from "./platforms/slack-mentions";
import type { CommandPlace, ThreadLocation } from "./platforms/types";
import {
	acknowledge,
	type ChatReaction,
	FAILED_REACTION,
	isSummon,
	markReplied,
	memoryReactionClaims,
	type ReactedPostReader,
	type ReactionClaims,
} from "./reactions";

export {
	DONE_REACTION,
	FAILED_REACTION,
	MENTION_REACTION,
	SUMMON_REACTION,
} from "./reactions";
export type { ThreadLocation };

/** The part of the `SNAPSHOTS` R2 bucket that {@link ChatIngress} reads screenshots from. R2's bucket satisfies it. */
export interface SnapshotBucket {
	get(key: string): Promise<{
		arrayBuffer(): Promise<ArrayBuffer>;
		httpMetadata?: { contentType?: string };
	} | null>;
}

/** A file to upload with a message, in the form the Chat SDK's `files` takes. */
export interface FileAttachment {
	data: ArrayBuffer;
	filename: string;
	mimeType: string;
}

/**
 * The part of a thread's Agent (`ThreadAgent`, a sub-agent of the ingress) that {@link ChatIngress} calls. Each
 * method is the `ThreadSession` method of the same name; what the `remember…Card` methods return is not used here
 * (the thread Agent schedules its reminders from it).
 */
export interface ThreadHandle {
	/** The language the thread's cards and modals are drawn in. */
	locale(): Locale | Promise<Locale>;
	converse(turn: ConversationTurn): Promise<ThreadReply>;
	rememberCard(requestId: number, messageId: string): unknown;
	rememberDecisionCard(decisionId: number, messageId: string): unknown;
	rememberHandoverCard(handoverId: number, messageId: string): unknown;
	rememberBookingCard(bookingId: string, messageId: string): unknown;
	rememberMeetingCard(proposalId: number, messageId: string): unknown;
	rememberCalendarChangeCard(changeId: number, messageId: string): unknown;
	rememberImageCard(requestId: number, messageId: string): unknown;
	rememberImages(
		files: readonly ThreadFile[],
		drawn: { use: ImageUse; caption: string },
	): unknown;
	imageRequest(requestId: number): ImageForm | null | Promise<ImageForm | null>;
	completeImageRequest(
		requestId: number,
		details: ImageDetails,
		user: ChatUser,
	): ImageRequestOutcome | Promise<ImageRequestOutcome>;
	writeImageDraft(
		requestId: number,
		draftId: number,
	): Promise<ImageDraft | null>;
	retryImageRequest(
		requestId: number,
		user: ChatUser,
	): ImageRequestOutcome | Promise<ImageRequestOutcome>;
	closeImageRedraws(): ImageRequestRecord[] | Promise<ImageRequestRecord[]>;
	drawImageRequest(
		requestId: number,
	): Promise<{ request: ImageRequestRecord | null; posts: ThreadPost[] }>;
	pressQuestionButton(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome>;
	pressDecisionButton(
		payload: DecisionActionPayload,
		user: ChatUser,
	): Promise<DecisionOutcome>;
	pressHandoverButton(
		payload: HandoverActionPayload,
		user: ChatUser,
	): Promise<HandoverOutcome>;
	pressBookingButton(
		payload: BookingActionPayload,
		user: ChatUser,
		origin: string | null,
	): Promise<BookingOutcome>;
	pressMeetingButton(
		payload: MeetingActionPayload,
		user: ChatUser,
	): Promise<MeetingOutcome>;
	pressCalendarChangeButton(
		payload: CalendarChangeActionPayload,
		user: ChatUser,
	): Promise<CalendarChangeOutcome>;
	pressMeetingPrepButton(
		payload: MeetingPrepActionPayload,
		user: ChatUser,
	): MeetingPrepPress | Promise<MeetingPrepPress>;
	receivePlannerResult(webhook: PlannerWebhook): Promise<ThreadPost[]>;
	receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<ThreadPost[]>;
	receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<ThreadPost[]>;
}

/**
 * Carries out 「修正をやり直す」 in `channel`, the channel of the pressed card's thread: `refixPullRequest`, with
 * its reasons in `locale`, the channel's language.
 */
export type RefixPullRequest = (
	input: {
		payload: RefixActionPayload;
		user: ChatUser;
		channel: ChatChannel;
	},
	locale: Locale,
) => Promise<RefixOutcome>;

/**
 * The preview sign-ins whose values are typed into a modal: `open` reads the draft whose card's button `user`
 * pressed, and `submit` saves the values they typed (`openLogin` and `submitLogin`). Either refuses with a reason
 * to show `user` alone.
 */
export interface PreviewLoginModals {
	open(
		draftId: string,
		user: ChatUser,
		locale: Locale,
	): Promise<Outcome<{ draft: PreviewLoginDraft }>>;
	submit(
		draftId: string,
		user: ChatUser,
		values: readonly string[],
		locale: Locale,
	): Promise<Outcome<{ repo: RepoName }>>;
}

/**
 * Tells whether `user` may use the agent in the thread at `location`, e.g. whether they are a member of the
 * workspace or server rather than a guest. It is asked before anything is done for a post or a button press.
 * `location` is left out when there is no thread to name, as for an API turn or a prompt that runs on a schedule.
 *
 * @returns `true` if they may; `false` has their posts and presses ignored without a reply.
 */
export type MembershipCheck = (
	user: ChatUser,
	location?: ThreadLocation,
) => Promise<boolean>;

/** The part of the Chat SDK's `Thread` that {@link ChatIngress} uses. The SDK's thread satisfies it. */
export interface ChatThread {
	/** The Chat SDK thread ID (Slack: `slack:<channel>:<thread_ts>`). */
	readonly id: string;
	post(message: { markdown: string }): Promise<unknown>;
	/**
	 * Shows a message in the thread to `user` alone. With `fallbackToDM: false` it resolves to `null` when the
	 * platform cannot show one, and to anything else when it was shown.
	 */
	postEphemeral(
		user: string,
		message: { markdown: string },
		options: { fallbackToDM: boolean },
	): Promise<unknown>;
	subscribe(): Promise<unknown>;
	unsubscribe(): Promise<unknown>;
	/**
	 * The thread's adapter; its `addReaction` and `removeReaction` take the thread ID, the post's ID and an emoji
	 * name.
	 */
	readonly adapter: {
		addReaction(
			threadId: string,
			messageId: string,
			emoji: string,
		): Promise<void>;
		removeReaction(
			threadId: string,
			messageId: string,
			emoji: string,
		): Promise<void>;
	};
}

/** The part of the Chat SDK's `Message` that {@link ChatIngress} uses. The SDK's message satisfies it. */
export interface ChatMessage {
	/** The post's ID on the platform (Slack: its `ts`). */
	id: string;
	text: string;
	/** Whether the post mentions the agent. */
	isMention?: boolean;
	author: { userId: string; isMe?: unknown };
	attachments?: readonly ChatAttachment[];
	/** The platform's own event; Slack's carries the `action_token` a search needs. */
	raw?: unknown;
}

/** The part of the Chat SDK's `Attachment` that {@link ChatIngress} hands to the conversation. */
export interface ChatAttachment {
	type: string;
	name?: string;
	mimeType?: string;
	size?: number;
	url?: string;
}

/** A posted message: its ID, and the platform's own answer where the adapter gives it. */
export interface SentMessage {
	id: string;
	raw?: unknown;
}

/** A post at the top level of a channel: the thread ID of the replies to it, and its message ID. */
export interface ChannelPost {
	threadId: string;
	messageId: string;
}

/**
 * Posts to, edits and deletes in a thread outside of a chat event, and opens a DM: the Chat SDK adapter's
 * `postMessage`, `editMessage`, `deleteMessage` and `openDM`. `deleteMessage` is optional so that a poster that
 * never takes a post back need not have it.
 */
export interface ThreadPoster {
	/** Opens (or finds) the DM with `userId` and returns its thread ID, to post to with `postMessage`. */
	openDM(userId: string): Promise<string>;
	/** Posts a message; `files` are uploaded to the thread with it. */
	postMessage(
		threadId: string,
		message: { markdown: string; files?: FileAttachment[] } | CardElement,
	): Promise<SentMessage>;
	editMessage(
		threadId: string,
		messageId: string,
		message: CardElement,
	): Promise<unknown>;
	deleteMessage?(threadId: string, messageId: string): Promise<unknown>;
	/**
	 * Starts the thread `threadId`, as `ChatPlatform.postThreadId` gives it, from the post it names. Left out on a
	 * platform whose threads need no start.
	 */
	startThread?(threadId: string): Promise<void>;
}

/**
 * What the buttons of a question's cards and its answer modal reach (`handleSurveyAction`, `submitSurveyAnswer`): the
 * desk that sends, discards, adds to and answers questions.
 */
export interface SurveyIngressDeps extends SurveyActionDeps {
	desk: Pick<SurveyDesk, "send" | "discard" | "add" | "answer">;
}

/**
 * The ingress Agent's handling of chat events, planner and workflow results, GitHub App events and the
 * reconciliation's findings, kept free of the Agents runtime so that it runs under Node in tests.
 *
 * - A mention subscribes the thread and is answered as a turn; each post that mentions the agent, in a new or a
 *   subscribed thread, first gets {@link MENTION_REACTION}; later posts in a subscribed thread are turns too.
 *   Posts the Chat SDK gathered into one burst are answered together, one turn per run of posts by one author.
 *   A post that mentions the agent with nothing but the leave command (`isLeaveCommand`) unsubscribes the
 *   thread instead, and is answered with `chatWords(locale).left` without a turn; the other posts of its burst
 *   are not answered either, as whoever asked the agent to leave wants it quiet.
 *   When a turn answered a question in words, the question card is redrawn with the answer. What the turn's tools
 *   posted (`posts`, e.g. a card) follows the reply, as a planner result's posts do. What a turn has for
 *   its author alone (`ephemeral`, e.g. the link of `google_account`'s `connect`) is shown to them ephemerally in the
 *   thread, or sent by DM when that fails; if neither works the thread is told, without the content. A turn the
 *   thread's Agent fails to answer is answered with `chatWords(locale).turnFailed`. Once a turn is answered, the
 *   {@link MENTION_REACTION} of its posts is replaced with `DONE_REACTION`, or with `FAILED_REACTION` when the turn
 *   failed or its reply could not be posted (see `markReplied`); a leave command's likewise once it is answered.
 * - On Slack, `SUMMON_REACTION` put on a post in a public channel ({@link reaction}) asks the agent about the post
 *   as if whoever put it on had mentioned the agent with it: the post is answered in its thread, marked as a
 *   mention is, and the thread is subscribed.
 * - A slash command ({@link command}) is posted in its channel as a request of its user and answered in the thread of
 *   that post, as a mention with the command's request would be.
 * - The first post someone makes in the thread of a post `channel_post` delivered, whether the thread is
 *   followed, mentions the agent or neither ({@link otherMessage}), is told to the thread it was asked from
 *   (`notifyRelayReply`) before anything else is done with it.
 * - A button goes to the thread's `pressQuestionButton`, `pressDecisionButton`, `pressHandoverButton`,
 *   `pressBookingButton` (with the Worker's origin, for the card's screenshots), `pressMeetingButton` or
 *   `pressCalendarChangeButton` by the card it is on (no model
 *   involved); 「修正をやり直す」 on a pull request card goes to `refix` with the channel of its thread; 「採用」 and
 *   「不採用」 on a proposal card go to `handleProposalAction` with `proposals`, and 「公開する」, 「作り直す」 and
 *   「出さない」 on a release demo card to `handleReleaseDemoAction` with `releaseDemos`, in the channel's language;
 *   other buttons are ignored.
 * - Cards, modals and what is posted here are written in the thread's language (`ThreadHandle.locale`), which the
 *   thread's first turn decides; a pull request card's 「修正をやり直す」 is answered in the channel's
 *   (`channelLocale`).
 * - A planner result, a workflow result and a GitHub App event go to the thread's `receivePlannerResult`,
 *   `receiveResult` and `receiveGitHubEvent`, and what they return is posted to the thread; each posted card is
 *   remembered by the thread, so that later answers can redraw it and its reminders can link to it; a booking
 *   card the thread already shows is redrawn in place rather than posted again. An
 *   `images` post uploads the images it carries with its text. A `screenshots` post uploads its images from
 *   `snapshots` with its text; if any of them cannot be read, the text is posted with
 *   `chatWords(locale).screenshotsUnavailable` and no image.
 *
 * @param deps `threads` returns the Agent of a thread by its Chat SDK thread ID; `poster` the adapter of a
 *   platform, which posts to its threads outside of a chat event, redraws cards and opens DMs (called only when
 *   needed, so the Chat SDK is set up lazily; it may throw for a platform that is not set up); `origin` the Worker's public origin for the turns (`ConversationTurn.origin`), `null` while
 *   it is not known; `snapshots` the `SNAPSHOTS` bucket the screenshots are read from (without it, none can be);
 *   `refix` carries out 「修正をやり直す」 (`refixPullRequest`; without it, the button is ignored); `env` the
 *   Worker's environment, which a platform reads to address the top level of a channel (without it, the
 *   platforms' defaults); `channelLocale` reads the language a channel's binding names (without it, none is
 *   named); `membership` is asked for each run of posts by one author and for the user who
 *   pressed a button, and a user it refuses is ignored: no reaction, no reply and no press is handled, and only
 *   the log tells (without it, everyone may use the agent); `proposals` returns where proposals are recorded,
 *   GitHub and the registrations, with GitHub's reasons in the given language (without it, a proposal card's
 *   buttons are ignored); `releaseDemos` the same for the release demo drafts (without it, a demo card's buttons
 *   are ignored); `relays` where the posts `send` delivered are recorded (without it, no reply to one is told);
 *   `reactedPosts` reads the Slack post a reaction is on (without it, reactions are ignored); `openThread` returns
 *   the thread of a Chat SDK thread ID outside of a chat event, to answer a reaction or a slash command in (without
 *   it, reactions are ignored and commands fail); `imageTemplates` returns the image templates a channel works with, or
 *   `null` where images are turned off (without it, they are everywhere); `reactionClaims` keeps a post from being answered twice for its reactions (without it, a claim lasts
 *   while this ingress does); `config` is what the settings modal of `/config` reads and changes (without it, the
 *   command is answered as any other).
 */
export class ChatIngress {
	readonly #threads: (threadId: string) => Promise<ThreadHandle>;
	readonly #poster: (
		platform: Platform,
	) => ThreadPoster | Promise<ThreadPoster>;
	readonly #origin: () => string | null;
	readonly #snapshots: SnapshotBucket | null;
	readonly #refix: RefixPullRequest | null;
	readonly #env: Readonly<Partial<Env>>;
	readonly #membership: MembershipCheck | null;
	readonly #background: ((task: Promise<unknown>) => void) | null;
	readonly #channelLocale: (channel: ChatChannel) => Promise<Locale | null>;
	readonly #previewLogins: PreviewLoginModals | null;
	readonly #imageTemplates: (
		channel: ChatChannel,
	) => Promise<ImageTemplateStore | null>;
	readonly #proposals: ((locale: Locale) => ProposalDeskDeps) | null;
	readonly #releaseDemos: ((locale: Locale) => ReleaseDemoDeskDeps) | null;
	readonly #relays: RelayReplyDeps["store"] | null;
	readonly #reactedPosts: ReactedPostReader | null;
	readonly #openThread:
		| ((threadId: string) => ChatThread | Promise<ChatThread>)
		| null;
	readonly #reactionClaims: ReactionClaims;
	readonly #surveys: (() => SurveyIngressDeps) | null;
	readonly #checklists: (() => ChecklistActionDeps) | null;
	readonly #approvals: (() => ApprovalActionDeps) | null;
	readonly #config: ConfigDeps | null;

	constructor(deps: {
		threads: (threadId: string) => Promise<ThreadHandle>;
		poster: (platform: Platform) => ThreadPoster | Promise<ThreadPoster>;
		origin?: () => string | null;
		snapshots?: SnapshotBucket;
		refix?: RefixPullRequest;
		env?: Readonly<Partial<Env>>;
		membership?: MembershipCheck;
		background?: (task: Promise<unknown>) => void;
		channelLocale?: (channel: ChatChannel) => Promise<Locale | null>;
		previewLogins?: PreviewLoginModals;
		imageTemplates?: (
			channel: ChatChannel,
		) => Promise<ImageTemplateStore | null>;
		proposals?: (locale: Locale) => ProposalDeskDeps;
		releaseDemos?: (locale: Locale) => ReleaseDemoDeskDeps;
		relays?: RelayReplyDeps["store"];
		reactedPosts?: ReactedPostReader;
		openThread?: (threadId: string) => ChatThread | Promise<ChatThread>;
		reactionClaims?: ReactionClaims;
		surveys?: () => SurveyIngressDeps;
		checklists?: () => ChecklistActionDeps;
		approvals?: () => ApprovalActionDeps;
		config?: ConfigDeps;
	}) {
		this.#threads = deps.threads;
		this.#poster = deps.poster;
		this.#origin = deps.origin ?? (() => null);
		this.#snapshots = deps.snapshots ?? null;
		this.#refix = deps.refix ?? null;
		this.#env = deps.env ?? {};
		this.#membership = deps.membership ?? null;
		this.#background = deps.background ?? null;
		this.#channelLocale = deps.channelLocale ?? (async () => null);
		this.#previewLogins = deps.previewLogins ?? null;
		this.#imageTemplates = deps.imageTemplates ?? (async () => null);
		this.#proposals = deps.proposals ?? null;
		this.#releaseDemos = deps.releaseDemos ?? null;
		this.#relays = deps.relays ?? null;
		this.#reactedPosts = deps.reactedPosts ?? null;
		this.#openThread = deps.openThread ?? null;
		this.#reactionClaims = deps.reactionClaims ?? memoryReactionClaims();
		this.#surveys = deps.surveys ?? null;
		this.#checklists = deps.checklists ?? null;
		this.#approvals = deps.approvals ?? null;
		this.#config = deps.config ?? null;
	}

	/**
	 * Handles a mention of the agent (`onNewMention`): answers the post, and subscribes the thread so that its
	 * later posts reach {@link message} only when the mentioning author passes `membership`; an author who
	 * does not pass leaves the thread unsubscribed.
	 *
	 * @param context The Chat SDK's handler context; posts it holds as skipped by a burst are answered too.
	 */
	async mention(
		thread: ChatThread,
		message: ChatMessage,
		context?: unknown,
	): Promise<void> {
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

	/**
	 * Handles a post in a thread the agent does not follow and that does not mention it (`onNewMessage`): when it is
	 * the first reply to a post `channel_post` delivered, tells the thread that asked for it. Nothing else is
	 * done with it, and a post by the agent or by a user `membership` refuses is ignored.
	 */
	async otherMessage(thread: ChatThread, message: ChatMessage): Promise<void> {
		if (this.#relays === null || message.author.isMe === true) {
			return;
		}
		const location = platformOfThread(thread.id)?.parseThreadId(thread.id);
		if (location === undefined || location === null) {
			return;
		}
		await this.#tellRelayReply(thread.id, message, () =>
			this.#mayUse(message.author.userId, location, thread.id),
		);
	}

	/**
	 * Handles a reaction put on or taken off a post (`onReaction`). Only `SUMMON_REACTION` put on a Slack post in a
	 * public channel, by someone `membership` lets use the agent, does anything: the post's text and files are read
	 * from Slack (`reactedPosts`) and answered as a turn of whoever put the reaction on, in the post's thread, which
	 * is then subscribed as a mention's is. The post gets {@link MENTION_REACTION}, then `DONE_REACTION` or
	 * `FAILED_REACTION`, as a mention does.
	 *
	 * Nothing is done, and only the log tells, for the agent's own post; a post the agent's
	 * {@link MENTION_REACTION} or `DONE_REACTION` is on, as it was taken up already; a post without text or files; a
	 * post whose answer to an earlier reaction is under way, so that the same event delivered twice or a second
	 * person's reaction is not answered again; and a private channel, a DM or another platform. A post the agent's
	 * `FAILED_REACTION` is on is answered again, and that reaction is taken off first.
	 */
	async reaction(event: ChatReaction): Promise<void> {
		if (!isSummon(event)) {
			return;
		}
		const platform = platformOfThread(event.threadId);
		const location = platform?.parseThreadId(event.threadId) ?? null;
		if (
			platform?.name !== "slack" ||
			location === null ||
			this.#reactedPosts === null ||
			this.#openThread === null
		) {
			console.info(
				`a reaction on ${event.messageId} in ${event.threadId} is not one the agent answers here; ignored`,
			);
			return;
		}
		if (!(await this.#mayUse(event.user.userId, location, event.threadId))) {
			console.info(
				`a reaction on ${event.messageId} in ${event.threadId} by ${event.user.userId} is from a user who may not use the agent; ignored`,
			);
			return;
		}
		const { channelId } = location.channel;
		const claim = `reaction-summon:slack:${channelId}:${event.messageId}`;
		if (!(await this.#reactionClaims.claim(claim))) {
			console.info(
				`the post ${event.messageId} in ${channelId} is already being answered for a reaction; ignored`,
			);
			return;
		}
		let replied: boolean | null = null;
		try {
			replied = await this.#answerReaction(event, channelId);
		} finally {
			// Kept after a reply, so that a late duplicate is refused before the post's reactions are read; given up
			// otherwise, so that the reaction put on again retries.
			if (replied !== true) {
				await this.#reactionClaims.release(claim).catch((error: unknown) => {
					console.warn(`could not give up the claim ${claim}`, error);
				});
			}
		}
	}

	/**
	 * Answers the post a {@link reaction} is on, after reading it from Slack.
	 *
	 * @returns Whether the reply went out, or `null` when the post is not one to answer.
	 */
	async #answerReaction(
		event: ChatReaction,
		channelId: string,
	): Promise<boolean | null> {
		const reader = this.#reactedPosts;
		const openThread = this.#openThread;
		if (reader === null || openThread === null) {
			return null;
		}
		let reacted: Awaited<ReturnType<ReactedPostReader["read"]>>;
		try {
			reacted = await reader.read(channelId, event.messageId);
		} catch (error) {
			console.error(
				`could not read the post ${event.messageId} in ${channelId} a reaction is on`,
				error,
			);
			return null;
		}
		if (reacted === null) {
			return null;
		}
		if (reacted.byAgent || reacted.taken) {
			console.info(
				`the post ${event.messageId} in ${channelId} is the agent's own or was taken up already; ignored`,
			);
			return null;
		}
		if (reacted.text.trim() === "" && reacted.files.length === 0) {
			console.info(
				`the post ${event.messageId} in ${channelId} has neither text nor files; ignored`,
			);
			return null;
		}
		const location = parseThreadId(reacted.threadId);
		if (location === null) {
			return null;
		}
		const thread = await openThread(reacted.threadId);
		const post = { id: reacted.messageId };
		if (reacted.failed) {
			try {
				await thread.adapter.removeReaction(
					thread.id,
					post.id,
					FAILED_REACTION,
				);
			} catch (error) {
				console.warn(
					`taking the failure mark off ${post.id} in ${thread.id} failed`,
					error,
				);
			}
		}
		try {
			await thread.subscribe();
		} catch (error) {
			console.warn(
				`subscribing ${thread.id} failed; later posts there reach the agent only with a mention`,
				error,
			);
		}
		const acknowledged = await acknowledge(thread, [post]);
		const handle = await this.#threads(thread.id);
		const origin = this.#origin();
		const replied = await this.#reply(thread, handle, {
			threadId: thread.id,
			threadUrl: location.url,
			channel: location.channel,
			user: { platform: location.channel.platform, userId: event.user.userId },
			posts: [reacted.text],
			...(reacted.files.length === 0 ? {} : { files: reacted.files }),
			...(origin === null ? {} : { origin }),
		});
		await markReplied(thread, acknowledged, replied);
		return replied;
	}

	/**
	 * Handles a slash command, for `onSlashCommand`: posts who asked what in the channel, as the platform shows no one a
	 * command, and answers it in the thread of that post, which is then subscribed as a mention's is. A command used
	 * inside a Discord thread is posted and answered in that thread. The post gets {@link MENTION_REACTION}, then
	 * `DONE_REACTION` or `FAILED_REACTION`, as a mention does.
	 *
	 * `/imagen-template` with nothing after it instead opens the list of the image templates, from which one is picked to
	 * edit or a new one saved ({@link submitImageTemplateList}), or, while there are none, the modal that saves one
	 * ({@link submitImageTemplate}); this where a command can open one and images are not turned off. `/config` with nothing after it likewise opens the
	 * settings modal ({@link submitConfig}).
	 *
	 * Only its user is told that it was used where the agent cannot talk, or that its post failed. A command by someone
	 * `membership` refuses, and one the agent does not have, are ended with nothing shown.
	 */
	async command(event: ChatCommand): Promise<void> {
		const platform = platformOfThread(event.channel.id);
		const support = platform?.commands;
		if (platform === null || support === undefined) {
			console.warn(
				`a slash command in ${event.channel.id} is not on a platform with commands; ignored`,
			);
			return;
		}
		const tell = async (text: string | null): Promise<void> => {
			try {
				await support.answer(event.raw, text, this.#env);
			} catch (error) {
				console.warn(
					`could not answer ${event.command} in ${event.channel.id}`,
					error,
				);
			}
		};
		const name = parseCommand(platform.name, event.command);
		const place = support.place(event.channel.id);
		const location: ThreadLocation | null =
			place === null
				? null
				: {
						channel: place.channel,
						url: platform.parseThreadId(event.channel.id)?.url ?? "",
					};
		const { userId } = event.user;
		if (
			name === null ||
			(location !== null &&
				!(await this.#mayUse(userId, location, event.channel.id)))
		) {
			console.info(
				`${event.command} in ${event.channel.id} by ${userId} is unknown or from a user who may not use the agent; ignored`,
			);
			await tell(null);
			return;
		}
		const locale = firstTurnLocale(
			[event.text],
			place === null ? null : await this.#localeOfChannel(place.channel),
		);
		const words = chatWords(locale);
		if (place === null) {
			await tell(words.commandElsewhere);
			return;
		}
		const templates =
			name === "imagen-template" &&
			event.text.trim() === "" &&
			support.receipt !== undefined &&
			event.openModal !== undefined
				? await this.#imageTemplates(place.channel)
				: null;
		if (
			templates !== null &&
			support.receipt !== undefined &&
			event.openModal !== undefined
		) {
			const origin = {
				channelId: event.channel.id,
				locale,
				receipt: support.receipt(event.raw),
			};
			try {
				const listed = await listTemplates(templates, locale);
				await event.openModal(
					listed.templates.length === 0
						? templateModal(origin, locale)
						: templateListModal(listed.templates, listed.reply, origin, locale),
				);
			} catch (error) {
				const { code, details } = modalError(error);
				console.error("opening the image template modal failed", {
					code,
					details,
				});
				await tell(imageTemplateWords(locale).formFailed(code));
			}
			return;
		}
		if (
			name === "config" &&
			event.text.trim() === "" &&
			support.receipt !== undefined &&
			event.openModal !== undefined &&
			this.#config !== null
		) {
			try {
				const view = await configView(
					this.#config,
					{ platform: platform.name, userId },
					place.channel,
				);
				await event.openModal(
					configModal(
						view,
						{
							channelId: event.channel.id,
							locale,
							receipt: support.receipt(event.raw),
						},
						Date.now(),
					),
				);
			} catch (error) {
				const { code, details } = modalError(error);
				console.error("opening the settings modal failed", { code, details });
				await tell(configWords(locale).formFailed(code));
			}
			return;
		}
		const request = commandRequest(name, event.text, locale);
		let posted: { thread: ChatThread; messageId: string };
		try {
			posted = await this.#postCommand(event, name, place, locale);
		} catch (error) {
			console.error(
				`could not post ${event.command} in ${event.channel.id}`,
				error,
			);
			await tell(words.commandFailed);
			return;
		}
		await tell(null);
		await this.#answerCommand(event, request, place, posted);
	}

	/**
	 * Handles the submit of the settings modal (`onModalSubmit` of `CONFIG_MODAL`): sets what was changed
	 * (`applyConfig`) and tells the user of the command alone.
	 *
	 * @returns The error to show in the modal when a setting is refused; nothing closes it.
	 */
	async submitConfig(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		user: { userId: string };
	}): Promise<
		{ action: "errors"; errors: Record<string, string> } | undefined
	> {
		const shown = parseConfigMetadata(event.privateMetadata);
		const id = shown?.channelId ?? "";
		const support = platformOfThread(id)?.commands;
		const channel = support?.place(id)?.channel;
		if (shown === null || channel === undefined || this.#config === null) {
			console.info(
				"a settings modal of no known channel was submitted; ignored",
			);
			return undefined;
		}
		const user = { platform: channel.platform, userId: event.user.userId };
		if (!(await this.#mayUse(user.userId, { channel, url: "" }, id))) {
			return undefined;
		}
		const applied = await applyConfig(this.#config, {
			user,
			channel,
			values: event.values,
			shown,
			now: Date.now(),
		});
		if (!applied.ok) {
			return { action: "errors", errors: { [applied.field]: applied.reason } };
		}
		await this.#inBackground(
			support?.answer(shown.receipt, applied.reply, this.#env) ??
				Promise.resolve(),
			`telling of the settings changed in ${id}`,
		);
		return undefined;
	}

	/**
	 * Posts the command `event` where it was used.
	 *
	 * @returns The thread to answer in, and the post's ID.
	 * @throws If the platform refuses the post or the thread.
	 */
	async #postCommand(
		event: ChatCommand,
		name: CommandName,
		place: CommandPlace,
		locale: Locale,
	): Promise<{ thread: ChatThread; messageId: string }> {
		if (this.#openThread === null) {
			throw new Error("there is no way to open a thread");
		}
		const { channel } = place;
		const platform = this.#channelPlatform(channel);
		const poster = await this.#poster(platform.name);
		const markdown = chatWords(locale).commandPost(
			platform.mention(event.user.userId),
			`/${name}`,
			defuseMentions(event.text.trim()),
		);
		if (place.threadId !== null) {
			const sent = await poster.postMessage(place.threadId, { markdown });
			return {
				thread: await this.#openThread(place.threadId),
				messageId: sent.id,
			};
		}
		const { threadId, messageId } = await this.postCardToChannel(channel, {
			markdown,
		});
		await poster.startThread?.(threadId);
		return { thread: await this.#openThread(threadId), messageId };
	}

	/** Answers `request`, what the command `event` asks, in the thread of its post. */
	async #answerCommand(
		event: ChatCommand,
		request: string,
		place: CommandPlace,
		posted: { thread: ChatThread; messageId: string },
	): Promise<void> {
		const { thread, messageId } = posted;
		const { channel } = place;
		try {
			await thread.subscribe();
		} catch (error) {
			console.warn(
				`subscribing ${thread.id} failed; later posts there reach the agent only with a mention`,
				error,
			);
		}
		const acknowledged = await acknowledge(thread, [{ id: messageId }]);
		const origin = this.#origin();
		const replied = await this.#reply(thread, await this.#threads(thread.id), {
			threadId: thread.id,
			threadUrl: parseThreadId(thread.id)?.url ?? "",
			channel,
			user: { platform: channel.platform, userId: event.user.userId },
			...authorNameOf([{ id: messageId, text: request, author: event.user }]),
			posts: [request],
			...(origin === null ? {} : { origin }),
		});
		await markReplied(thread, acknowledged, replied);
	}

	/**
	 * Handles a button press (`onAction`): routes it by the card the button is on, unless `membership` refuses
	 * the user who pressed it.
	 */
	async action(event: ImageActionEvent): Promise<void> {
		if (this.#membership !== null) {
			const location = parseThreadId(event.threadId);
			if (location === null) {
				console.info(
					`action ${event.actionId} in ${event.threadId} is not on a known platform, so its user cannot be checked; ignored`,
				);
				return;
			}
			if (!(await this.#mayUse(event.user.userId, location, event.threadId))) {
				console.info(
					`action ${event.actionId} by ${event.user.userId} in ${event.threadId} is from a user who may not use the agent; ignored`,
				);
				return;
			}
		}
		// Before the others, which may read D1 first: a press of 回答する has its modal opened within Slack's 3 seconds.
		const surveys = this.#surveys;
		if (
			surveys !== null &&
			parseSurveyAction(event.actionId, event.value) !== null
		) {
			await handleSurveyAction(event, surveys());
			return;
		}
		// Also before the others: 承認 and 差し戻し open the decision modal within Slack's 3 seconds.
		const approvals = this.#approvals;
		if (
			approvals !== null &&
			parseApprovalAction(event.actionId, event.value) !== null
		) {
			await handleApprovalAction(event, approvals());
			return;
		}
		const checklists = this.#checklists;
		if (
			checklists !== null &&
			parseChecklistAction(event.actionId, event.value) !== null
		) {
			await handleChecklistAction(event, checklists());
			return;
		}
		if (await this.#handleRefix(event)) {
			return;
		}
		if (await this.#handlePreviewLogin(event)) {
			return;
		}
		if (await this.#handleProposal(event)) {
			return;
		}
		if (await this.#handleReleaseDemo(event)) {
			return;
		}
		// The thread's Agent is reached only for a thread card's button, so that a stray button does not create one.
		if (!isThreadCardAction(event)) {
			console.info(`action ${event.actionId} is not on an agent card; ignored`);
			return;
		}
		const thread = await this.#threads(event.threadId);
		const locale = await thread.locale();
		const handled =
			(await handleQuestionAction(
				event,
				(payload, user) => thread.pressQuestionButton(payload, user),
				locale,
			)) ||
			(await handleDecisionAction(
				event,
				(payload, user) => thread.pressDecisionButton(payload, user),
				locale,
			)) ||
			(await handleHandoverAction(
				event,
				(payload, user) => thread.pressHandoverButton(payload, user),
				locale,
			)) ||
			(await handleBookingAction(
				event,
				(payload, user) =>
					thread.pressBookingButton(payload, user, this.#origin()),
				locale,
			)) ||
			(await handleMeetingAction(
				event,
				(payload, user) => thread.pressMeetingButton(payload, user),
				locale,
			)) ||
			(await handleCalendarChangeAction(
				event,
				(payload, user) => thread.pressCalendarChangeButton(payload, user),
				locale,
			)) ||
			(await handleMeetingPrepAction(
				event,
				async (payload, user) => thread.pressMeetingPrepButton(payload, user),
				locale,
			)) ||
			(await this.#handleImage(event, thread, locale));
		if (!handled) {
			console.info(`action ${event.actionId} is not on an agent card; ignored`);
		}
	}

	/**
	 * Hands a planner result to the thread `threadId` and posts what it returns, in order. A post the chat platform
	 * refuses twice is logged and skipped.
	 *
	 * @throws If the thread fails; the planner webhook then answers 500.
	 */
	async deliverPlannerResult(
		threadId: string,
		webhook: PlannerWebhook,
	): Promise<void> {
		const thread = await this.#threads(threadId);
		await this.#publish(
			threadId,
			thread,
			await thread.receivePlannerResult(webhook),
		);
	}

	/**
	 * Hands a workflow's result about `issue` to its thread and posts what it returns, in order. A post the chat
	 * platform refuses twice is logged and skipped.
	 *
	 * @throws If the thread fails; the result webhook then answers 500.
	 */
	async deliverResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<void> {
		const thread = await this.#threads(issue.threadId);
		await this.#publish(
			issue.threadId,
			thread,
			await thread.receiveResult(issue, envelope),
		);
	}

	/**
	 * Hands a GitHub App event about `issue` to its thread and posts what it returns, in order. A post the chat
	 * platform refuses twice is logged and skipped.
	 *
	 * @throws If the thread fails; the GitHub webhook then answers 500.
	 */
	async deliverGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<void> {
		const thread = await this.#threads(issue.threadId);
		await this.#publish(
			issue.threadId,
			thread,
			await thread.receiveGitHubEvent(issue, event),
		);
	}

	/**
	 * Tells one thread what the reconciliation found for it, in order: a run found completed goes to the thread as
	 * the GitHub App event it stands for, and a message is posted written in the thread's language.
	 *
	 * A post the chat platform refuses twice is logged and skipped.
	 *
	 * @throws If the thread fails. The reconciliation has already recorded what it found, so
	 *   the rest of this thread's notices are lost; other threads are delivered separately.
	 */
	async deliverReconciled(found: ThreadNotices): Promise<void> {
		const thread = await this.#threads(found.threadId);
		for (const notice of found.notices) {
			const posts: ThreadPost[] =
				notice.kind === "run_finished"
					? await thread.receiveGitHubEvent(notice.issue, notice.event)
					: [markdownPost(notice.text(await thread.locale()))];
			await this.#publish(found.threadId, thread, posts);
		}
	}

	/**
	 * Posts Markdown to the thread `threadId` outside of a chat event, such as a reminder its Agent sends.
	 *
	 * @throws If the chat platform fails.
	 */
	async post(threadId: string, markdown: string): Promise<void> {
		const poster = await this.#posterOf(threadId);
		await poster.postMessage(threadId, { markdown });
	}

	/**
	 * Posts `posts`to the thread `threadId` outside of a chat event, as a turn's posts are: a booking's card that
	 * the thread already has is redrawn rather than posted again.
	 *
	 * @throws If the thread or the chat platform fails.
	 */
	async publish(threadId: string, posts: readonly ThreadPost[]): Promise<void> {
		await this.#publish(threadId, await this.#threads(threadId), posts);
	}

	/**
	 * Posts `card` to the thread `threadId` outside of a chat event, such as a remade demo draft in its
	 * predecessor's thread. Pressing a button on it is handled in that thread.
	 *
	 * @throws If the chat platform fails.
	 */
	async postCard(threadId: string, card: CardElement): Promise<void> {
		const poster = await this.#posterOf(threadId);
		await poster.postMessage(threadId, card);
	}

	/**
	 * Posts `message` to the thread `threadId` outside of a chat event and returns its message ID, such as a question's
	 * confirmation card, which is rewritten later.
	 *
	 * @throws If the chat platform fails.
	 */
	async postInThread(
		threadId: string,
		message: CardElement | { markdown: string },
	): Promise<string> {
		const poster = await this.#posterOf(threadId);
		return (await poster.postMessage(threadId, message)).id;
	}

	/**
	 * Rewrites the post `messageId` of the thread `threadId` as `card`, outside of a chat event.
	 *
	 * @throws If the chat platform fails.
	 */
	async editInThread(
		threadId: string,
		messageId: string,
		card: CardElement,
	): Promise<void> {
		const poster = await this.#posterOf(threadId);
		await poster.editMessage(threadId, messageId, card);
	}

	/**
	 * Returns what the questions' cards are posted and rewritten with in Slack ({@link SurveyChat}) through this
	 * ingress: {@link postInThread}, {@link postCardToChannel} at a Slack channel's top level, and {@link editInThread}.
	 */
	surveyChat(): SurveyChat {
		return {
			postInThread: (threadId, message) => this.postInThread(threadId, message),
			postInChannel: async (channelId, card) => {
				const post = await this.postCardToChannel(
					{ platform: "slack", channelId },
					card,
				);
				return { messageId: post.messageId, threadId: post.threadId };
			},
			edit: (threadId, messageId, card) =>
				this.editInThread(threadId, messageId, card),
		};
	}

	/**
	 * Returns what the checklists' cards are posted and rewritten with in Slack ({@link ChecklistChat}) through this
	 * ingress, the same as {@link surveyChat}.
	 */
	checklistChat(): ChecklistChat {
		return this.surveyChat();
	}

	/**
	 * Returns what the approvals' cards are posted and rewritten with in their threads ({@link ApprovalChat}) through
	 * this ingress: {@link postInThread} and {@link editInThread}.
	 */
	approvalChat(): ApprovalChat {
		return this.surveyChat();
	}

	/**
	 * Handles the submit of an approval's decision modal (`onModalSubmit` of `APPROVAL_DECISION_MODAL`): decides it as
	 * the one who submitted it (`submitApprovalDecision`), which only its approver may, whether or not they have used the
	 * agent before.
	 *
	 * @returns The errors to show at the reason field when nothing was decided, which keep what was entered; nothing
	 *   closes the modal.
	 */
	async submitApprovalDecision(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		user: { userId: string };
	}): Promise<
		{ action: "errors"; errors: Record<string, string> } | undefined
	> {
		const approvals = this.#approvals;
		if (approvals === null) {
			console.info(
				"a decision modal was submitted where approvals are not set up; ignored",
			);
			return undefined;
		}
		return submitApprovalDecision(event, approvals());
	}

	/**
	 * Handles the submit of a question's answer modal (`onModalSubmit` of `SURVEY_ANSWER_MODAL`): records the answer
	 * (`submitSurveyAnswer`) unless `membership` refuses its user in the question's channel, or could not be asked.
	 *
	 * @returns The errors to show in the modal when the answer was not recorded, which keep what was entered; nothing
	 *   closes it.
	 */
	async submitSurveyAnswer(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		raw?: unknown;
		user: { userId: string };
	}): Promise<
		{ action: "errors"; errors: Record<string, string> } | undefined
	> {
		const surveys = this.#surveys;
		if (surveys === null) {
			console.info(
				"an answer modal was submitted where questions are not set up; ignored",
			);
			return undefined;
		}
		const deps = surveys();
		const metadata = parseAnswerModalMetadata(event.privateMetadata);
		const survey =
			metadata === null ? null : await deps.store.find(metadata.surveyId);
		if (survey !== null) {
			const location: ThreadLocation = {
				channel: { platform: "slack", channelId: survey.channelId },
				url: "",
			};
			if (
				!(await this.#mayUse(event.user.userId, location, survey.channelId))
			) {
				console.info(
					`an answer to the survey ${survey.id} by ${event.user.userId} is from a user who may not use the agent; not recorded`,
				);
				// Closing the modal would read as recorded, and `#mayUse` is false also when Slack could not be asked.
				const field = {
					single: SURVEY_CHOICE_FIELD,
					multiple: SURVEY_CHOICES_FIELD,
					free_text: SURVEY_TEXT_FIELD,
				}[survey.answerType];
				return {
					action: "errors",
					errors: {
						[field]: surveyCardWords(survey.locale).refusals.notRecorded,
					},
				};
			}
		}
		return submitSurveyAnswer(event, deps);
	}

	/**
	 * Posts `card`, or Markdown, at the top level of `channel`, outside of any thread, such as the daily list of
	 * open pull requests. Pressing a button on it is handled in the thread of that post.
	 *
	 * @returns The thread ID of the replies to the post (`ChatPlatform.postThreadId`), e.g. to link a proposal's
	 *   card thread to its issue.
	 * @throws If the channel's platform is not one the agent talks on, it lacks a setting it addresses the channel
	 *   with, or the chat platform fails.
	 */
	async postToChannel(
		channel: ChatChannel,
		card: CardElement | { markdown: string },
	): Promise<string> {
		return (await this.postCardToChannel(channel, card)).threadId;
	}

	/**
	 * Posts as {@link postToChannel} does, and also returns the post's message ID, which
	 * {@link deleteFromChannel} takes to take the post back.
	 *
	 * @throws As {@link postToChannel}.
	 */
	async postCardToChannel(
		channel: ChatChannel,
		card: CardElement | { markdown: string },
	): Promise<ChannelPost> {
		const platform = this.#channelPlatform(channel);
		const poster = await this.#poster(platform.name);
		const sent = await poster.postMessage(
			platform.channelThreadId(channel.channelId, this.#env),
			card,
		);
		return {
			threadId: platform.postThreadId(channel.channelId, sent.id, this.#env),
			messageId: sent.id,
		};
	}

	/**
	 * Deletes the post `messageId` that {@link postCardToChannel} made at the top level of `channel`, such as the
	 * card of a proposal that could not be recorded.
	 *
	 * @throws As {@link postToChannel}, and if the platform's adapter cannot delete messages.
	 */
	async deleteFromChannel(
		channel: ChatChannel,
		messageId: string,
	): Promise<void> {
		const platform = this.#channelPlatform(channel);
		const poster = await this.#poster(platform.name);
		if (poster.deleteMessage === undefined) {
			throw new Error(`the ${platform.name} poster cannot delete messages`);
		}
		await poster.deleteMessage(
			platform.channelThreadId(channel.channelId, this.#env),
			messageId,
		);
	}

	#channelPlatform(channel: ChatChannel) {
		const platform = chatPlatform(channel.platform);
		if (platform === null) {
			throw new Error(
				`${channel.platform} is not a platform the agent talks on`,
			);
		}
		return platform;
	}

	/**
	 * Returns the poster of the platform the thread `threadId` is on.
	 *
	 * @throws If the thread is not on a platform the agent talks on.
	 */
	async #posterOf(threadId: string): Promise<ThreadPoster> {
		const platform = platformOfThread(threadId);
		if (platform === null) {
			throw new Error(
				`thread ${threadId} is not on a platform the agent talks on`,
			);
		}
		return this.#poster(platform.name);
	}

	/**
	 * Handles a button press on an image request's card: 「画像の詳細を入力」 opens the modal of its details, and the
	 * button of what to draw on an older card draws the image without a template. 「描き直す」 draws it again
	 * with the details it has, and 「同じプロンプトで描き直す」 under a drawn image from the prompt it was drawn from. A
	 * press the requester may not make is told only to the presser.
	 *
	 * @returns `false` if the action is not an image card's button.
	 */
	async #handleImage(
		event: ImageActionEvent,
		thread: ThreadHandle,
		locale: Locale,
	): Promise<boolean> {
		const payload = parseImageAction(event.actionId, event.value);
		const platform = parsePlatform(event.adapter.name);
		if (payload === null || platform === null) {
			return false;
		}
		const user = { platform, userId: event.user.userId };
		const tell = (message: string) =>
			event.thread.postEphemeral(user.userId, message, {
				// Discord shows nothing to one user alone here, and the presser would otherwise not be told.
				fallbackToDM: true,
			});
		if (payload.kind === "open") {
			const { refusals } = imageWords(locale);
			const form = await thread.imageRequest(payload.requestId);
			const refusal = detailsRefusal(form?.request ?? null, user, locale);
			if (refusal !== null || form === null) {
				await tell(refusal ?? refusals.notFound);
				return true;
			}
			if (event.openModal === undefined) {
				await tell(refusals.noModal);
				return true;
			}
			try {
				await event.openModal(
					formModal(form, platform, event.threadId, locale),
				);
			} catch (error) {
				const withoutFiles = error instanceof FileInputError;
				const { code, details } = modalError(
					withoutFiles ? error.cause : error,
				);
				console.error("opening the image modal failed", {
					withoutFiles,
					code,
					details,
				});
				await tell(
					withoutFiles
						? refusals.uploadUnavailable(code)
						: refusals.modalFailed(code),
				);
			}
			return true;
		}
		const outcome =
			payload.kind === "retry"
				? await thread.retryImageRequest(payload.requestId, user)
				: await thread.completeImageRequest(payload.requestId, {}, user);
		if (outcome.kind !== "chosen") {
			if (outcome.kind === "rejected") {
				await tell(outcome.reason);
			}
			return true;
		}
		await this.#drawChosenImage(
			event.threadId,
			thread,
			outcome.request,
			locale,
		);
		return true;
	}

	/**
	 * Handles the submit of the modal in which the requester fills in an image request (`onModalSubmit` of
	 * `IMAGE_DETAILS_MODAL`): takes them and draws the image after the modal closes, as drawing outlasts the
	 * platform's wait for the submit's answer. With a template picked, the prompt in the form, written by 「プロンプトを作る」
	 * ({@link #suggestPrompt}) and maybe changed, is drawn as it is; without one it is written while drawing.
	 *
	 * @returns The error to show in the modal when the pick is not taken; nothing closes it.
	 */
	async submitImageDetails(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		user: { userId: string };
		raw?: unknown;
		viewId?: string;
		adapter?: object;
	}): Promise<ImageModalResponse | undefined> {
		const metadata = parseDetailsModalMetadata(event.privateMetadata);
		const location =
			metadata === null ? null : parseThreadId(metadata.threadId);
		if (metadata === null || location === null) {
			console.info(
				"an image details modal without its thread was submitted; ignored",
			);
			return undefined;
		}
		if (!(await this.#mayUse(event.user.userId, location, metadata.threadId))) {
			return undefined;
		}
		const thread = await this.#threads(metadata.threadId);
		const locale = await thread.locale();
		const { refusals } = imageWords(locale);
		const picked = event.values[ASPECT_FIELD];
		const aspect = picked === undefined ? undefined : parseAspectField(picked);
		if (picked !== undefined && aspect === undefined) {
			return {
				action: "errors",
				errors: { [ASPECT_FIELD]: refusals.unknownAspect },
			};
		}
		const description = event.values[DESCRIPTION_FIELD];
		if (description !== undefined && description.trim() === "") {
			return {
				action: "errors",
				errors: { [DESCRIPTION_FIELD]: refusals.noDescription },
			};
		}
		const references = parseReferenceFields(event.values);
		const files =
			platformOfThread(metadata.threadId)?.modalFiles?.(
				event.raw,
				UPLOAD_FIELD,
			) ?? [];
		const uploadRole = parseRole(event.values[UPLOAD_ROLE_FIELD]);
		if (files.length > 0 && uploadRole === null) {
			return {
				action: "errors",
				errors: { [UPLOAD_ROLE_FIELD]: refusals.noUploadRole },
			};
		}
		const templateField = templateFieldId(event.values);
		const template = parseTemplateField(
			templateField === undefined ? undefined : event.values[templateField],
		);
		const prompt = template === null ? null : parsePromptFields(event.values);
		const outcome = await thread.completeImageRequest(
			metadata.requestId,
			{
				template,
				...(prompt === null ? {} : { prompt }),
				...(description === undefined ? {} : { description }),
				...(aspect === undefined ? {} : { aspect }),
				...(references === undefined ? {} : { references }),
				...(uploadRole === null || files.length === 0
					? {}
					: { uploads: { files, role: uploadRole } }),
			},
			{ platform: location.channel.platform, userId: event.user.userId },
		);
		if (outcome.kind === "rejected") {
			const field =
				outcome.field === "references" &&
				event.values[UPLOAD_ROLE_FIELD] !== undefined
					? UPLOAD_FIELD
					: (templateField ?? DESCRIPTION_FIELD);
			return { action: "errors", errors: { [field]: outcome.reason } };
		}
		if (outcome.kind === "chosen") {
			await this.#drawInBackground(
				metadata.threadId,
				thread,
				outcome.request,
				locale,
			);
		}
		return undefined;
	}

	/**
	 * Handles a button press in a modal (`onAction` without a thread): 「テンプレートを登録」 in an image request's form opens
	 * `templateModal` on top of it, and 「プロンプトを作る」 there writes the prompt into it ({@link #suggestPrompt}). Any
	 * other press is ignored.
	 */
	async modalAction(event: {
		actionId: string;
		value?: string;
		triggerId?: string;
		user: { userId: string };
		adapter: object;
		raw?: unknown;
	}): Promise<void> {
		if (event.actionId === SUGGEST_PROMPT_ACTION) {
			await this.#suggestPrompt(event);
			return;
		}
		if (event.actionId !== NEW_TEMPLATE_ACTION) {
			return;
		}
		const metadata = parseDetailsModalMetadata(event.value);
		const location =
			metadata === null ? null : parseThreadId(metadata.threadId);
		const viewId = (event.raw as { view?: { id?: string } } | undefined)?.view
			?.id;
		// Not in the SDK's type of an adapter, as only Slack's has it.
		const adapter = event.adapter as {
			pushModal?: (triggerId: string, modal: ModalElement) => Promise<unknown>;
		};
		if (
			metadata === null ||
			location === null ||
			viewId === undefined ||
			event.triggerId === undefined ||
			adapter.pushModal === undefined
		) {
			console.warn("a press for a new image template lacks its modal; ignored");
			return;
		}
		if (!(await this.#mayUse(event.user.userId, location, metadata.threadId))) {
			return;
		}
		const thread = await this.#threads(metadata.threadId);
		try {
			await adapter.pushModal(
				event.triggerId,
				templateModal({ ...metadata, viewId }, await thread.locale()),
			);
		} catch (error) {
			console.error(
				"opening the image template modal failed",
				modalError(error),
			);
		}
	}

	/**
	 * Handles the submit of the list of image templates (`onModalSubmit` of `IMAGE_TEMPLATE_LIST_MODAL`): shows in its
	 * place the modal that edits the template picked, that asks before deleting it ({@link submitImageTemplateDelete}),
	 * or that saves a new one ({@link submitImageTemplate}).
	 *
	 * @returns The modal to show next, or the error to show in the list when the template picked is gone, deleting is
	 *   asked with none picked, or the template to edit has a description the modal has no room for.
	 */
	async submitImageTemplateList(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		user: { userId: string };
	}): Promise<ImageModalResponse | undefined> {
		const origin = parseTemplateModalMetadata(event.privateMetadata);
		const id = origin === null || "viewId" in origin ? "" : origin.channelId;
		const channel = platformOfThread(id)?.commands?.place(id)?.channel;
		if (origin === null || "viewId" in origin || channel === undefined) {
			console.info(
				"an image template list of no known channel was submitted; ignored",
			);
			return undefined;
		}
		if (!(await this.#mayUse(event.user.userId, { channel, url: "" }, id))) {
			return undefined;
		}
		const { locale } = origin;
		const picked = parseTemplatePick(event.values);
		const deleting = parseTemplateDeleting(event.values);
		const words = imageTemplateWords(locale);
		const refuse = (reason: string): ImageModalResponse => ({
			action: "errors",
			errors: { [TEMPLATE_PICK_FIELD]: reason },
		});
		if (picked === null) {
			return deleting
				? refuse(imageWords(locale).templateList.pickToDelete)
				: { action: "update", modal: templateModal(origin, locale) };
		}
		const templates = await this.#imageTemplates(channel);
		if (templates === null) {
			return refuse(words.turnedOff);
		}
		const template = await templates.find(picked);
		if (template === null) {
			const names = (await templates.list()).map((each) => each.name);
			return refuse(words.notFound(picked, names));
		}
		if (deleting) {
			return {
				action: "update",
				modal: templateDeleteModal(
					template,
					templateSummary(template, locale),
					origin,
					locale,
				),
			};
		}
		if (!fitsTemplateModal(template)) {
			return refuse(imageWords(locale).templateList.tooLong(template.name));
		}
		return {
			action: "update",
			modal: templateModal(origin, locale, template),
		};
	}

	/**
	 * Handles the submit of the modal that asks before an image template is deleted (`onModalSubmit` of
	 * `IMAGE_TEMPLATE_DELETE_MODAL`): deletes it, also as the default of every channel, and tells the user of the
	 * command that opened the modal what it was, or why it was not deleted.
	 *
	 * @returns Nothing, which closes the modal.
	 */
	async submitImageTemplateDelete(event: {
		privateMetadata?: string;
		user: { userId: string };
	}): Promise<undefined> {
		const origin = parseTemplateModalMetadata(event.privateMetadata);
		const id = origin === null || "viewId" in origin ? "" : origin.channelId;
		const support = platformOfThread(id)?.commands;
		const channel = support?.place(id)?.channel;
		if (
			origin === null ||
			"viewId" in origin ||
			origin.deleting === undefined ||
			support === undefined ||
			channel === undefined
		) {
			console.info(
				"an image template deletion of no known channel was submitted; ignored",
			);
			return undefined;
		}
		if (!(await this.#mayUse(event.user.userId, { channel, url: "" }, id))) {
			return undefined;
		}
		const { locale, deleting, receipt } = origin;
		const templates = await this.#imageTemplates(channel);
		let reply: string;
		if (templates === null) {
			reply = imageTemplateWords(locale).turnedOff;
		} else {
			try {
				({ reply } = await deleteTemplate(templates, deleting, locale));
			} catch (error) {
				if (!(error instanceof ToolError)) {
					throw error;
				}
				reply = error.message;
			}
		}
		await this.#inBackground(
			support.answer(receipt, reply, this.#env),
			`telling of a deleted image template in ${id}`,
		);
		return undefined;
	}

	/**
	 * Handles the submit of the modal that saves an image template (`onModalSubmit` of `IMAGE_TEMPLATE_MODAL`): saves it,
	 * or replaces the contents of the one it edits, and has the form below offer it, picked, or tells the user of the
	 * command that opened the modal.
	 *
	 * @returns The error to show in the modal when it is not saved; nothing closes it, which shows the form below again.
	 */
	async submitImageTemplate(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		user: { userId: string };
		adapter?: object;
	}): Promise<ImageModalResponse | undefined> {
		const origin = parseTemplateModalMetadata(event.privateMetadata);
		const id =
			origin === null
				? ""
				: "viewId" in origin
					? origin.threadId
					: origin.channelId;
		const support = platformOfThread(id)?.commands;
		const channel = support?.place(id)?.channel;
		const location =
			parseThreadId(id) ??
			(channel === undefined ? null : { channel, url: "" });
		if (origin === null || location === null) {
			console.info(
				"an image template modal of no known channel was submitted; ignored",
			);
			return undefined;
		}
		const user = {
			platform: location.channel.platform,
			userId: event.user.userId,
		};
		if (!(await this.#mayUse(user.userId, location, id))) {
			return undefined;
		}
		const thread = "viewId" in origin ? await this.#threads(id) : null;
		const locale =
			"viewId" in origin
				? ((await thread?.locale()) ?? DEFAULT_LOCALE)
				: origin.locale;
		const words = imageTemplateWords(locale);
		const refuse = (field: string, reason: string): ImageModalResponse => ({
			action: "errors",
			errors: { [field]: reason },
		});
		const editing = "editing" in origin ? origin.editing : undefined;
		// The modal that edits a template has no input of its name.
		const nameField =
			editing === undefined ? TEMPLATE_NAME_FIELD : TEMPLATE_DESCRIPTION_FIELD;
		const { name, description, use, aspect } = parseTemplateForm(event.values);
		if (description.trim() === "") {
			return refuse(TEMPLATE_DESCRIPTION_FIELD, words.descriptionMissing);
		}
		const templates = await this.#imageTemplates(location.channel);
		if (templates === null) {
			return refuse(nameField, words.turnedOff);
		}
		let saved: Awaited<ReturnType<typeof saveTemplate>>;
		try {
			const input = {
				name: editing ?? name,
				description,
				...(use === null ? {} : { use }),
				...(aspect === null ? {} : { aspect }),
			};
			saved =
				editing === undefined
					? await saveTemplate(templates, input, { locale, user })
					: await replaceTemplate(templates, input, { locale, user });
		} catch (error) {
			if (!(error instanceof ToolError)) {
				throw error;
			}
			return refuse(nameField, error.message);
		}
		const tell = async () => {
			if (!("viewId" in origin)) {
				await support?.answer(origin.receipt, saved.reply, this.#env);
				return;
			}
			const form = await thread?.imageRequest(origin.requestId);
			if (form) {
				const [{ name: added }] = saved.templates;
				await modalUpdater({ ...event, viewId: origin.viewId })?.(
					formModal(form, user.platform, id, locale, added),
				);
			}
		};
		await this.#inBackground(
			tell(),
			`telling of a new image template in ${id}`,
		);
		return undefined;
	}

	/**
	 * Handles 「プロンプトを作る」 in an image request's form: keeps what is entered there, files included, as the request's
	 * draft, says in the form that the prompt is being written, writes it from the draft and the template picked, and
	 * shows it in the form to be drawn with by submitting it. What cannot be drafted, such as no template with a
	 * description, is said in the form, which keeps what was entered.
	 */
	async #suggestPrompt(event: {
		value?: string;
		user: { userId: string };
		adapter: object;
		raw?: unknown;
	}): Promise<void> {
		const metadata = parseDetailsModalMetadata(event.value);
		const location =
			metadata === null ? null : parseThreadId(metadata.threadId);
		const viewId = (event.raw as { view?: { id?: string } } | undefined)?.view
			?.id;
		const show =
			viewId === undefined
				? null
				: modalUpdater({ viewId, adapter: event.adapter });
		const platform =
			metadata === null ? null : platformOfThread(metadata.threadId);
		if (
			metadata === null ||
			location === null ||
			show === null ||
			platform?.modalValues === undefined
		) {
			console.warn("a press to write an image prompt lacks its modal; ignored");
			return;
		}
		if (!(await this.#mayUse(event.user.userId, location, metadata.threadId))) {
			return;
		}
		const { threadId, requestId } = metadata;
		const thread = await this.#threads(threadId);
		const locale = await thread.locale();
		const words = imageWords(locale);
		const values = platform.modalValues(event.raw);
		const templateField = templateFieldId(values);
		const template = parseTemplateField(
			templateField === undefined ? undefined : values[templateField],
		);
		const picked = values[ASPECT_FIELD];
		const aspect = picked === undefined ? undefined : parseAspectField(picked);
		const description = values[DESCRIPTION_FIELD];
		const references = parseReferenceFields(values);
		const files = platform.modalFiles?.(event.raw, UPLOAD_FIELD) ?? [];
		const uploadRole = parseRole(values[UPLOAD_ROLE_FIELD]);
		const form = await thread.imageRequest(requestId);
		if (form === null) {
			return;
		}
		const user = {
			platform: location.channel.platform,
			userId: event.user.userId,
		};
		const showForm = async (notice: string | null) => {
			const current = (await thread.imageRequest(requestId)) ?? form;
			await show(
				formModal(current, platform.name, threadId, locale, undefined, notice),
			);
		};
		const refuse = (reason: string) =>
			show(
				formModal(
					{
						...form,
						request: {
							...form.request,
							template,
							...(description === undefined ? {} : { description }),
							...(aspect === undefined ? {} : { aspect }),
						},
					},
					platform.name,
					threadId,
					locale,
					undefined,
					reason,
				),
			);
		// Drafting with a template that has no description would draw the request at once.
		if (
			!form.templates.some((each) => each.name === template && each.description)
		) {
			await refuse(words.suggest.noTemplate);
			return;
		}
		if (files.length > 0 && uploadRole === null) {
			await refuse(words.refusals.noUploadRole);
			return;
		}
		const outcome = await thread.completeImageRequest(
			requestId,
			{
				draft: true,
				template,
				...(description === undefined ? {} : { description }),
				...(aspect === undefined ? {} : { aspect }),
				...(references === undefined ? {} : { references }),
				...(uploadRole === null || files.length === 0
					? {}
					: { uploads: { files, role: uploadRole } }),
			},
			user,
		);
		if (outcome.kind === "rejected") {
			await refuse(outcome.reason);
			return;
		}
		if (outcome.kind === "chosen") {
			await this.#drawInBackground(threadId, thread, outcome.request, locale);
			return;
		}
		const { draft } = outcome;
		const write = async () => {
			await showForm(words.suggest.writing);
			const written = await thread.writeImageDraft(requestId, draft.id);
			if (written !== null) {
				await showForm(written.prompt === null ? words.suggest.failed : null);
			}
		};
		await this.#inBackground(
			write(),
			`writing the prompt of image request ${requestId} in ${threadId}`,
		);
	}

	async #drawInBackground(
		threadId: string,
		thread: ThreadHandle,
		request: ImageRequestRecord,
		locale: Locale,
	): Promise<void> {
		await this.#inBackground(
			this.#drawChosenImage(threadId, thread, request, locale),
			`drawing image request ${request.id} in ${threadId}`,
		);
	}

	/** Lets `task` outlast the event, or waits for it where nothing keeps it running. A failure is logged as `what`. */
	async #inBackground(task: Promise<unknown>, what: string): Promise<void> {
		const logged = task.catch((error: unknown) => {
			console.error(`${what} failed`, error);
		});
		if (this.#background === null) {
			await logged;
		} else {
			this.#background(logged);
		}
	}

	/** Redraws the card of `request`, whose details are complete, draws it, and posts what came of it. */
	async #drawChosenImage(
		threadId: string,
		thread: ThreadHandle,
		request: ImageRequestRecord,
		locale: Locale,
	): Promise<void> {
		await this.#redrawImageCard(threadId, request, locale);
		const drawn = await thread.drawImageRequest(request.id);
		const posted = await this.#publish(threadId, thread, drawn.posts);
		if (drawn.request !== null) {
			await this.#redrawImageCard(threadId, drawn.request, locale, posted);
		}
	}

	/**
	 * Takes down the cards under drawn images that offer drawing them again, as the thread has moved on past them:
	 * deletes each, or where it cannot be deleted, redraws it without the button. A failure leaves that card up, and its
	 * button refused (`ImageRequestStore.retry`).
	 */
	async #closeImageRedraws(
		threadId: string,
		thread: ThreadHandle,
	): Promise<void> {
		try {
			const requests = await thread.closeImageRedraws();
			if (requests.length === 0) {
				return;
			}
			const locale = await thread.locale();
			for (const request of requests) {
				await this.#redrawImageCard(threadId, request, locale);
			}
		} catch (error) {
			console.warn(
				`could not take down the redraw buttons in ${threadId}`,
				error,
			);
		}
	}

	/**
	 * Redraws the card of `request` as it now stands, or deletes it once the image is posted, as the image below says all
	 * the card would. A card that cannot be deleted is redrawn instead, as is one whose image `posted` says did not get
	 * posted.
	 */
	async #redrawImageCard(
		threadId: string,
		request: ImageRequestRecord,
		locale: Locale,
		posted = true,
	): Promise<void> {
		if (request.cardMessageId === null) {
			return;
		}
		try {
			const poster = await this.#posterOf(threadId);
			if (
				posted &&
				request.status === "drawn" &&
				poster.deleteMessage !== undefined
			) {
				try {
					await poster.deleteMessage(threadId, request.cardMessageId);
					return;
				} catch (error) {
					console.warn(
						`could not delete the image card ${request.cardMessageId} in ${threadId}; redrawing it`,
						error,
					);
				}
			}
			await poster.editMessage(
				threadId,
				request.cardMessageId,
				imageRequestCard(request, locale),
			);
		} catch (error) {
			console.warn(
				`could not redraw the image card ${request.cardMessageId} in ${threadId}`,
				error,
			);
		}
	}

	/**
	 * Handles 「値を入力する」 on a preview sign-in's card: opens the modal of its values for an admin, and tells anyone
	 * else, or a platform without modals, why not, to the presser alone.
	 *
	 * @returns `false` if the action is not that button or sign-ins are not handled here.
	 */
	async #handlePreviewLogin(event: ImageActionEvent): Promise<boolean> {
		const draftId = parsePreviewLoginAction(event.actionId, event.value);
		const platform = parsePlatform(event.adapter.name);
		if (draftId === null || platform === null || this.#previewLogins === null) {
			return false;
		}
		const thread = await this.#threads(event.threadId);
		const locale = await thread.locale();
		const words = previewLoginWords(locale);
		const user = { platform, userId: event.user.userId };
		const tell = (message: string) =>
			event.thread.postEphemeral(user.userId, message, {
				// Discord shows nothing to one user alone here, and the presser would otherwise not be told.
				fallbackToDM: true,
			});
		const opened = await this.#previewLogins.open(draftId, user, locale);
		if (!opened.ok) {
			await tell(opened.reason);
			return true;
		}
		if (event.openModal === undefined) {
			await tell(words.noModal);
			return true;
		}
		try {
			await event.openModal(
				previewLoginModal(opened.draft, event.threadId, locale),
			);
		} catch (error) {
			const { code, details } = modalError(error);
			console.error("opening the preview sign-in modal failed", {
				code,
				details,
			});
			await tell(words.modalFailed(code));
		}
		return true;
	}

	/**
	 * Handles the submit of the modal in which an admin types a preview sign-in's values (`onModalSubmit` of
	 * `PREVIEW_LOGIN_MODAL`): saves them and tells the card's thread, without the values.
	 *
	 * @returns The error to show in the modal when they are not saved; nothing closes it.
	 */
	async submitPreviewLogin(event: {
		privateMetadata?: string;
		values: Record<string, string>;
		user: { userId: string };
	}): Promise<
		{ action: "errors"; errors: Record<string, string> } | undefined
	> {
		const submitted = parsePreviewLoginSubmit(
			event.privateMetadata,
			event.values,
		);
		const location =
			submitted === null ? null : parseThreadId(submitted.threadId);
		if (
			submitted === null ||
			location === null ||
			this.#previewLogins === null
		) {
			console.info(
				"a preview sign-in modal without its thread was submitted; ignored",
			);
			return undefined;
		}
		if (
			!(await this.#mayUse(event.user.userId, location, submitted.threadId))
		) {
			return undefined;
		}
		const thread = await this.#threads(submitted.threadId);
		const locale = await thread.locale();
		const saved = await this.#previewLogins.submit(
			submitted.draftId,
			{ platform: location.channel.platform, userId: event.user.userId },
			submitted.values,
			locale,
		);
		if (!saved.ok) {
			return { action: "errors", errors: { [FIRST_FIELD]: saved.reason } };
		}
		try {
			const poster = await this.#posterOf(submitted.threadId);
			await poster.postMessage(submitted.threadId, {
				markdown: previewLoginWords(locale).saved(saved.repo),
			});
		} catch (error) {
			console.warn(
				`could not tell ${submitted.threadId} that the sign-in of ${saved.repo} was saved`,
				error,
			);
		}
		return undefined;
	}

	/**
	 * Handles 「採用」 and 「不採用」 on a proposal's card (`handleProposalAction`), in the language of the card's
	 * channel.
	 *
	 * @returns `false` if the action is not a proposal card's button or proposals are not handled here.
	 */
	async #handleProposal(event: ImageActionEvent): Promise<boolean> {
		const deps = this.#proposals;
		const location = parseThreadId(event.threadId);
		if (
			deps === null ||
			location === null ||
			parseProposalAction(event.actionId, event.value) === null
		) {
			return false;
		}
		// The card is posted at the channel's top level, which has no thread Agent to ask for a language.
		const locale =
			(await this.#localeOfChannel(location.channel)) ?? DEFAULT_LOCALE;
		return handleProposalAction(
			subscribable(event, "the reason of the rejection"),
			deps(locale),
			locale,
		);
	}

	/**
	 * Handles 「公開する」, 「作り直す」 and 「出さない」 on a release demo's card (`handleReleaseDemoAction`), in the
	 * language of the card's channel.
	 *
	 * @returns `false` if the action is not a demo card's button or release demos are not handled here.
	 */
	async #handleReleaseDemo(event: ImageActionEvent): Promise<boolean> {
		const deps = this.#releaseDemos;
		const location = parseThreadId(event.threadId);
		if (
			deps === null ||
			location === null ||
			parseReleaseDemoAction(event.actionId, event.value) === null
		) {
			return false;
		}
		// The card is posted at the channel's top level, which has no thread Agent to ask for a language.
		const locale =
			(await this.#localeOfChannel(location.channel)) ?? DEFAULT_LOCALE;
		return handleReleaseDemoAction(
			subscribable(event, "what to change in the demo"),
			deps(locale),
			locale,
		);
	}

	async #handleRefix(event: QuestionActionEvent): Promise<boolean> {
		const refix = this.#refix;
		const location = parseThreadId(event.threadId);
		if (refix === null || location === null) {
			return false;
		}
		// The scheduled posts put the card at the channel's top level, which has no thread Agent to ask, so the
		// channel's language is used wherever the card is.
		const locale =
			(await this.#localeOfChannel(location.channel)) ?? DEFAULT_LOCALE;
		const press: PressRefixButton = (payload, user) =>
			refix({ payload, user, channel: location.channel }, locale);
		return handleRefixAction(event, press, locale);
	}

	/** Posts `posts` to `threadId`, and returns whether every one of them was posted. */
	async #publish(
		threadId: string,
		thread: ThreadHandle,
		posts: readonly ThreadPost[],
	): Promise<boolean> {
		if (posts.length === 0) {
			return true;
		}
		const poster = retryingPoster(await this.#posterOf(threadId));
		const locale = await thread.locale();
		let posted = true;
		for (const post of posts) {
			try {
				await this.#publishPost(threadId, thread, poster, post, locale);
			} catch (error) {
				posted = false;
				console.error(
					`could not post a ${post.kind} post in ${threadId}`,
					error,
				);
			}
		}
		return posted;
	}

	/** Posts `post` to `threadId` with `poster`, and has `thread` remember the card it posted, if any. */
	async #publishPost(
		threadId: string,
		thread: ThreadHandle,
		poster: ThreadPoster,
		post: ThreadPost,
		locale: Locale,
	): Promise<void> {
		switch (post.kind) {
			case "markdown":
				await poster.postMessage(threadId, { markdown: post.text });
				break;
			case "questions": {
				const sent = await poster.postMessage(
					threadId,
					questionCard(post.request, post.questions, locale),
				);
				await thread.rememberCard(post.request.id, sent.id);
				break;
			}
			case "decision": {
				const sent = await poster.postMessage(
					threadId,
					decisionCard(post.decision, locale),
				);
				await thread.rememberDecisionCard(post.decision.id, sent.id);
				break;
			}
			case "handover":
				await this.#publishHandover(
					threadId,
					thread,
					poster,
					post.handover,
					locale,
				);
				break;
			case "pull_requests":
				await poster.postMessage(threadId, pullRequestsCard(post, locale));
				break;
			case "preview_login":
				await poster.postMessage(
					threadId,
					previewLoginCard(post.draft, locale),
				);
				break;
			case "booking":
				await this.#publishBooking(
					threadId,
					thread,
					poster,
					post.booking,
					locale,
				);
				break;
			case "meeting": {
				const sent = await poster.postMessage(
					threadId,
					meetingCard(post.proposal, locale, post.notes),
				);
				await thread.rememberMeetingCard(post.proposal.id, sent.id);
				break;
			}
			case "meeting_prep":
				await poster.postMessage(threadId, meetingPrepCard(post, locale));
				break;
			case "calendar_change": {
				const sent = await poster.postMessage(
					threadId,
					calendarChangeCard(post.change, locale),
				);
				await thread.rememberCalendarChangeCard(post.change.id, sent.id);
				break;
			}
			case "screenshots":
				await poster.postMessage(
					threadId,
					await this.#screenshotsMessage(
						threadId,
						post.text,
						post.images.map((image, index) => ({
							key: image.key,
							filename: screenshotFilename(index, image),
						})),
						locale,
					),
				);
				break;
			case "image_request": {
				const sent = await poster.postMessage(
					threadId,
					imageRequestCard(post.request, locale),
				);
				await thread.rememberImageCard(post.request.id, sent.id);
				break;
			}
			case "images": {
				const sent = await poster.postMessage(threadId, {
					markdown: "",
					files: post.images.map((image) => ({
						...image,
						data: Uint8Array.from(image.data).buffer,
					})),
				});
				await this.#rememberImages(threadId, thread, post, sent);
				if (post.request !== undefined) {
					const card = await poster.postMessage(
						threadId,
						redrawCard(post.request, locale),
					);
					await thread.rememberImageCard(post.request.id, card.id);
				}
				break;
			}
		}
	}

	/** Has the thread remember the posted images of `post`; a failure costs only later references to them. */
	async #rememberImages(
		threadId: string,
		thread: ThreadHandle,
		post: GeneratedImagesPost,
		sent: SentMessage,
	): Promise<void> {
		try {
			const uploaded = platformOfThread(threadId)?.uploadedFiles(sent) ?? [];
			const files = post.images.flatMap((image, index): ThreadFile[] => {
				const where = uploaded[index];
				return where === undefined
					? []
					: [
							{
								name: image.filename,
								mimeType: image.mimeType,
								size: image.data.byteLength,
								...where,
							},
						];
			});
			if (files.length > 0) {
				await thread.rememberImages(files, {
					use: post.use,
					caption: post.caption,
				});
			}
		} catch (error) {
			console.warn(
				`could not remember the images posted in ${threadId}`,
				error,
			);
		}
	}

	/**
	 * Shows `booking`'s card: redraws the card the thread already has for it, or posts it and has the thread
	 * remember it. A card that can no longer be edited (deleted, or too old for the platform) is posted anew, so
	 * that how the booking went is not lost.
	 */
	async #publishBooking(
		threadId: string,
		thread: ThreadHandle,
		poster: ThreadPoster,
		booking: BookingRecord,
		locale: Locale,
	): Promise<void> {
		const card = bookingCard(booking, locale);
		if (booking.cardMessageId !== null) {
			try {
				await poster.editMessage(threadId, booking.cardMessageId, card);
				return;
			} catch (error) {
				console.warn(
					`could not redraw the booking card ${booking.cardMessageId} in ${threadId}; posting it again`,
					error,
				);
			}
		}
		const sent = await poster.postMessage(threadId, card);
		await thread.rememberBookingCard(booking.bookingId, sent.id);
	}

	/**
	 * Shows `handover`'s card: redraws the card the thread already has for it (so that a handover completed on
	 * GitHub no longer shows 「完了にする」), or posts it and has the thread remember it. A card that can no longer
	 * be edited is posted anew, so that the completion is not lost.
	 */
	async #publishHandover(
		threadId: string,
		thread: ThreadHandle,
		poster: ThreadPoster,
		handover: HandoverRecord,
		locale: Locale,
	): Promise<void> {
		const card = handoverCard(handover, threadId, locale);
		if (handover.cardMessageId !== null) {
			try {
				await poster.editMessage(threadId, handover.cardMessageId, card);
				return;
			} catch (error) {
				console.warn(
					`could not redraw the handover card ${handover.cardMessageId} in ${threadId}; posting it again`,
					error,
				);
			}
		}
		const sent = await poster.postMessage(threadId, card);
		await thread.rememberHandoverCard(handover.id, sent.id);
	}

	/**
	 * Reads a screenshots post's images from the bucket and attaches them to its text under `filename`.
	 * All of them or none are attached, so that the thread never shows a partial set as if it were the whole; with
	 * none, the text says so in `locale`.
	 */
	async #screenshotsMessage(
		threadId: string,
		text: string,
		images: readonly { key: string; filename: string }[],
		locale: Locale,
	): Promise<{ markdown: string; files?: FileAttachment[] }> {
		const files: FileAttachment[] = [];
		for (const image of images) {
			const file = await this.#readScreenshot(threadId, image.key);
			if (file === null) {
				return {
					markdown: `${text}\n\n${chatWords(locale).screenshotsUnavailable}`,
				};
			}
			files.push({
				data: file.data,
				filename: image.filename,
				mimeType: file.mimeType,
			});
		}
		return files.length === 0 ? { markdown: text } : { markdown: text, files };
	}

	async #readScreenshot(
		threadId: string,
		key: string,
	): Promise<{ data: ArrayBuffer; mimeType: string } | null> {
		if (this.#snapshots === null) {
			console.warn(`no snapshot bucket to read ${key} for ${threadId} from`);
			return null;
		}
		try {
			const object = await this.#snapshots.get(key);
			if (object === null) {
				console.warn(`screenshot ${key} for ${threadId} is not in the bucket`);
				return null;
			}
			return {
				data: await object.arrayBuffer(),
				mimeType: object.httpMetadata?.contentType ?? "image/png",
			};
		} catch (error) {
			console.warn(`could not read screenshot ${key} for ${threadId}`, error);
			return null;
		}
	}

	async #answer(
		thread: ChatThread,
		message: ChatMessage,
		context: unknown,
		mentioned: boolean,
	): Promise<void> {
		const platform = platformOfThread(thread.id);
		const location = platform?.parseThreadId(thread.id) ?? null;
		if (platform === null || location === null) {
			console.warn(`thread ${thread.id} is not on a known platform; ignored`);
			return;
		}
		const posts = [...skippedMessages(context), message].filter(
			(post) => post.author.isMe !== true,
		);
		const runs: AuthorRun[] = [];
		for (const run of authorRuns(posts)) {
			if (await this.#mayUse(run.userId, location, thread.id)) {
				runs.push(run);
			} else {
				console.info(
					`${run.posts.length} post(s) by ${run.userId} in ${thread.id} are from a user who may not use the agent; ignored`,
				);
			}
		}
		const first = runs[0]?.posts[0];
		if (first !== undefined) {
			await this.#tellRelayReply(thread.id, first);
		}
		const leave = runs
			.flatMap((run) => run.posts)
			.find(
				(post) =>
					(post.isMention === true || (mentioned && post === message)) &&
					isLeaveCommand(platform.stripLeadingMention(post.text)),
			);
		if (leave !== undefined) {
			await this.#leave(thread, leave, location);
			return;
		}
		// Subscribing only after the check, so that a user `membership` refuses cannot start the agent answering the thread.
		if (mentioned && runs.some((run) => run.posts.includes(message))) {
			await thread.subscribe();
		}
		if (runs.length === 0) {
			return;
		}
		const acknowledged = await acknowledge(
			thread,
			runs
				.flatMap((run) => run.posts)
				.filter(
					(post) => post.isMention === true || (mentioned && post === message),
				),
		);
		const handle = await this.#threads(thread.id);
		await this.#closeImageRedraws(thread.id, handle);
		const origin = this.#origin();
		for (const run of runs) {
			const replied = await this.#reply(thread, handle, {
				threadId: thread.id,
				threadUrl: location.url,
				channel: location.channel,
				user: { platform: location.channel.platform, userId: run.userId },
				...authorNameOf(run.posts),
				posts: run.posts.map((post) => {
					const text =
						platform.name === "slack"
							? withSlackGroupMentions(post.text, post.raw)
							: post.text;
					return mentioned || post.isMention === true
						? platform.stripLeadingMention(text)
						: text;
				}),
				...(run.files.length === 0 ? {} : { files: run.files }),
				...(origin === null ? {} : { origin }),
				...slackActionTokenOf(run.posts),
			});
			await markReplied(
				thread,
				acknowledged.filter((post) => run.posts.includes(post)),
				replied,
			);
		}
	}

	/**
	 * Answers `turn` in `thread` through the thread's Agent `handle`: what is for its author alone first, then the
	 * reply, the redrawn question card and the turn's posts. A turn the Agent fails is answered with
	 * `chatWords(locale).turnFailed`.
	 *
	 * @returns Whether the turn was answered: `false` when the Agent failed, or the reply, what was for the author
	 *   alone or the turn's posts could not be posted. A card left stale does not count.
	 */
	async #reply(
		thread: ChatThread,
		handle: ThreadHandle,
		turn: ConversationTurn,
	): Promise<boolean> {
		let replied = true;
		let reply: ThreadReply;
		try {
			reply = await handle.converse(turn);
		} catch (error) {
			console.error(`turn in ${thread.id} failed`, error);
			replied = false;
			const locale = await this.#turnLocale(handle, turn);
			reply = {
				text: chatWords(locale).turnFailed,
				ephemeral: null,
				posts: [],
				toolCalls: [],
				card: null,
			};
		}
		// Shown before the reply, which may tell the user that it was sent to them.
		const delivered =
			reply.ephemeral === null ||
			(await this.#tellPrivately(thread, turn.user.userId, reply.ephemeral));
		if (reply.text !== null && !(await postToThread(thread, reply.text))) {
			replied = false;
		}
		if (!delivered) {
			replied = false;
			const locale = await this.#turnLocale(handle, turn);
			await postToThread(thread, chatWords(locale).privateDeliveryFailed);
		}
		if (reply.card !== null) {
			await this.#redraw(thread.id, handle, reply.card);
		}
		try {
			await this.#publish(thread.id, handle, reply.posts);
		} catch (error) {
			console.error(`could not post the turn's posts in ${thread.id}`, error);
			replied = false;
		}
		return replied;
	}

	/**
	 * Tells the thread that asked for the delivered post whose replies are in `threadId` that `post` replied to it,
	 * when it is the first reply (`notifyRelayReply`). A failure is logged and not thrown: the post still has to be
	 * answered, and the claim is taken back so that a later reply is told instead.
	 */
	async #tellRelayReply(
		threadId: string,
		post: ChatMessage,
		allow?: () => Promise<boolean>,
	): Promise<void> {
		if (this.#relays === null) {
			return;
		}
		try {
			await notifyRelayReply(
				{
					store: this.#relays,
					post: (target, markdown) => this.post(target, markdown),
					...(allow === undefined ? {} : { allow }),
				},
				{ threadId, messageId: post.id },
			);
		} catch (error) {
			console.error(
				`could not tell the thread that asked for ${threadId} of the reply ${post.id}`,
				error,
			);
		}
	}

	/**
	 * Carries out the leave command `post`: unsubscribes `thread`, so that only mentions reach the agent there
	 * again, and tells the thread so in its language (the channel's when the thread's Agent cannot be asked). A
	 * failure to unsubscribe is logged and told to the thread, and marks `post` as failed.
	 */
	async #leave(
		thread: ChatThread,
		post: ChatMessage,
		location: ThreadLocation,
	): Promise<void> {
		const acknowledged = await acknowledge(thread, [post]);
		let left = true;
		try {
			await thread.unsubscribe();
		} catch (error) {
			console.error(`unsubscribing ${thread.id} failed`, error);
			left = false;
		}
		let locale: Locale;
		try {
			locale = await (await this.#threads(thread.id)).locale();
		} catch (error) {
			console.warn(`could not read the language of ${thread.id}`, error);
			locale =
				(await this.#localeOfChannel(location.channel)) ?? DEFAULT_LOCALE;
		}
		const words = chatWords(locale);
		const told = await postToThread(
			thread,
			left ? words.left : words.leaveFailed,
		);
		await markReplied(thread, acknowledged, left && told);
	}

	/**
	 * Returns the language to tell `turn`'s author what came of it in: the thread's, or, when the thread's Agent
	 * cannot be asked (the failure the turn is told of may be its own), the one `turn` would have decided.
	 */
	async #turnLocale(
		thread: ThreadHandle,
		turn: ConversationTurn,
	): Promise<Locale> {
		try {
			return await thread.locale();
		} catch (error) {
			console.warn(`could not read the language of ${turn.threadId}`, error);
			return firstTurnLocale(
				turn.posts,
				await this.#localeOfChannel(turn.channel),
			);
		}
	}

	// The language only words what is posted, so a failure to read the bindings falls back to the default
	// language rather than leave the post unsent.
	async #localeOfChannel(channel: ChatChannel): Promise<Locale | null> {
		try {
			return await this.#channelLocale(channel);
		} catch (error) {
			console.warn(
				`could not read the language of ${channel.platform}:${channel.channelId}`,
				error,
			);
			return null;
		}
	}

	/**
	 * Asks `membership` whether `userId`, on the platform of `location`, may use the agent in the thread
	 * `threadId`; without `membership` everyone may.
	 *
	 * @returns `false` also when the check fails, as an outage of the platform's API must not let a guest in; the
	 *   failure is logged.
	 */
	async #mayUse(
		userId: string,
		location: ThreadLocation,
		threadId: string,
	): Promise<boolean> {
		if (this.#membership === null) {
			return true;
		}
		try {
			return await this.#membership(
				{ platform: location.channel.platform, userId },
				location,
			);
		} catch (error) {
			console.error(
				`could not check whether ${userId} may use the agent in ${threadId}; ignoring them`,
				error,
			);
			return false;
		}
	}

	/**
	 * Shows `markdown` to `userId` alone: ephemerally in `thread`, or in a DM when the platform cannot show it
	 * there or refuses (Slack does for a user who is not in the channel).
	 *
	 * @returns Whether either reached the user. Failures are logged without the message, which may hold a link
	 *   meant for the user alone.
	 */
	async #tellPrivately(
		thread: ChatThread,
		userId: string,
		markdown: string,
	): Promise<boolean> {
		try {
			const shown = await thread.postEphemeral(
				userId,
				{ markdown },
				{ fallbackToDM: false },
			);
			if (shown !== null) {
				return true;
			}
		} catch (error) {
			console.warn(
				`could not show ${userId} a message alone in ${thread.id}; sending it by DM`,
				error,
			);
		}
		try {
			// The DM is opened on the thread's platform, where `userId` is that user's ID.
			const poster = await this.#posterOf(thread.id);
			const dm = await poster.openDM(userId);
			await poster.postMessage(dm, { markdown });
			return true;
		} catch (error) {
			console.error(`could not send ${userId} a DM`, error);
			return false;
		}
	}

	// The answer is already recorded and the reply posted, so a card that cannot be edited (deleted, or too old
	// for the platform) only leaves it stale; failing the turn would hide that the answer went through.
	async #redraw(
		threadId: string,
		thread: ThreadHandle,
		card: CardRedraw,
	): Promise<void> {
		try {
			const poster = await this.#posterOf(threadId);
			await poster.editMessage(
				threadId,
				card.messageId,
				questionCard(card.request, card.questions, await thread.locale()),
			);
		} catch (error) {
			console.warn(
				`could not redraw the question card ${card.messageId} in ${threadId}`,
				error,
			);
		}
	}
}

/**
 * Runs `send`, and once more if it throws; throws the second failure. A failure that left part of the text posted is
 * thrown at once, as a resend would post those parts again.
 */
async function retryOnce<T>(send: () => Promise<T>): Promise<T> {
	try {
		return await send();
	} catch (error) {
		if (error instanceof PartlyPostedError && error.partlyPosted) {
			throw error;
		}
		console.warn("a post failed; trying it once more", error);
		return send();
	}
}

/** Returns `poster`, whose `postMessage` tries a failed post once more. Edits are not retried. */
function retryingPoster(poster: ThreadPoster): ThreadPoster {
	return {
		openDM: (userId) => poster.openDM(userId),
		postMessage: (threadId, message) =>
			retryOnce(() => poster.postMessage(threadId, message)),
		editMessage: (threadId, messageId, message) =>
			poster.editMessage(threadId, messageId, message),
	};
}

/**
 * Posts `markdown` to `thread`, once more if it fails, and logs a second failure instead of throwing, so that the
 * posts after it still go out.
 *
 * @returns Whether it was posted.
 */
async function postToThread(
	thread: ChatThread,
	markdown: string,
): Promise<boolean> {
	try {
		await retryOnce(() => thread.post({ markdown }));
		return true;
	} catch (error) {
		console.error(`could not post a reply in ${thread.id}`, error);
		return false;
	}
}

/**
 * Reads a Chat SDK thread ID (`<platform>:…`; Slack: `slack:C0123:1700000000.000100`) with the module of the
 * platform its prefix names (`ChatPlatform.parseThreadId`).
 *
 * @returns The thread's channel and link, or `null` if the ID is not on a known platform.
 */
export function parseThreadId(threadId: string): ThreadLocation | null {
	return platformOfThread(threadId)?.parseThreadId(threadId) ?? null;
}

/**
 * Removes the mention a post on `platform` starts with (Slack: `<@U0123>`, or `@name`), which addresses the agent.
 * Mentions later in the post are kept: they name other users, e.g. one to register.
 */
export function stripLeadingMention(platform: Platform, text: string): string {
	return chatPlatform(platform)?.stripLeadingMention(text) ?? text;
}

function markdownPost(text: string): ThreadPost {
	return { kind: "markdown", text };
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
		typeof message?.id === "string" &&
		typeof message.text === "string" &&
		typeof message.author?.userId === "string"
	);
}

/**
 * The part of the Chat SDK's `ActionEvent` that an image card's buttons use: a question card's, and `openModal`,
 * which the SDK gives where the platform opens modals.
 */
type ImageActionEvent = QuestionActionEvent & {
	openModal?: (modal: ReturnType<typeof detailsModal>) => Promise<unknown>;
	/** The SDK's thread also subscribes, which a proposal's 「不採用」 needs to hear the reason without a mention. */
	thread: QuestionActionEvent["thread"] & {
		subscribe?: () => Promise<unknown>;
	};
};

/** What the submit of an image's modal is answered with: errors to show in it, or the modal to show in its place. */
type ImageModalResponse =
	| { action: "errors"; errors: Record<string, string> }
	| { action: "update"; modal: ModalElement };

/**
 * Returns the `detailsModal` of `form` with the fields `platform` has room for.
 *
 * @param added The name of the template just saved from it, to be picked.
 */
function formModal(
	form: ImageForm,
	platform: Platform,
	threadId: string,
	locale: Locale,
	added?: string,
	notice: string | null = null,
): ModalElement {
	const fields = referenceFields(platform, form.images.length);
	return detailsModal(
		form.request,
		threadId,
		locale,
		{
			images: fields.list ? form.images : [],
			upload: form.acceptsReferences && fields.upload,
		},
		{
			templates: form.templates,
			defaultTemplate: form.defaultTemplate,
			...(added === undefined ? {} : { added }),
		},
		notice,
	);
}

/** Returns what replaces the submitted modal of `event`, or `null` where the platform cannot update one. */
function modalUpdater(event: {
	viewId?: string;
	adapter?: object;
}): ((modal: ModalElement) => Promise<unknown>) | null {
	const { viewId } = event;
	// Not in the SDK's type of an adapter, as only Slack's has it.
	const adapter = event.adapter as
		| {
				updateModal?: (viewId: string, modal: ModalElement) => Promise<unknown>;
		  }
		| undefined;
	return viewId === undefined || adapter?.updateModal === undefined
		? null
		: async (modal) => adapter.updateModal?.(viewId, modal);
}

/** Reads what the platform said of a modal it did not open: its error code, and Slack's details of it. */
function modalError(error: unknown): { code: string; details: unknown } {
	const { data, code, statusCode } = (error ?? {}) as {
		data?: { error?: string; response_metadata?: { messages?: unknown } };
		code?: string;
		statusCode?: number;
	};
	return {
		code:
			data?.error ??
			(statusCode === undefined ? code : `${code} ${statusCode}`) ??
			"unknown",
		details: data?.response_metadata?.messages ?? String(error),
	};
}

/**
 * Wraps a button press on a card posted at a channel's top level so that its handler can subscribe the card's
 * thread, to hear the presser's reply there without a mention. A thread that cannot be subscribed is logged: the
 * reply then reaches it only with a mention.
 *
 * @param waitingFor What the reply is to give, for the log.
 */
function subscribable(
	event: ImageActionEvent,
	waitingFor: string,
): ProposalActionEvent {
	const { thread } = event;
	return {
		...event,
		thread: {
			post: (message) => thread.post(message),
			postEphemeral: (user, message, options) =>
				thread.postEphemeral(user, message, options),
			subscribe: async () => {
				if (thread.subscribe === undefined) {
					console.warn(
						`thread ${event.threadId} cannot be subscribed; ${waitingFor} reaches it only with a mention`,
					);
					return;
				}
				await thread.subscribe();
			},
		},
	};
}

/**
 * Whether `event` is a button of a question, decision, handover, booking, meeting, meeting prep, calendar change or
 * image card, which its thread answers.
 */
function isThreadCardAction(event: QuestionActionEvent): boolean {
	const { actionId, value } = event;
	return (
		parseQuestionAction(actionId, value) !== null ||
		parseDecisionAction(actionId, value) !== null ||
		parseHandoverAction(actionId, value) !== null ||
		parseBookingAction(actionId, value) !== null ||
		parseMeetingAction(actionId, value) !== null ||
		parseMeetingPrepAction(actionId, value) !== null ||
		parseCalendarChangeAction(actionId, value) !== null ||
		parseImageAction(actionId, value) !== null
	);
}

/**
 * Names the `index`-th (from 0) screenshot of a post after the page it shows, numbered so that names stay unique
 * and in order (`/settings/profile` → `1-settings-profile.png`), with the extension of its bucket key.
 */
export function screenshotFilename(
	index: number,
	image: { path: string; key: string },
): string {
	const page =
		image.path
			.replace(/[?#].*$/, "")
			.replace(/[^A-Za-z0-9_-]+/g, "-")
			.replace(/^-+|-+$/g, "") || "index";
	const extension = /\.([A-Za-z0-9]{1,5})$/.exec(image.key)?.[1] ?? "png";
	return `${index + 1}-${page}.${extension.toLowerCase()}`;
}

/**
 * Returns Slack's `action_token` of the newest of `posts` whose event carries one, as `ConversationTurn`'s
 * `slackActionToken`, or nothing. Slack puts it on the event of a post that mentions the app.
 */
function slackActionTokenOf(posts: readonly ChatMessage[]): {
	slackActionToken?: string;
} {
	for (const post of [...posts].reverse()) {
		const raw = post.raw as { action_token?: unknown } | null | undefined;
		if (typeof raw?.action_token === "string" && raw.action_token !== "") {
			return { slackActionToken: raw.action_token };
		}
	}
	return {};
}

/** Consecutive posts by one author in a burst; `texts` and `files` are read from `posts`, in order. */
interface AuthorRun {
	userId: string;
	posts: ChatMessage[];
	texts: string[];
	files: ThreadFile[];
}

/**
 * Returns the name the author of `posts` goes by on the platform, from the newest post that carries one, as
 * `ConversationTurn`'s `userName`: their full name, else their user name. Empty when no post carries one.
 */
function authorNameOf(posts: readonly ChatMessage[]): { userName?: string } {
	for (const post of [...posts].reverse()) {
		const author = post.author as { fullName?: unknown; userName?: unknown };
		for (const name of [author.fullName, author.userName]) {
			if (typeof name === "string" && name.trim() !== "") {
				return { userName: name.trim() };
			}
		}
	}
	return {};
}

/** Splits posts into runs of consecutive posts by the same author, keeping their order. */
function authorRuns(posts: readonly ChatMessage[]): AuthorRun[] {
	const runs: AuthorRun[] = [];
	for (const post of posts) {
		const files = threadFiles(post);
		const last = runs.at(-1);
		if (last?.userId === post.author.userId) {
			last.posts.push(post);
			last.texts.push(post.text);
			last.files.push(...files);
		} else {
			runs.push({
				userId: post.author.userId,
				posts: [post],
				texts: [post.text],
				files,
			});
		}
	}
	return runs;
}

/**
 * Returns the image and file attachments of `post` as plain data. The Chat SDK's `fetchData` is left behind
 * because the turn crosses a Durable Object RPC, which cannot carry functions; the conversation downloads from
 * `url`.
 */
function threadFiles(post: ChatMessage): ThreadFile[] {
	return (post.attachments ?? []).flatMap((attachment): ThreadFile[] => {
		if (
			(attachment.type !== "image" && attachment.type !== "file") ||
			typeof attachment.url !== "string" ||
			attachment.url === ""
		) {
			return [];
		}
		return [
			{
				name: attachment.name?.trim() || "file",
				mimeType: attachment.mimeType?.trim() || null,
				size:
					typeof attachment.size === "number" &&
					Number.isFinite(attachment.size)
						? attachment.size
						: null,
				url: attachment.url,
				messageId: post.id,
			},
		];
	});
}
