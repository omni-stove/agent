import type { ErrandService } from "@agent/errand-contract";
import { publicChannelCheckFrom } from "../api-tokens/checks";
import { type ApiTokenStore, apiTokensFor } from "../api-tokens/store";
import type { ApprovalChat } from "../approvals/poster";
import { approvalServiceFor } from "../approvals/service";
import type { BookingActionPayload } from "../bookings/card";
import {
	type BookingCalendar,
	BookingDesk,
	type BookingDeskDeps,
	type BookingOutcome,
	type BookingScreenshots,
} from "../bookings/desk";
import {
	type BookingGoogleLinks,
	bookingGoogleGrants,
	bookingGoogleLinksFor,
} from "../bookings/google";
import {
	type BookingMailboxes,
	bookingMailboxesOver,
} from "../bookings/mailbox";
import {
	BOOKING_CHECK_KIND,
	BOOKING_REMINDER_KIND,
	handleBookingCheck,
	handleBookingReminder,
} from "../bookings/reminder";
import { R2BookingScreenshots } from "../bookings/screenshots";
import { BookingStore } from "../bookings/store";
import type { CalendarChangeActionPayload } from "../calendar-changes/card";
import {
	CalendarChangeDesk,
	type CalendarChangeEvents,
	type CalendarChangeOutcome,
} from "../calendar-changes/desk";
import { CalendarChangeStore } from "../calendar-changes/store";
import { channelHistoryFor } from "../channel-history/reader";
import type { ChannelHistoryReader } from "../channel-history/types";
import { type ChannelNoteStore, channelNotesFor } from "../channel-notes/store";
import { type ChannelCreator, channelCreatorFor } from "../channels/create";
import { channelLocale } from "../channels/locale";
import {
	type ChatChannel,
	ConfigChannelResolver,
	repoForChannel,
} from "../channels/resolver";
import { sentryProjectFor } from "../channels/sentry";
import {
	type ChannelBindingStore,
	channelBindingsFor,
} from "../channels/store";
import { type ThreadFileDownloader, ThreadFileError } from "../chat/files";
import type { MembershipCheck } from "../chat/ingress";
import { platformOfThread, threadFileDownloader } from "../chat/platforms";
import { threadHistoryFor } from "../chat-history/readers";
import type { ThreadHistoryReader } from "../chat-history/types";
import { SlackActionTokens } from "../chat-search/action-tokens";
import { chatSearchFor } from "../chat-search/searchers";
import type { MessageSearcher } from "../chat-search/types";
import { checklistServiceFor } from "../checklists/service";
import type { ChecklistChat } from "../checklists/slack";
import {
	anthropicMessages,
	Conversation,
	type ConversationBookings,
	type ConversationDeps,
	type ConversationMail,
	type ConversationMailReplies,
	type ConversationPages,
	type ConversationReply,
	type ConversationTurn,
	type MessagesClient,
} from "../conversation/conversation";
import { ThreadHistory } from "../conversation/history";
import {
	D1ThreadDirectory,
	type RequestDirectory,
	type ThreadDirectory,
} from "../conversation/thread-directory";
import type { ToolGroup } from "../conversation/tool-groups";
import type { ApprovalToolDeps } from "../conversation/tools/approval";
import type { ChecklistToolDeps } from "../conversation/tools/checklist";
import type {
	FreeeExpenseDeps,
	FreeeSessions,
} from "../conversation/tools/freee";
import { imageFailureMessage } from "../conversation/tools/generate-image";
import type { AnswerQuestion } from "../conversation/tools/request-answer";
import type { SlotCalendar } from "../conversation/tools/search-booking-slots";
import type { HotelSearch } from "../conversation/tools/search-hotels";
import type { RestaurantSearch } from "../conversation/tools/search-restaurants";
import type { SurveyToolDeps } from "../conversation/tools/survey";
import { unattendedResult } from "../conversation/unattended";
import type { DecisionActionPayload } from "../decisions/card";
import {
	type AskOutcome,
	DecisionDesk,
	type DecisionOutcome,
} from "../decisions/desk";
import { DecisionStore } from "../decisions/store";
import { documentFoldersFor } from "../document-search/store";
import type {
	GoogleDocAppender,
	GoogleFileWriter,
	GoogleSheetAppender,
	NotionPageAppender,
	NotionPageWriter,
} from "../documents/types";
import { FreeeAccounting } from "../freee/accounting";
import { FreeeSessionError, freeeCredentialsFor } from "../freee/credentials";
import { freeeWords } from "../freee/messages";
import { gitHubClientFor } from "../github/client";
import { googleCalendarFor } from "../google/calendar";
import {
	type GoogleCalendarAgenda,
	googleCalendarAgendaFor,
} from "../google/calendar-agenda";
import { googleCalendarEventsFor } from "../google/calendar-events";
import { googleAccessTokensFor } from "../google/credentials";
import { googleGmailFor } from "../google/gmail";
import { gmailLinksFor } from "../google/gmail-drafts";
import { googleConfig } from "../google/keys";
import { type GoogleTasksClient, googleTasksFor } from "../google/tasks";
import { googleFileWriterFor } from "../google/writer";
import { hotPepperGourmetFrom } from "../hotpepper/gourmet";
import { DEFAULT_LOCALE, type Locale, type LocaleSource } from "../i18n/locale";
import { firstTurnLocale, ThreadLocaleStore } from "../i18n/thread-locale";
import { drawImage, orderLabel } from "../images/draw";
import {
	ImageGenerationError,
	type ImageGenerator,
} from "../images/generators";
import { imageWords } from "../images/messages";
import { imageGeneratorsFrom } from "../images/models";
import { type ImagePromptSource, writeImagePrompt } from "../images/prompt";
import {
	checkReferences,
	ImageReferenceError,
	MAX_REFERENCES,
	REFERENCE_TYPES,
	type ReferenceImage,
	type ReferenceRole,
} from "../images/references";
import {
	detailsRefusal,
	type FormImage,
	type ImageDetails,
	type ImageDraft,
	type ImageForm,
	type ImageRequestOutcome,
	type ImageRequestRecord,
	ImageRequestStore,
} from "../images/store";
import { imageTemplateWords } from "../images/template-messages";
import {
	type ImageTemplateStore,
	imageTemplatesFor,
} from "../images/templates";
import { ThreadImageStore } from "../images/thread-images";
import { fallbackUse, type ImageUse } from "../images/uses";
import type { ImapConnect } from "../imap/client";
import { confidentialChannelCheckFor } from "../mail-replies/channels";
import { mailAccountsFor } from "../mail-replies/mailboxes";
import { mailReplyStoreFor } from "../mail-replies/store";
import { mailboxesFor, mailReplyFlowFor } from "../mail-replies/worker";
import {
	type MeetingPrepPress,
	readMeetingPrep,
} from "../meeting-prep/actions";
import type { MeetingPrepActionPayload } from "../meeting-prep/card";
import { type MeetingPrep, meetingPrepFor } from "../meeting-prep/prep";
import type { MeetingActionPayload } from "../meetings/card";
import {
	MeetingDesk,
	type MeetingEvents,
	type MeetingOutcome,
} from "../meetings/desk";
import { MeetingStore } from "../meetings/store";
import { requestEventLogFor, usageLedgerFor } from "../metrics/ledger";
import { estimateCostUsd } from "../metrics/pricing";
import { DesignDecisions } from "../non-goals/design-decisions";
import {
	type AgendaMeetingPrep,
	handleNotice,
	NOTICE_KIND,
	PromptRequesterNotAllowedError,
	type PromptRunner,
	type WeeklyReportRunner,
} from "../notices/notices";
import { MeetingPrepNoteStore } from "../notices/prep-notes";
import { NoticeStore } from "../notices/store";
import { D1IssueThreadLookup } from "../notify/issue-links";
import { D1RunLedger } from "../notify/runs";
import { NotionApiPageWriter } from "../notion/writer";
import { slackPeopleFor } from "../people/slack";
import { planGist } from "../planner/gist";
import { plannerWords } from "../planner/messages";
import { plannerSummary } from "../planner/summary";
import type { PlannerWebhook } from "../planner/types";
import { launchPreviewBrowser } from "../preview/browser";
import { type PreviewLoginStore, previewLoginsFor } from "../preview/logins";
import { capturePreview } from "../preview/post";
import { PreviewStore, type PreviewTarget } from "../preview/store";
import type { HandoverActionPayload } from "../progress/card";
import {
	type HandoverOutcome,
	ProgressDesk,
	type ProgressPost,
	type ProgressSentry,
} from "../progress/desk";
import { ProgressReports } from "../progress/reports";
import { HandoverStore } from "../progress/store";
import { type ProposalStore, proposalStoreFor } from "../proposals/store";
import type { QuestionActionPayload } from "../questions/card";
import { type AnswerOutcome, QuestionDesk } from "../questions/desk";
import { QuestionError } from "../questions/errors";
import { ThreadStore } from "../questions/store";
import { rakutenTravelFrom } from "../rakuten/travel";
import { D1ReferenceLedger } from "../references/ledger";
import { referenceReaderFor } from "../references/reader";
import {
	SlackReferenceReader,
	type SlackThreadReader,
} from "../references/slack";
import type { ReferenceLedger, ReferenceReader } from "../references/types";
import {
	type RelayChannelCheck,
	relayChannelCheckFor,
} from "../relays/channels";
import { type RelayStore, relayStoreFor } from "../relays/store";
import {
	type ReleaseDemoStore,
	releaseDemoStoreFor,
} from "../release-demos/store";
import {
	type ReminderCard,
	type ReminderOutcome,
	Reminders,
	type ReminderTarget,
} from "../reminders/reminders";
import {
	BackgroundResearch,
	RESEARCH_FINISH_KIND,
	RESEARCH_QUESTION_KIND,
} from "../research/research";
import { type ResearchRunLedger, researchRunsFor } from "../research/runs";
import { ResearchStore } from "../research/store";
import { SentryApi } from "../sentry/api";
import { compareErrorsSinceMerge } from "../sentry/regression";
import {
	disabledGroupsFor,
	type SettingsStore,
	settingsStoreFor,
} from "../settings/store";
import {
	type UserSettingsStore,
	userSettingsFor,
} from "../settings/user-settings";
import type { SurveyChat } from "../surveys/poster";
import { surveyServiceFor } from "../surveys/service";
import type {
	ChannelResolver,
	ChannelsConfig,
	ChatUser,
	Env,
	GitHubOperations,
	IssueRunLookup,
	IssueThreadLink,
	IssueThreadLookup,
	IssueUnlinker,
	ModelTokens,
	Platform,
	QuestionRecord,
	RepoName,
	RequestEventLog,
	RequestRecord,
	ThreadFile,
	ThreadGitHubEvent,
	ThreadPost,
	UnattendedRunInput,
	UsageLedger,
	UserRegistry,
	WorkflowResultEnvelope,
} from "../types";
import type { AdminCheck } from "../users/admins";
import { membershipFor } from "../users/membership";
import { userRegistryFor } from "../users/registry";
import { type WebPageStore, webPagesFor } from "../web-pages/store";
import { type WeeklyReport, weeklyReportFor } from "../weekly-report/report";
import { type XSearcher, xSearchFrom } from "../x-search/client";
import type { SqlRun } from "./thread-schema";

// Enough for the ask that a short follow-up continues, without resending a long thread on every turn.
const HISTORY_LENGTH = 20;

// Enough to go back over a drawing and its revisions without the list outgrowing the turn.
const LISTED_IMAGES = 20;

// Only the usual name: GitHub's readme endpoint would find other names, but readFile is what GitHubOperations offers.
const README_PATH = "README.md";

/** A question card the thread already shows, to be edited into `questionCard(request, questions)`. */
export interface CardRedraw {
	/** The chat message ID of the card. */
	messageId: string;
	request: RequestRecord;
	questions: QuestionRecord[];
}

/**
 * What {@link ThreadSession.converse} returns: the conversation's reply, and the card to redraw if any. The
 * turn's token usage is recorded by the session rather than returned.
 */
export interface ThreadReply extends Omit<ConversationReply, "usage"> {
	/** Set when the turn recorded an answer in words and the request's card is known; `null` otherwise. */
	card: CardRedraw | null;
}

/**
 * What a scheduled notice carries to {@link ThreadSession.receiveNotice}: `kind` picks the handler, and the rest is
 * the handler's own. It is stored in the Agent's schedule table as JSON, so it must be plain data.
 */
export interface NoticePayload {
	kind: string;
	[key: string]: unknown;
}

/** Where a notice's handler posts: the thread itself, or the top level of a channel. */
export interface NoticePoster {
	/** Posts Markdown to the thread. */
	thread(markdown: string): Promise<void>;
	/** Posts Markdown at the top level of `channel`, outside of any thread. */
	channel(channel: ChatChannel, markdown: string): Promise<void>;
	/** Posts `posts` to the thread as a turn's posts are, redrawing the card a booking already has. */
	posts(posts: ThreadPost[]): Promise<void>;
}

/**
 * Handles one kind of notice when its schedule wakes up. A throw leaves the schedule to retry the notice, so a
 * handler must post at most once per notice it has recorded as sent.
 */
export type NoticeHandler = (
	payload: NoticePayload,
	post: NoticePoster,
) => Promise<void>;

/**
 * What {@link ThreadSession} works with. Every dependency but `env`, `run`, `threadId`, `schedule`,
 * `scheduleNotice` and `cancelNotice` defaults to the real one.
 */
export interface ThreadSessionDeps {
	env: Env;
	/** The thread's SQLite, already migrated (see `migrateThreadSchema`). */
	run: SqlRun;
	/** The Chat SDK thread ID: the thread Agent's name. Reminders link to cards in it. */
	threadId: string;
	/**
	 * Schedules a reminder on the thread Agent (its `this.schedule(at, "sendReminder", target)`); the
	 * conversation's `request` uses it for the end of a postponement by `pause_reminders`.
	 */
	schedule: (at: Date, target: ReminderTarget) => Promise<void>;
	/**
	 * Schedules `payload` to reach {@link ThreadSession.receiveNotice} at `at` (the thread Agent's
	 * `this.schedule(at, "sendNotice", payload)`).
	 *
	 * @returns The schedule's ID, for {@link ThreadSessionDeps.cancelNotice}.
	 */
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	/**
	 * Cancels a schedule {@link ThreadSessionDeps.scheduleNotice} made.
	 *
	 * @returns `false` if there was no such schedule (it has run already, or was cancelled).
	 */
	cancelNotice: (scheduleId: string) => Promise<boolean>;
	github?: GitHubOperations;
	messages?: MessagesClient;
	users?: UserRegistry;
	/** Who is an admin of the agent; defaults to the conversation's (`ConversationDeps.admins`). */
	admins?: AdminCheck;
	/**
	 * Tells whether whoever asked for a run no one watches may still use the agent, checked before each run
	 * ({@link ThreadSession.runUnattended}); defaults to `membershipFor(env)`.
	 */
	membership?: MembershipCheck;
	/** The API tokens `api_token` issues, lists and revokes; defaults to D1's `api_tokens` (`apiTokensFor`). */
	apiTokens?: ApiTokenStore;
	/** The channels' bindings; defaults to D1's `channel_bindings` (`channelBindingsFor`). */
	bindings?: ChannelBindingStore;
	/** The settings the admins change in chat; defaults to D1's (`settingsStoreFor`). */
	settings?: SettingsStore;
	/** What each user set for themself; defaults to D1's (`userSettingsFor`). */
	userSettings?: UserSettingsStore;
	/** The repos' sign-ins to their previews; defaults to D1's (`previewLoginsFor`). */
	previewLogins?: PreviewLoginStore;
	/** The improvement proposals posted to the channels, for `proposal`; defaults to D1's (`proposalStoreFor`). */
	proposals?: ProposalStore;
	/** The drafts of the release demo videos, for `release_demo`; defaults to D1's (`releaseDemoStoreFor`). */
	releaseDemos?: ReleaseDemoStore;
	/** Resolves a channel's repo; defaults to the `bindings` as read at the start of the turn. */
	channels?: ChannelResolver;
	/**
	 * The language a channel's binding names, which a thread whose first turn tells none is shown in; defaults to
	 * the `bindings`' (`channelLocale`).
	 */
	channelLocale?: (channel: ChatChannel) => Locale | null;
	directory?: ThreadDirectory & RequestDirectory;
	/**
	 * Defaults to D1's `issue_links` and `threads`; `request`'s `change` also forgets with it the manual issues it
	 * withdraws when it plans a request again.
	 */
	links?: IssueThreadLookup & IssueUnlinker;
	/** The runs in flight on an issue, for `request`'s `read` and `change`; defaults to D1's `runs`. */
	runs?: IssueRunLookup;
	/** Defaults to reading Slack, Notion, Google, Figma and Sentry with the Worker's secrets (`referenceReaderFor`). */
	reader?: ReferenceReader;
	/** Defaults to D1's `issue_references` and the `SNAPSHOTS` bucket. */
	ledger?: ReferenceLedger;
	/** Reads Slack threads for `chat_thread`'s `read_linked`; defaults to the bot's `SLACK_BOT_TOKEN`. */
	slackThreads?: SlackThreadReader;
	/**
	 * Searches the Slack workspace's and Discord server's posts for `search_messages`; defaults to
	 * {@link chatSearchFor} over the env.
	 */
	chatSearch?: Partial<Record<"slack" | "discord", MessageSearcher>>;
	/**
	 * Reads Slack's public channels over a period for `channel_history`; defaults to {@link channelHistoryFor} over
	 * the env.
	 */
	channelHistory?: ChannelHistoryReader;
	/**
	 * Reads the thread itself for `chat_thread`'s `read_this` (a Slack or Discord thread's posts, a Teams meeting
	 * chat's transcript); defaults to {@link threadHistoryFor} over the env.
	 */
	threadHistory?: Partial<Record<Platform, ThreadHistoryReader>>;
	/**
	 * Adds a meeting the requester picked to their calendar with invitations; defaults to
	 * `googleCalendarEventsFor(env)`.
	 */
	meetingEvents?: MeetingEvents;
	/**
	 * Reads the requester's own calendar for `calendar`'s `list` and the morning agendas; defaults to
	 * `googleCalendarAgendaFor(env)`.
	 */
	calendarAgenda?: Pick<GoogleCalendarAgenda, "listEvents">;
	/**
	 * Reads, creates, changes, deletes and answers the requester's events once they confirm a calendar change card
	 * (`calendar`'s `create`, `update`, `delete` and `respond`); defaults to `googleCalendarEventsFor(env)`.
	 */
	calendarChangeEvents?: CalendarChangeEvents;
	/**
	 * Reads and writes the requester's Google Tasks for `task` and the to-dos of the morning agendas; defaults to
	 * `googleTasksFor(env)`.
	 */
	tasks?: GoogleTasksClient;
	/**
	 * Drafts the weekly reports of the `weekly_report` reminders (`reminder`'s `set` with `weekly_report`); defaults to
	 * `weeklyReportFor(env)`.
	 */
	weeklyReport?: Pick<WeeklyReport, "draft">;
	/**
	 * Writes the prep of the meetings of the morning agendas set with `meeting_prep`; defaults to `meetingPrepFor(env)`.
	 */
	meetingPrep?: Pick<MeetingPrep, "prepare">;
	/**
	 * The people's mailboxes and their links, for `mail` and `mail_watch`; defaults to Gmail, Outlook and IMAP over the
	 * users' links in D1 (`mailboxesFor` with {@link ThreadSessionDeps.imapConnect}, `gmailLinksFor`, `mailAccountsFor`).
	 */
	mail?: ConversationMail;
	/**
	 * Opens IMAP's TLS connections (`workersImapConnect` in the thread's Agent); without it no IMAP mailbox is read, as
	 * `cloudflare:sockets` only loads in the Workers runtime.
	 */
	imapConnect?: ImapConnect;
	/**
	 * What `mail`'s `answer` and `mail_watch` reach besides {@link ThreadSessionDeps.mail}; defaults to D1's mail
	 * replies and the mail replies' flow (`mailReplyFlowFor`) posting through {@link ThreadSessionDeps.postToChannel}
	 * and {@link ThreadSessionDeps.postToThread}, and to none (neither is offered) without both of those.
	 */
	mailReplies?: ConversationMailReplies;
	/**
	 * Posts Markdown in a thread in the agent's name, through the ingress Agent (`IngressAgent.postToThread`); the mail
	 * replies post their progress through it.
	 */
	postToThread?: (threadId: string, markdown: string) => Promise<void>;
	/**
	 * Keeps `task` running after the turn that began it returns (the Durable Object's `waitUntil`), so that an email
	 * `mail`'s `answer` took is worked on at once; without it, the 5-minute sweep takes it up.
	 */
	defer?: (task: Promise<unknown>) => void;
	/** The notes of a channel, for `channel_note` and `<channel_notes>`; defaults to D1's (`channelNotesFor`). */
	channelNotes?: (channel: ChatChannel) => ChannelNoteStore;
	/** Creates the channels of `create_channel`; defaults to the platforms' APIs with the Worker's secrets. */
	createChannel?: ChannelCreator;
	/**
	 * The records of the pages `web_page` publishes; defaults to D1's `web_pages` (`webPagesFor`). The tool is offered
	 * only when `PAGES_ORIGIN` is set.
	 */
	webPages?: WebPageStore;
	/**
	 * Searches posts on X for `web_search` and the background research; defaults to xAI's API with `XAI_API_KEY` and
	 * `XAI_MODEL` (`xSearchFrom`), `null` when either is missing.
	 */
	xSearch?: XSearcher | null;
	/** Who asked for how much background research, across threads; defaults to D1's `research_runs`. */
	researchRuns?: ResearchRunLedger;
	/**
	 * Creates Notion pages and adds to existing ones; defaults to the integration's `NOTION_TOKEN`
	 * ({@link NotionApiPageWriter}).
	 */
	notionWriter?: NotionPageWriter & NotionPageAppender;
	/**
	 * Creates Google Docs, Sheets and Slides files, adds to existing Docs and Sheets files, and creates the minutes documents of
	 * meetings; defaults to the requester's linked Google account (`googleFileWriterFor`, over
	 * `googleAccessTokensFor(env)`).
	 */
	googleWriter?: GoogleFileWriter & GoogleDocAppender & GoogleSheetAppender;
	/**
	 * Posts Markdown at the top level of another channel in the agent's name, through the ingress Agent
	 * (`IngressAgent.postToChannel`), and returns the thread ID of the replies to it; `channel_post` delivers
	 * through it. Without it `channel_post` is not offered.
	 */
	postToChannel?: (channel: ChatChannel, markdown: string) => Promise<string>;
	/**
	 * Tells whether a channel `send` names is a public one of the workspace or server; defaults to the platforms'
	 * APIs with the Worker's secrets (`relayChannelCheckFor`).
	 */
	relayChannels?: RelayChannelCheck;
	/** Where `send` records what it delivered; defaults to D1's `relays` (`relayStoreFor`). */
	relays?: Pick<RelayStore, "record">;
	/**
	 * Posts and rewrites the cards of `survey`'s questions in Slack, through the ingress Agent. With it, `survey` works
	 * over D1's questions and Slack with the Worker's secrets (`surveyServiceFor`); without it or
	 * {@link ThreadSessionDeps.surveys}, `survey` is not offered.
	 */
	surveyChat?: SurveyChat;
	/** What `survey` reaches, in place of what {@link ThreadSessionDeps.surveyChat} builds. */
	surveys?: SurveyToolDeps;
	/**
	 * Posts and rewrites the checklists' cards in Slack, through the ingress Agent. With it, `checklist` works over D1's
	 * checklists and Slack with the Worker's secrets (`checklistServiceFor`); without it or
	 * {@link ThreadSessionDeps.checklists}, `checklist` is not offered.
	 */
	checklistChat?: ChecklistChat;
	/** What `checklist` reaches, in place of what {@link ThreadSessionDeps.checklistChat} builds. */
	checklists?: ChecklistToolDeps;
	/**
	 * Completes the checklists' steps that `user`'s GitHub registration completes, through the ingress Agent
	 * (`IngressAgent.checkChecklistLink`). Run in {@link ThreadSessionDeps.defer} once `access` registers someone; a
	 * failure is logged and left for the sweep.
	 */
	checklistGitHubLinked?: (user: ChatUser) => Promise<void>;
	/**
	 * Posts and rewrites the approvals' cards in Slack, through the ingress Agent. With it, `approval` works over D1's
	 * approvals, Slack, the registered folders and the model with the Worker's secrets (`approvalServiceFor`), its
	 * materials gathered in {@link ThreadSessionDeps.defer} after the reply, and `document_folder` over D1's folders;
	 * without it or {@link ThreadSessionDeps.approvals}, neither is offered.
	 */
	approvalChat?: ApprovalChat;
	/** What `approval` reaches, in place of what {@link ThreadSessionDeps.approvalChat} builds. */
	approvals?: ApprovalToolDeps;
	/** What `document_folder` reaches besides the users and the admins, in place of D1's folders and Google tokens. */
	documentFolders?: ConversationDeps["documentFolders"];
	/** The callers' freee sessions; defaults to D1's `freee_links` with the Worker's freee secrets. */
	freeeSessions?: FreeeSessions;
	/** Calls freee's API; defaults to the real one. */
	freeeAccounting?: FreeeExpenseAccounting;
	/**
	 * Looks up 楽天トラベル's vacancies for `search_hotels` (`null` for Rakuten not set up); defaults to Rakuten's API
	 * with `RAKUTEN_APPLICATION_ID` and `RAKUTEN_ACCESS_KEY`, sending the turn's origin as `Referer`.
	 */
	hotels?: HotelSearch | null;
	/**
	 * Looks up ホットペッパーグルメ's restaurants for `search_restaurants` (`null` for Hot Pepper not set up); defaults
	 * to Hot Pepper's API with `HOTPEPPER_API_KEY`.
	 */
	restaurants?: RestaurantSearch | null;
	/**
	 * Draws the images of `generate_image`, by category; defaults to the models `IMAGE_MODELS` sets, with the
	 * providers' API keys (`imageGeneratorsFrom`).
	 */
	imageGenerators?: Partial<Record<ImageUse, ImageGenerator>>;
	/**
	 * Downloads files uploaded to the thread; defaults to the downloader of the thread's platform
	 * (`threadFileDownloader`; Slack's with `SLACK_BOT_TOKEN`).
	 */
	threadFiles?: ThreadFileDownloader;
	/** Where the request's milestones are recorded; defaults to D1's `request_events`. */
	events?: RequestEventLog;
	/** Where the conversation's token usage is recorded; defaults to D1's `llm_usage` (`usageLedgerFor`). */
	usageLedger?: UsageLedger;
	/** The errand Worker that searches and books on restaurant sites; defaults to the `ERRAND` Service Binding. */
	errand?: ErrandService;
	/**
	 * Keeps errand's screenshots for the booking cards, as URLs on `origin` (the Worker's public origin, `null`
	 * while it is not known); defaults to the `SNAPSHOTS` bucket ({@link R2BookingScreenshots}).
	 */
	bookingScreenshots?: (origin: string | null) => BookingScreenshots;
	/**
	 * The requester's mailboxes, searched for a booking's confirmation mail; defaults to `bookingMailboxesOver` with
	 * {@link ThreadSessionDeps.mail}'s mailboxes and links and `googleGmailFor(env)` for Gmail.
	 */
	mailbox?: BookingMailboxes;
	/** The requester's calendar, which a booking is added to; defaults to `googleCalendarEventsFor(env)`. */
	calendarEvents?: BookingCalendar;
	/** The requester's free/busy, which free slots are checked against; defaults to `googleCalendarFor(env)`. */
	freeBusy?: SlotCalendar;
	/** The users' Google links, for the email to book with and the scopes; defaults to D1's `google_links`. */
	googleLinks?: BookingGoogleLinks;
	/**
	 * Shoots a pull request's preview and builds its post; defaults to `capturePreview` with Browser Rendering
	 * (`BROWSER`), the `SNAPSHOTS` bucket and the repos' sign-ins (`previewLogins`).
	 */
	capturePreview?: (
		target: PreviewTarget,
		prUrl: string,
		locale: Locale,
	) => Promise<ProgressPost>;
	/**
	 * Compares a repo's Sentry errors around a finished request's first merge; defaults to the channel bindings'
	 * `sentry` and Sentry's API with `SENTRY_TOKEN`.
	 */
	sentry?: ProgressSentry;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * One chat thread's handling over the thread's SQLite: the conversation model's turns, the planner's results,
 * the workflows' results and the GitHub App's events about the thread's issues, the buttons of the question,
 * decision, handover, booking, meeting and calendar change cards, the reminders about unanswered cards, and the scheduled notices:
 * the reminders users set (`notice`), a booking's reminder the day before (`booking_reminder`), and the questions and
 * summary of the thread's background research (`research_question`, `research_finish`), whose tokens are recorded as
 * the conversation's; and the runs no one watches of the `prompt` reminders and the API's turns
 * ({@link ThreadSession.runUnattended}).
 *
 * `ThreadAgent` builds one over its Durable Object storage and forwards its RPC methods here; tests build one
 * over node:sqlite with fake GitHub and Messages API clients. The default clients are created on first use, so
 * a malformed secret fails the call that needs it rather than the thread's start.
 */
export class ThreadSession {
	readonly #deps: ThreadSessionDeps;
	readonly #store: ThreadStore;
	readonly #decisions: DecisionStore;
	readonly #handovers: HandoverStore;
	readonly #reports: ProgressReports;
	readonly #bookings: BookingStore;
	readonly #history: ThreadHistory;
	readonly #previews: PreviewStore;
	readonly #slackActionTokens: SlackActionTokens;
	readonly #imageRequests: ImageRequestStore;
	readonly #threadImages: ThreadImageStore;
	readonly #notices: NoticeStore;
	readonly #prepNotes: MeetingPrepNoteStore;
	readonly #meetings: MeetingStore;
	#meetingDesk: MeetingDesk | undefined;
	readonly #calendarChanges: CalendarChangeStore;
	#calendarChangeDesk: CalendarChangeDesk | undefined;
	#calendarAgenda: Pick<GoogleCalendarAgenda, "listEvents"> | undefined;
	#tasks: GoogleTasksClient | undefined;
	#github: GitHubOperations | undefined;
	#messages: MessagesClient | undefined;
	#users: UserRegistry | undefined;
	#events: RequestEventLog | undefined;
	#googleLinks: BookingGoogleLinks | undefined;
	#mail: ConversationMail | undefined;
	readonly #locales: ThreadLocaleStore;
	readonly #locale: LocaleSource = () => this.locale();
	readonly #noticeHandlers = new Map<string, NoticeHandler>();
	readonly #xSearch: XSearcher | null;
	readonly #research: BackgroundResearch;

	constructor(deps: ThreadSessionDeps) {
		this.#deps = deps;
		this.#locales = new ThreadLocaleStore(deps.run);
		this.#store = new ThreadStore(deps.run, deps.now, this.#locale);
		this.#decisions = new DecisionStore(deps.run, deps.now, this.#locale);
		this.#handovers = new HandoverStore(deps.run, deps.now);
		this.#reports = new ProgressReports(deps.run, deps.now);
		this.#bookings = new BookingStore(deps.run, deps.now);
		this.#history = new ThreadHistory(deps.run, deps.now);
		this.#previews = new PreviewStore(deps.run, deps.now);
		this.#slackActionTokens = new SlackActionTokens(deps.run, deps.now);
		this.#threadImages = new ThreadImageStore(deps.run, deps.now);
		this.#imageRequests = new ImageRequestStore(
			deps.run,
			deps.now,
			this.#locale,
		);
		this.#notices = new NoticeStore(deps.run, deps.now);
		this.#prepNotes = new MeetingPrepNoteStore(deps.run, deps.now);
		this.#meetings = new MeetingStore(deps.run, deps.now);
		this.#calendarChanges = new CalendarChangeStore(deps.run, deps.now);
		const prompt = this.#promptRunner();
		const weeklyReport = this.#weeklyReportRunner();
		this.handleNotices(
			NOTICE_KIND,
			handleNotice({
				store: this.#notices,
				scheduleNotice: deps.scheduleNotice,
				channel: () => this.#boundChannel(),
				locale: this.#locale,
				calendar:
					deps.freeBusy ??
					googleCalendarFor(deps.env, { locale: this.#locale }),
				agenda: this.#calendarAgendaOf(),
				tasks: this.#tasksOf(),
				...(prompt === undefined ? {} : { prompt }),
				...(weeklyReport === undefined ? {} : { weeklyReport }),
				meetingPrep: this.#agendaMeetingPrep(),
				// Kept as the agent's reply, so that a reply in the thread is answered with the draft in view.
				remember: (user, markdown) => this.#history.record(user, [], markdown),
				now: deps.now,
			}),
		);
		this.handleNotices(BOOKING_REMINDER_KIND, (payload, post) =>
			handleBookingReminder(
				{ store: this.#bookings, locale: this.#locale },
				payload,
				post,
			),
		);
		// No request brings the Worker's origin here, so a new screenshot is not kept and the card keeps the one it has.
		this.handleNotices(BOOKING_CHECK_KIND, (payload, post) =>
			handleBookingCheck(
				(bookingId) =>
					new BookingDesk(this.#bookingDeskDeps(null)).reconcile(bookingId),
				this.#locale,
				payload,
				post,
			),
		);
		this.#xSearch =
			deps.xSearch !== undefined
				? deps.xSearch
				: xSearchFrom({
						apiKey: deps.env.XAI_API_KEY,
						model: deps.env.XAI_MODEL,
					});
		this.#research = new BackgroundResearch({
			store: new ResearchStore(deps.run, deps.now),
			runs: deps.researchRuns ?? researchRunsFor(deps.env),
			threadId: deps.threadId,
			scheduleNotice: deps.scheduleNotice,
			// The Messages API client is made on first use, so that a malformed key fails the call rather than the start.
			messages: { create: (params) => this.#messagesClient().create(params) },
			x: this.#xSearch,
			locale: this.#locale,
			// The research's searches and summary are the conversation's, asked for by a turn of this thread.
			recordUsage: (usage) =>
				this.#recordUsage(usage, () => this.#usageTarget()),
			now: deps.now,
		});
		this.handleNotices(RESEARCH_QUESTION_KIND, this.#research.handleQuestion);
		this.handleNotices(RESEARCH_FINISH_KIND, this.#research.handleFinish);
	}

	/**
	 * Returns the language the thread's cards, reasons and replies are written in: the one decided for the thread,
	 * or `ja` while none has been.
	 */
	locale(): Locale {
		return this.#locales.get() ?? DEFAULT_LOCALE;
	}

	/**
	 * Registers the handler that {@link receiveNotice} gives the notices of `kind` to.
	 *
	 * @throws If `kind` already has a handler, since the notices scheduled for it would reach only one of them.
	 */
	handleNotices(kind: string, handler: NoticeHandler): void {
		if (this.#noticeHandlers.has(kind)) {
			throw new Error(`notices of kind ${kind} already have a handler`);
		}
		this.#noticeHandlers.set(kind, handler);
	}

	/**
	 * Gives a notice whose schedule ({@link ThreadSessionDeps.scheduleNotice}) woke up to the handler registered for
	 * its kind ({@link handleNotices}). A payload without a kind, or of a kind no handler takes (one scheduled by a
	 * release that had it), is logged and dropped rather than thrown, which would only have it retried.
	 *
	 * @throws What the handler throws, so that the schedule retries the notice.
	 */
	async receiveNotice(payload: unknown, post: NoticePoster): Promise<void> {
		const kind =
			typeof payload === "object" &&
			payload !== null &&
			"kind" in payload &&
			typeof payload.kind === "string"
				? payload.kind
				: null;
		const handler = kind === null ? undefined : this.#noticeHandlers.get(kind);
		if (handler === undefined) {
			console.warn(
				`notice in ${this.#deps.threadId} dropped: no handler takes ${JSON.stringify(payload)}`,
			);
			return;
		}
		await handler(payload as NoticePayload, post);
	}

	/**
	 * Keeps the thread at {@link DEFAULT_LOCALE} when a webhook reaches it before any turn decided its language, so
	 * that a later turn in another language does not switch what it has already been shown.
	 */
	#settleLocale(): void {
		this.#locales.decide(DEFAULT_LOCALE);
	}

	/**
	 * Answers a turn of the thread with the conversation model (see {@link Conversation.reply}), showing it the
	 * thread's latest exchanges, and then records the turn's posts and reply among them.
	 *
	 * The thread's first turn decides the thread's language (`firstTurnLocale`, from its posts or else its
	 * channel's); a later turn leaves it as it is, whatever language its posts are in.
	 *
	 * The turn's token usage is recorded per model in the usage ledger with the thread's parent issue (or else the
	 * channel's repo) before returning; a failure to record it is logged and does not stop the reply.
	 *
	 * @returns What to post to the thread: post `text` when it is not `null` and then `posts` (remembering the
	 *   cards among them as the thread's other posts are), show `ephemeral` to the turn's user alone when it is not
	 *   `null`, and edit `card` when it is set so that the card shows the answers given in words.
	 */
	async converse(turn: ConversationTurn): Promise<ThreadReply> {
		let loaded: Promise<ChannelsConfig> | undefined;
		const bindings = () => {
			loaded ??= this.#bindings().load();
			return loaded;
		};
		if (this.#locales.get() === null) {
			const ofChannel =
				this.#deps.channelLocale === undefined
					? channelLocale(turn.channel, await bindings())
					: this.#deps.channelLocale(turn.channel);
			this.#locales.decide(firstTurnLocale(turn.posts, ofChannel));
		}
		// The turn's exchanges are stamped with its start, so that a request filed during the turn is newer than
		// the posts that led to it.
		const startedAt = (this.#deps.now ?? Date.now)();
		// Read before the turn: a request filed by this turn must not claim the posts that led to it.
		const before = this.#store.latestRequest();
		const openRequestId =
			before !== null &&
			(before.status === "planning" || before.status === "waiting")
				? before.id
				: null;
		const desk = this.#desk();
		const channels =
			this.#deps.channels ?? new ConfigChannelResolver(await bindings());
		let answered: AnswerOutcome | null = null;
		const promptUsage: ModelTokens[] = [];
		this.#rememberImages(turn.files ?? []);
		const { usage, ...reply } = await new Conversation(
			this.#conversationDeps({
				channel: turn.channel,
				channels,
				origin: turn.origin ?? null,
				answer: async (input) => {
					const outcome = await desk.answerWaiting(input);
					if (
						outcome.kind === "recorded" ||
						outcome.kind === "replanned" ||
						outcome.kind === "replan_failed"
					) {
						answered = outcome;
					}
					return outcome;
				},
				promptUsage,
				disabledTools: await this.#disabledTools(turn.channel),
			}),
		).reply({
			...turn,
			...this.#slackActionTokenFor(turn),
			history: this.#history.recent(HISTORY_LENGTH, false),
		});
		this.#history.record(
			turn.user,
			turn.posts,
			reply.text,
			startedAt,
			openRequestId,
		);
		await this.#recordUsage([...usage, ...promptUsage], () => {
			// The request is read after the turn, so that the parent issue `request`'s `open` just created is counted.
			const target = this.#usageTarget();
			if (target.issueNumber !== null) {
				return target;
			}
			const bound = repoForChannel(channels, turn.channel, this.locale());
			return { repo: bound.ok ? bound.repo : null, issueNumber: null };
		});
		return { ...reply, card: this.#redraw(answered) };
	}

	/**
	 * Runs a prompt no one watches in this thread (an `UnattendedRun`): a `prompt` reminder's when it is due, and
	 * an API request's (`POST /api/turns`) in the thread of its post. The conversation answers it as a turn of
	 * `input.prompt` by `input.requestedBy` in the channel `input.channelId`, narrowed to the tools that read
	 * (`Conversation.reply` with `unattended`), and the model's text is returned unless it called `stay_silent`
	 * (`unattendedResult`).
	 *
	 * Every run checks again that the requester may still use the agent (`membershipFor`) and reads the tool groups
	 * turned off in the channel, which the conversation leaves out as in a watched turn. With `reminders` off, a
	 * scheduled run does nothing and returns `null`, so the prompt stops with the channel's reminders and starts again
	 * when they are turned back on. The thread's language is decided from the prompt when no turn decided it yet. The
	 * tokens are recorded as the conversation's in this thread, under the channel's bound repo. An API run is kept in
	 * the thread's history, so that a reply in the thread can follow it up; a scheduled run's result is kept by its
	 * reminder (`NoticeStore.ran`) instead.
	 *
	 * The thread's Agent stays free to answer other posts while a run waits on the Messages API and the tools, as
	 * neither holds the Durable Object's input gate.
	 *
	 * @returns The text to post, or `null` when there is nothing to tell.
	 * @throws {PromptRequesterNotAllowedError} When the requester may no longer use the agent.
	 * @throws {Error} For an API run in a channel that turned the `api` group off, and when the thread's state or the
	 *   settings cannot be read.
	 * @feature reminder
	 */
	async runUnattended(input: UnattendedRunInput): Promise<string | null> {
		const user = input.requestedBy;
		const channel: ChatChannel = {
			platform: user.platform,
			channelId: input.channelId,
		};
		const membership = this.#deps.membership ?? membershipFor(this.#deps.env);
		if (!(await membership(user))) {
			throw new PromptRequesterNotAllowedError(
				`${user.platform}:${user.userId} may no longer use the agent`,
			);
		}
		const disabledTools = await this.#disabledTools(channel);
		if (input.trigger === "schedule" && disabledTools.has("reminders")) {
			console.info(
				`a prompt in ${this.#deps.threadId} did not run: reminders are turned off in its channel`,
			);
			return null;
		}
		if (input.trigger === "api" && disabledTools.has("api")) {
			throw new Error(
				`the API is turned off in ${channel.platform} channel ${channel.channelId}`,
			);
		}
		let loaded: Promise<ChannelsConfig> | undefined;
		const bindings = () => {
			loaded ??= this.#bindings().load();
			return loaded;
		};
		if (this.#locales.get() === null) {
			const ofChannel =
				this.#deps.channelLocale === undefined
					? channelLocale(channel, await bindings())
					: this.#deps.channelLocale(channel);
			this.#locales.decide(firstTurnLocale([input.prompt], ofChannel));
		}
		const startedAt = (this.#deps.now ?? Date.now)();
		const channels =
			this.#deps.channels ?? new ConfigChannelResolver(await bindings());
		const desk = this.#desk();
		const promptUsage: ModelTokens[] = [];
		const { usage, ...reply } = await new Conversation(
			this.#conversationDeps({
				channel,
				channels,
				origin: null,
				answer: (answer) => desk.answerWaiting(answer),
				promptUsage,
				disabledTools,
			}),
		).reply({
			threadId: this.#deps.threadId,
			threadUrl:
				platformOfThread(this.#deps.threadId)?.parseThreadId(
					this.#deps.threadId,
				)?.url ?? "",
			channel,
			user,
			posts: [input.prompt],
			unattended: {
				trigger: input.trigger,
				previousResult: input.previousResult,
			},
		});
		const result = unattendedResult(reply);
		if (input.trigger === "api") {
			this.#history.record(user, [input.prompt], result, startedAt, null);
		}
		await this.#recordUsage([...usage, ...promptUsage], () => {
			const bound = repoForChannel(channels, channel, this.locale());
			return { repo: bound.ok ? bound.repo : null, issueNumber: null };
		});
		return result;
	}

	/**
	 * Builds what the conversation works with for a turn in `channel`, over the thread's stores and the session's
	 * clients: the same for a watched turn ({@link converse}) and a run no one watches ({@link runUnattended}).
	 *
	 * @param input `channels` resolves the channels' repos as read for the turn; `origin` is the Worker's public
	 *   origin the turn came through, `null` when none is known; `answer` records a free-form answer on the waiting
	 *   request; `promptUsage` collects the tokens of the prompts images are drawn from; `disabledTools` are the tool
	 *   groups turned off in `channel`.
	 */
	#conversationDeps(input: {
		channel: ChatChannel;
		channels: ChannelResolver;
		origin: string | null;
		answer: AnswerQuestion;
		promptUsage: ModelTokens[];
		disabledTools: ReadonlySet<ToolGroup>;
	}): ConversationDeps {
		const decisionDesk = this.#decisionDesk();
		const { channel, origin } = input;
		return {
			env: this.#deps.env,
			messages: this.#messagesClient(),
			users: this.#registry(),
			admins: this.#deps.admins,
			channels: input.channels,
			bindings: this.#bindings(),
			settings: this.#settings(),
			userSettings: this.#deps.userSettings ?? userSettingsFor(this.#deps.env),
			github: this.#gitHub(),
			proposals: this.#deps.proposals ?? proposalStoreFor(this.#deps.env),
			releaseDemos:
				this.#deps.releaseDemos ?? releaseDemoStoreFor(this.#deps.env),
			designDecisions: (repo) =>
				new DesignDecisions({
					github: this.#gitHub(),
					locale: this.#locale,
				}).read(repo),
			overview: async (repo) =>
				(await this.#gitHub().readFile({ repo, path: README_PATH }))?.content ??
				null,
			store: this.#store,
			answer: input.answer,
			decisions: {
				open: () => decisionDesk.open(),
				answer: (answer) => decisionDesk.answer(answer),
			},
			directory:
				this.#deps.directory ?? new D1ThreadDirectory(this.#deps.env.DB),
			references: {
				reader:
					this.#deps.reader ??
					referenceReaderFor(this.#deps.env, { locale: this.#locale }),
				ledger:
					this.#deps.ledger ??
					new D1ReferenceLedger({
						db: this.#deps.env.DB,
						bucket: this.#deps.env.SNAPSHOTS,
						now: this.#deps.now,
					}),
			},
			slackThreads:
				this.#deps.slackThreads ??
				new SlackReferenceReader({
					botToken: this.#deps.env.SLACK_BOT_TOKEN ?? "",
					locale: this.#locale,
				}),
			chatSearch:
				this.#deps.chatSearch ?? chatSearchFor(this.#deps.env, this.#locale),
			channelHistory:
				this.#deps.channelHistory ??
				channelHistoryFor(this.#deps.env, this.#locale),
			threadHistory:
				this.#deps.threadHistory ??
				threadHistoryFor(this.#deps.env, this.#locale),
			meetings: this.#meetingDeskOf(),
			notices: {
				store: this.#notices,
				scheduleNotice: this.#deps.scheduleNotice,
				cancelNotice: this.#deps.cancelNotice,
				...(this.#promptRunner() === undefined
					? {}
					: { unattendedRun: (run) => this.runUnattended(run) }),
				weeklyReports: this.#weeklyReportRunner() !== undefined,
				// The prep is shown to its owner alone, which only Slack's ephemeral messages can do in a thread.
				meetingPrep: platformOfThread(this.#deps.threadId)?.name === "slack",
			},
			...(this.#deps.postToChannel === undefined
				? {}
				: {
						relays: {
							check:
								this.#deps.relayChannels ??
								relayChannelCheckFor(this.#deps.env),
							post: this.#deps.postToChannel,
							store: this.#deps.relays ?? relayStoreFor(this.#deps.env),
						},
					}),
			...this.#surveysOf(),
			...this.#checklistsOf(),
			...this.#approvalsOf(),
			apiTokens: {
				tokens: this.#deps.apiTokens ?? apiTokensFor(this.#deps.env),
				isPublic: publicChannelCheckFrom(
					this.#deps.relayChannels ?? relayChannelCheckFor(this.#deps.env),
				),
			},
			calendarAgenda: this.#calendarAgendaOf(),
			calendarChanges: this.#calendarChangeDeskOf(),
			tasks: this.#tasksOf(),
			mail: this.#mailOf(),
			...this.#mailRepliesOf(),
			channelNotes:
				this.#deps.channelNotes?.(channel) ??
				channelNotesFor(this.#deps.env, channel, this.#deps.now),
			createChannel:
				this.#deps.createChannel ?? channelCreatorFor(this.#deps.env),
			...this.#pagesOf(),
			xSearch: this.#xSearch,
			research: this.#research,
			documents: {
				notion:
					this.#deps.notionWriter ??
					new NotionApiPageWriter({
						token: this.#deps.env.NOTION_TOKEN,
						locale: this.#locale,
					}),
				google: this.#googleWriterOf(),
			},
			expenses: {
				freee:
					this.#deps.freeeSessions ??
					freeeSessionsFor(this.#deps.env, this.#locale),
				accounting: this.#deps.freeeAccounting ?? new FreeeAccounting(),
			},
			accountLinks: {
				google: async (user) =>
					this.#deps.googleLinks === undefined &&
					googleConfig(this.#deps.env) === null
						? null
						: (await this.#googleLinksOf().find(user)) !== null,
				freee: async (user) => {
					const credentials = await freeeCredentialsFor(this.#deps.env, {
						locale: this.#locale,
					});
					return credentials === null
						? null
						: (await credentials.find(user)) !== null;
				},
			},
			hotels: this.#hotels(origin),
			restaurants:
				this.#deps.restaurants !== undefined
					? this.#deps.restaurants
					: hotPepperGourmetFrom({
							apiKey: this.#deps.env.HOTPEPPER_API_KEY,
						}),
			files: this.#threadFiles(),
			images: {
				generators: this.#imageGenerators(),
				requests: this.#imageRequests,
				images: this.#threadImages,
				recent: this.#threadImages.recent(LISTED_IMAGES),
				loadReference: (id, maxBytes) => this.#loadReference(id, maxBytes),
				writePrompt: (source) => this.#writePrompt(source, input.promptUsage),
				templates: imageTemplatesFor(this.#deps.env, channel, this.#deps.now),
			},
			links: this.#links(),
			runs:
				this.#deps.runs ?? new D1RunLedger(this.#deps.env.DB, this.#deps.now),
			events: this.#eventLog(),
			schedule: this.#deps.schedule,
			bookings: this.#conversationBookings(origin),
			disabledTools: input.disabledTools,
			now: this.#deps.now,
			locale: this.#locale,
		};
	}

	/**
	 * Returns what `survey` reaches: {@link ThreadSessionDeps.surveys}, or else the deployment's questions posting
	 * through {@link ThreadSessionDeps.surveyChat}; nothing without either.
	 */
	#surveysOf(): { surveys?: SurveyToolDeps } {
		if (this.#deps.surveys !== undefined) {
			return { surveys: this.#deps.surveys };
		}
		const chat = this.#deps.surveyChat;
		if (chat === undefined) {
			return {};
		}
		const { env, now } = this.#deps;
		const service = surveyServiceFor(env, chat, now);
		return {
			surveys: {
				desk: service.desk,
				surveys: service.store,
				people: slackPeopleFor(env),
				names: service.directory,
				check: this.#deps.relayChannels ?? relayChannelCheckFor(env),
				...(now === undefined ? {} : { now }),
			},
		};
	}

	/**
	 * Returns what `checklist` reaches: {@link ThreadSessionDeps.checklists}, or else the deployment's checklists posting
	 * through {@link ThreadSessionDeps.checklistChat}; and what `access` tells of a GitHub registration, with
	 * {@link ThreadSessionDeps.checklistGitHubLinked}.
	 */
	#checklistsOf(): {
		checklists?: ChecklistToolDeps;
		githubRegistered?: (user: ChatUser) => void;
	} {
		const linked = this.#deps.checklistGitHubLinked;
		const defer = this.#deps.defer;
		const registered =
			linked === undefined
				? {}
				: {
						githubRegistered: (user: ChatUser) => {
							const task = linked(user).catch((error: unknown) => {
								console.error(
									`could not complete the checklists' steps waiting for the GitHub login of ${user.userId}`,
									error,
								);
							});
							defer?.(task);
						},
					};
		if (this.#deps.checklists !== undefined) {
			return { checklists: this.#deps.checklists, ...registered };
		}
		const chat = this.#deps.checklistChat;
		if (chat === undefined) {
			return registered;
		}
		const { env, now } = this.#deps;
		const service = checklistServiceFor(env, chat, settingsStoreFor(env), now);
		return {
			checklists: {
				store: service.store,
				drafts: service.drafts,
				poster: service.poster,
				chat,
				people: service.people,
				names: service.names,
				admins: service.admins,
			},
			...registered,
		};
	}

	/**
	 * Returns what `approval` and `document_folder` reach: {@link ThreadSessionDeps.approvals} and
	 * {@link ThreadSessionDeps.documentFolders}, or else the deployment's approvals posting through
	 * {@link ThreadSessionDeps.approvalChat} and Slack's folders; nothing without either. A gathering of materials that
	 * fails or is cut off here is taken up again by the sweep.
	 */
	#approvalsOf(): {
		approvals?: ApprovalToolDeps;
		documentFolders?: ConversationDeps["documentFolders"];
	} {
		const { env, now } = this.#deps;
		const folders = this.#deps.documentFolders ?? {
			folders: documentFoldersFor(env, "slack", now),
			tokens: googleAccessTokensFor(env, {
				...(now === undefined ? {} : { now }),
				locale: this.#locale,
			}),
		};
		if (this.#deps.approvals !== undefined) {
			return { approvals: this.#deps.approvals, documentFolders: folders };
		}
		const chat = this.#deps.approvalChat;
		if (chat === undefined) {
			return this.#deps.documentFolders === undefined
				? {}
				: { documentFolders: folders };
		}
		const service = approvalServiceFor(env, chat, {
			...(now === undefined ? {} : { now }),
			messages: this.#messagesClient(),
			ledger: this.#deps.usageLedger ?? usageLedgerFor(env),
			documents: folders,
		});
		const defer = this.#deps.defer;
		return {
			approvals: {
				desk: service.desk,
				approvals: service.store,
				people: service.people,
				names: service.names,
				check: this.#deps.relayChannels ?? relayChannelCheckFor(env),
				startGathering: (approvalId) => {
					const task = service.desk
						.gather(approvalId)
						.catch((error: unknown) => {
							console.error(
								`could not gather the materials of the approval ${approvalId}; left for the sweep`,
								error,
							);
						});
					defer?.(task);
				},
				...(now === undefined ? {} : { now }),
			},
			documentFolders: folders,
		};
	}

	/**
	 * Returns what runs the thread's `prompt` reminders: {@link runUnattended} with where the thread is, or `undefined`
	 * when the thread ID is not one of a known platform's, whose channel the run could not be told.
	 */
	#promptRunner(): PromptRunner | undefined {
		const location = platformOfThread(this.#deps.threadId)?.parseThreadId(
			this.#deps.threadId,
		);
		if (location === null || location === undefined) {
			return undefined;
		}
		return {
			run: (input) => this.runUnattended(input),
			channelId: location.channel.channelId,
			threadId: this.#deps.threadId,
		};
	}

	/**
	 * Returns what drafts the thread's `weekly_report` reminders, or `undefined` when the thread ID is not one of a
	 * known platform's. Each draft checks again that who set it may still use the agent (throwing
	 * `PromptRequesterNotAllowedError` when not), does nothing while the thread's channel has its reminders turned off,
	 * and looks at the merged pull requests of every repo a channel is bound to. Its tokens are recorded as the
	 * conversation's in this thread, under the channel's bound repo.
	 */
	#weeklyReportRunner(): WeeklyReportRunner | undefined {
		const location = platformOfThread(this.#deps.threadId)?.parseThreadId(
			this.#deps.threadId,
		);
		if (location === null || location === undefined) {
			return undefined;
		}
		return async (input) => {
			const membership = this.#deps.membership ?? membershipFor(this.#deps.env);
			if (!(await membership(input.user))) {
				throw new PromptRequesterNotAllowedError(
					`${input.user.platform}:${input.user.userId} may no longer use the agent`,
				);
			}
			if ((await this.#disabledTools(location.channel)).has("reminders")) {
				console.info(
					`a weekly report in ${this.#deps.threadId} was not drafted: reminders are turned off in its channel`,
				);
				return null;
			}
			const config = await this.#bindings().load();
			const channels = this.#deps.channels ?? new ConfigChannelResolver(config);
			const bound = repoForChannel(channels, location.channel, this.locale());
			const repos = new Map<string, RepoName>();
			for (const binding of config.channels) {
				repos.set(binding.repo.toLowerCase(), binding.repo as RepoName);
			}
			const report =
				this.#deps.weeklyReport ??
				weeklyReportFor(this.#deps.env, {
					locale: this.#locale,
					messages: this.#messagesClient(),
				});
			return report.draft({
				...input,
				repos: [...repos.values()],
				usage: {
					threadId: this.#deps.threadId,
					repo: bound.ok ? bound.repo : null,
				},
			});
		};
	}

	/**
	 * Returns what writes and keeps the prep of the meetings of the thread's morning agendas set with `meeting_prep`.
	 * Its tokens are recorded as the conversation's in this thread, under the channel's bound repo when it can be read.
	 */
	#agendaMeetingPrep(): AgendaMeetingPrep {
		return {
			notes: this.#prepNotes,
			prepare: async ({ user, events }) => {
				let repo: RepoName | null = null;
				try {
					const channel = await this.#boundChannel();
					if (channel !== null) {
						const channels =
							this.#deps.channels ??
							new ConfigChannelResolver(await this.#bindings().load());
						repo = channels.resolve(channel);
					}
				} catch (error) {
					console.warn(
						`could not read the repo of ${this.#deps.threadId} for the meeting prep's usage`,
						error,
					);
				}
				const prep =
					this.#deps.meetingPrep ??
					meetingPrepFor(this.#deps.env, {
						locale: this.#locale,
						messages: this.#messagesClient(),
						...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
					});
				return prep.prepare({
					user,
					events,
					usage: { threadId: this.#deps.threadId, repo },
				});
			},
		};
	}

	/**
	 * Reads the prep a press of ［準備メモ］ on a prep card asks for, for `user` who pressed it (`readMeetingPrep`):
	 * only who set the agenda that wrote it is shown it; anyone else is told so, without anything of it.
	 *
	 * @feature reminder
	 */
	pressMeetingPrepButton(
		payload: MeetingPrepActionPayload,
		user: ChatUser,
	): MeetingPrepPress {
		return readMeetingPrep(this.#prepNotes, payload, user, this.locale());
	}

	/**
	 * Returns the Slack `action_token` for `turn`'s `search_messages`: the turn's own, remembered for later turns,
	 * or else the one of its user's last mention in the thread; nothing off Slack or when there is none.
	 */
	#slackActionTokenFor(turn: ConversationTurn): { slackActionToken?: string } {
		if (turn.user.platform !== "slack") {
			return {};
		}
		const token = this.#slackActionTokens.forTurn(
			turn.user.userId,
			turn.slackActionToken,
		);
		return token === undefined ? {} : { slackActionToken: token };
	}

	/** The thread's parent issue to record usage under, or nulls when its latest request has none. */
	#usageTarget(): { repo: RepoName | null; issueNumber: number | null } {
		const request = this.#store.latestRequest();
		return request === null || request.issueNumber === null
			? { repo: null, issueNumber: null }
			: { repo: request.repo, issueNumber: request.issueNumber };
	}

	/** Writes the prompt an image is drawn from (`writeImagePrompt`), adding the tokens spent to `usage`. */
	#writePrompt(
		source: ImagePromptSource,
		usage: ModelTokens[],
	): Promise<string> {
		return writeImagePrompt(this.#messagesClient(), source, (tokens) =>
			usage.push(tokens),
		);
	}

	/**
	 * Records `usage`, one row per model, as the conversation's in the usage ledger, with the cost estimated from
	 * the model's list price. Never rejects: whatever fails is logged and the usage dropped.
	 *
	 * @param target The repo and parent issue to record the usage under; called only when there is usage.
	 */
	async #recordUsage(
		usage: readonly ModelTokens[],
		target: () => { repo: RepoName | null; issueNumber: number | null },
	): Promise<void> {
		if (usage.length === 0) {
			return;
		}
		try {
			const { repo, issueNumber } = target();
			const ledger = this.#deps.usageLedger ?? usageLedgerFor(this.#deps.env);
			await Promise.all(
				usage.map((tokens) =>
					ledger.record({
						...tokens,
						source: "conversation",
						threadId: this.#deps.threadId,
						repo,
						issueNumber,
						costUsd: estimateCostUsd(tokens),
					}),
				),
			);
		} catch (error) {
			console.error(
				`failed to record the conversation's usage in ${this.#deps.threadId}`,
				error,
			);
		}
	}

	/**
	 * Remembers `messageId` as the question card of request `requestId` (see `ThreadStore.rememberCard`).
	 *
	 * @returns The card to schedule reminders about (see `planReminders`), or `null` when the request is not
	 *   waiting for answers (they were all given at once, e.g. by a requester who left everything to the agent).
	 */
	rememberCard(requestId: number, messageId: string): ReminderCard | null {
		this.#store.rememberCard(requestId, messageId);
		return this.#store.request(requestId)?.status === "waiting"
			? { kind: "questions", requestId, cardMessageId: messageId }
			: null;
	}

	/**
	 * Remembers `messageId` as the card of decision `decisionId`, so that an answer in words can redraw it.
	 *
	 * @returns The decision to schedule reminders about, or `null` when it was answered meanwhile.
	 */
	async rememberDecisionCard(
		decisionId: number,
		messageId: string,
	): Promise<ReminderCard | null> {
		await this.#decisionDesk().rememberCard(decisionId, messageId);
		return this.#decisions.find(decisionId)?.answer === null
			? { kind: "decision", decisionId }
			: null;
	}

	/** Remembers `messageId` as the card of handover `handoverId` (see `HandoverStore.rememberCard`). */
	rememberHandoverCard(handoverId: number, messageId: string): void {
		this.#progressDesk().rememberCard(handoverId, messageId);
	}

	/**
	 * Remembers `messageId` as the card of booking `bookingId`, so that the tools that act on the booking later
	 * redraw that card rather than post another (see `BookingStore.rememberCard`).
	 */
	rememberBookingCard(bookingId: string, messageId: string): void {
		this.#bookings.rememberCard(bookingId, messageId);
	}

	/** Remembers `messageId` as the card of meeting proposal `proposalId` (see `MeetingStore.rememberCard`). */
	rememberMeetingCard(proposalId: number, messageId: string): void {
		this.#meetings.rememberCard(proposalId, messageId);
	}

	/**
	 * Does what a pressed meeting card button asks for (see `MeetingDesk.press`): a candidate is checked again
	 * against everyone's free/busy and added to the requester's calendar with invitations; 「やめる」 stops the
	 * proposal. Pass it to `handleMeetingAction`.
	 */
	pressMeetingButton(
		payload: MeetingActionPayload,
		user: ChatUser,
	): Promise<MeetingOutcome> {
		return this.#meetingDeskOf().press(payload, user);
	}

	/** Remembers `messageId` as the card of calendar change `changeId` (see `CalendarChangeStore.rememberCard`). */
	rememberCalendarChangeCard(changeId: number, messageId: string): void {
		this.#calendarChanges.rememberCard(changeId, messageId);
	}

	/**
	 * Does what a pressed calendar change card button asks for (see `CalendarChangeDesk.press`): 「実行する」 makes
	 * the change in the requester's Google Calendar; 「やめる」 stops it without writing. Pass it to
	 * `handleCalendarChangeAction`.
	 */
	pressCalendarChangeButton(
		payload: CalendarChangeActionPayload,
		user: ChatUser,
	): Promise<CalendarChangeOutcome> {
		return this.#calendarChangeDeskOf().press(payload, user);
	}

	/** Remembers the message of image request `requestId`'s card, so that it is redrawn as the request moves on. */
	rememberImageCard(requestId: number, messageId: string): void {
		this.#imageRequests.rememberCard(requestId, messageId);
	}

	/**
	 * Forgets the cards that offer drawing a drawn image again, as someone posted after them (see
	 * `ImageRequestStore.closeRedraws`). Called before a turn is answered.
	 *
	 * @returns The requests whose card in `cardMessageId` is to be taken down.
	 */
	closeImageRedraws(): ImageRequestRecord[] {
		return this.#imageRequests.closeRedraws();
	}

	/**
	 * Remembers the files of an `images` post as the platform holds them, so that later drawings can refer to them.
	 *
	 * @param drawn The post's `use` and `caption`.
	 */
	rememberImages(
		files: readonly ThreadFile[],
		drawn: { use: ImageUse; caption: string },
	): void {
		this.#rememberImages(files, drawn);
	}

	#rememberImages(
		files: readonly ThreadFile[],
		drawn?: { use: ImageUse; caption: string },
	): void {
		// An image that cannot be read back must not be offered as a reference.
		const readable =
			this.#deps.threadFiles !== undefined ||
			platformOfThread(this.#deps.threadId)?.unreadableFileReason === undefined;
		if (readable) {
			this.#threadImages.add(files, drawn);
		}
	}

	#threadFiles(): ThreadFileDownloader {
		return (
			this.#deps.threadFiles ??
			threadFileDownloader(this.#deps.threadId, this.#deps.env, this.#locale)
		);
	}

	/** Downloads image `id` of the thread (see `DrawImageDeps.loadReference`). */
	async #loadReference(id: number, maxBytes: number): Promise<ReferenceImage> {
		const image = this.#threadImages.find(id);
		if (image === null) {
			throw new ImageReferenceError(
				imageWords(this.locale()).references.notFound(id),
			);
		}
		try {
			const { bytes, mimeType } = await this.#threadFiles().download(
				image.file,
				{ maxBytes, accept: (type) => REFERENCE_TYPES.includes(type) },
			);
			return { data: bytes, mimeType };
		} catch (error) {
			if (error instanceof ThreadFileError) {
				throw new ImageReferenceError(error.message, { cause: error });
			}
			throw error;
		}
	}

	/** Returns the image templates of the thread's workspace; `null` when the thread ID names no channel. */
	#imageTemplates(): ImageTemplateStore | null {
		const location = platformOfThread(this.#deps.threadId)?.parseThreadId(
			this.#deps.threadId,
		);
		return location
			? imageTemplatesFor(this.#deps.env, location.channel, this.#deps.now)
			: null;
	}

	/**
	 * Returns image request `requestId` with the images and templates its form offers, or `null` when the thread
	 * has none of that ID.
	 */
	async imageRequest(requestId: number): Promise<ImageForm | null> {
		const request = this.#imageRequests.find(requestId);
		if (request === null) {
			return null;
		}
		const store = this.#imageTemplates();
		const [templates, byDefault] =
			store === null
				? [[], null]
				: await Promise.all([store.list(), store.findDefault()]);
		const generators = this.#imageGenerators();
		// The template picked decides the use, so any model may be the one to draw it.
		const acceptsReferences = Object.values(generators).some(
			({ references }) => references !== undefined,
		);
		const listed: { image: number; role: ReferenceRole | null }[] = [
			...request.references,
			...(acceptsReferences
				? request.offeredImages.map((image) => ({ image, role: null }))
				: []),
		];
		const images = listed.flatMap(({ image, role }): FormImage[] => {
			const found = this.#threadImages.find(image);
			return found === null
				? []
				: [{ id: image, name: found.file.name, caption: found.caption, role }];
		});
		return {
			request,
			images: images.slice(0, MAX_REFERENCES),
			acceptsReferences,
			templates,
			defaultTemplate: byDefault?.name ?? null,
		};
	}

	/**
	 * Completes image request `requestId` with `details`, filled in by `user` on its card or in its modal (see
	 * `ImageRequestStore.choose`). Files added there become images of the thread, and are used after the references
	 * picked. Draw it next with {@link drawImageRequest}, or write the prompt of the draft it returns with
	 * {@link writeImageDraft} and show it in the form.
	 *
	 * @returns Also rejected, with nothing recorded, when the use has no model, its model cannot use the
	 *   references, or the template picked no longer exists.
	 */
	async completeImageRequest(
		requestId: number,
		details: ImageDetails,
		user: ChatUser,
	): Promise<ImageRequestOutcome> {
		const name = details.template ?? null;
		const templates = name === null ? null : this.#imageTemplates();
		const template =
			name === null ? null : ((await templates?.find(name)) ?? null);
		const names =
			name === null || template !== null
				? []
				: ((await templates?.list()) ?? []).map((each) => each.name);
		// Nothing is awaited from here on, so that of two submits arriving together only the first adds its files.
		const request = this.#imageRequests.find(requestId);
		const locale = this.locale();
		const refused =
			request === null || detailsRefusal(request, user, locale) !== null;
		if (!refused && name !== null && template === null) {
			return {
				kind: "rejected",
				reason: imageTemplateWords(locale).notFound(name, names),
				field: "template",
			};
		}
		const generators = this.#imageGenerators();
		const use = template?.use ?? request?.use ?? fallbackUse(generators);
		if (use === null) {
			return { kind: "rejected", reason: imageWords(locale).noModel(null) };
		}
		if (refused || request === null) {
			return this.#imageRequests.choose(requestId, details, user, {
				use,
				template,
			});
		}
		const label = orderLabel({ use }, locale);
		const generator = generators[use];
		if (generator === undefined) {
			return {
				kind: "rejected",
				reason: imageWords(locale).noModelFor(label),
				field: "template",
			};
		}
		const files = details.uploads?.files ?? [];
		const role = details.uploads?.role ?? "subject";
		const unsupported = files.find(
			({ mimeType }) =>
				mimeType === null || !REFERENCE_TYPES.includes(mimeType),
		);
		if (unsupported !== undefined) {
			return {
				kind: "rejected",
				reason: imageWords(locale).references.unsupportedFile(unsupported.name),
				field: "references",
			};
		}
		const picked = (details.references ?? request.references).filter(
			({ image }) =>
				request.offeredImages.includes(image) ||
				request.references.some((reference) => reference.image === image),
		);
		try {
			checkReferences(
				generator,
				[...picked, ...files.map(() => ({ image: 0, role }))],
				label,
				locale,
			);
		} catch (error) {
			if (error instanceof ImageReferenceError) {
				return { kind: "rejected", reason: error.message, field: "references" };
			}
			throw error;
		}
		const added = this.#threadImages
			.add(files)
			.map((image) => ({ image, role }));
		return this.#imageRequests.choose(
			requestId,
			{ ...details, references: [...picked, ...added] },
			user,
			{ use, template },
		);
	}

	/**
	 * Writes the prompt of draft `draftId` of image request `requestId`, unless it already has one, for the requester to
	 * see in the form, change, and draw with by submitting it.
	 *
	 * @returns The draft, whose `prompt` is `null` when it could not be written; `null` when the draft was replaced or
	 *   the request no longer waits.
	 */
	async writeImageDraft(
		requestId: number,
		draftId: number,
	): Promise<ImageDraft | null> {
		const draft = this.#imageRequests.find(requestId)?.draft ?? null;
		if (draft === null || draft.id !== draftId) {
			return null;
		}
		if (draft.prompt !== null) {
			return draft;
		}
		const usage: ModelTokens[] = [];
		try {
			const prompt = await this.#writePrompt(
				{
					description: draft.description,
					template: draft.templateDescription,
				},
				usage,
			);
			this.#imageRequests.writeDraft(requestId, draftId, prompt);
			return { ...draft, prompt };
		} catch (error) {
			console.error(
				`writing the prompt of image request ${requestId} failed`,
				error,
			);
			return draft;
		} finally {
			await this.#recordUsage(usage, () => this.#usageTarget());
		}
	}

	/**
	 * Takes image request `requestId` up again, as `user` asked on its card (see `ImageRequestStore.retry`). Draw it
	 * next with {@link drawImageRequest}.
	 */
	retryImageRequest(requestId: number, user: ChatUser): ImageRequestOutcome {
		return this.#imageRequests.retry(requestId, user);
	}

	/**
	 * Draws image request `requestId` once its details are complete, with the model set for its use, and records how
	 * it ended, keeping the prompt it was drawn from so that drawing it again draws the same.
	 *
	 * @returns The request as it ended, for its card to be redrawn (`null` when it is not drawing), and what to
	 *   post: the image with the request, whose card to draw it again goes under it, or why it could not be drawn.
	 */
	async drawImageRequest(requestId: number): Promise<{
		request: ImageRequestRecord | null;
		posts: ThreadPost[];
	}> {
		const request = this.#imageRequests.find(requestId);
		if (
			request === null ||
			request.status !== "drawing" ||
			request.use === null ||
			request.description === null
		) {
			return { request: null, posts: [] };
		}
		const { use, description, aspect, references } = request;
		const locale = this.locale();
		const label = orderLabel(request, locale);
		const generator = this.#imageGenerators()[use];
		if (generator === undefined) {
			return {
				request: this.#imageRequests.settle(requestId, "failed"),
				posts: [
					{ kind: "markdown", text: imageWords(locale).noModelFor(label) },
				],
			};
		}
		const promptUsage: ModelTokens[] = [];
		try {
			const drawn = await drawImage(
				{
					generator,
					writePrompt: (source) => this.#writePrompt(source, promptUsage),
					loadReference: (id, maxBytes) => this.#loadReference(id, maxBytes),
				},
				{
					use,
					description,
					template: request.templateDescription,
					prompt: request.prompt,
					aspect,
					references,
				},
				locale,
			);
			const settled = this.#imageRequests.settle(
				requestId,
				"drawn",
				drawn.prompt,
			);
			return {
				request: settled,
				posts: [
					settled === null ? drawn.post : { ...drawn.post, request: settled },
				],
			};
		} catch (error) {
			console.error(`drawing image request ${requestId} failed`, error);
			const failure =
				error instanceof ImageGenerationError
					? error
					: new ImageGenerationError("failed", String(error));
			return {
				request: this.#imageRequests.settle(requestId, "failed"),
				posts: [
					{
						kind: "markdown",
						text:
							error instanceof ImageReferenceError
								? error.message
								: imageFailureMessage(failure, label, locale),
					},
				],
			};
		} finally {
			await this.#recordUsage(promptUsage, () => this.#usageTarget());
		}
	}

	/**
	 * Does what a pressed booking card button asks for (see `BookingDesk.press`): 「予約する」 has errand book it,
	 * then searches the requester's mailboxes for the confirmation mail and adds the booking to their calendar, as far
	 * as their links allow. Pass it to `handleBookingAction`.
	 *
	 * @param origin The Worker's public origin, which the card's new screenshots are served from; `null` while it
	 *   is not known, when the card keeps the screenshot it has.
	 */
	pressBookingButton(
		payload: BookingActionPayload,
		user: ChatUser,
		origin: string | null,
	): Promise<BookingOutcome> {
		return new BookingDesk(this.#bookingDeskDeps(origin)).press(payload, user);
	}

	/**
	 * Sends the reminder about `target` if it is still due (see `Reminders.remind`), or schedules it again for when
	 * the requester is back when their calendar says they are away. Called when a reminder scheduled for a card,
	 * or for the end of a postponement, wakes up.
	 *
	 * A failed post is not counted, and the reminder is scheduled again later (see `Reminders.remind`).
	 *
	 * @param post Posts Markdown to the thread.
	 * @throws What scheduling a retry or a deferral throws.
	 */
	remind(
		target: ReminderTarget,
		post: (markdown: string) => Promise<unknown>,
	): Promise<ReminderOutcome> {
		return new Reminders({
			run: this.#deps.run,
			store: this.#store,
			decisions: this.#decisions,
			threadId: this.#deps.threadId,
			events: this.#eventLog(),
			absence: {
				calendar:
					this.#deps.freeBusy ??
					googleCalendarFor(this.#deps.env, { locale: this.#locale }),
				schedule: this.#deps.schedule,
			},
			schedule: this.#deps.schedule,
			now: this.#deps.now,
			locale: this.#locale,
		}).remind(target, post);
	}

	/**
	 * Takes a workflow's result about `issue`, one of the thread's issues, and returns what to post, in order: the
	 * progress it tells (see `ProgressDesk.receiveResult`), the card of the decision it asks for (see
	 * `DecisionDesk.ask`) or why that cannot be asked, then the PR's preview when its deployment arrived first
	 * (see `ProgressDesk.receivePreviewPaths`).
	 *
	 * The decision is recorded first: reading the issue's labels from GitHub may fail, and failing before the
	 * progress is recorded lets the sender's retry tell it.
	 *
	 * @throws If the thread's SQLite fails, or GitHub fails while a CI Gate decision looks up the worker's label.
	 */
	async receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<ThreadPost[]> {
		this.#settleLocale();
		const asked = await this.#decisionDesk().ask(issue, envelope);
		const progress = this.#progressDesk();
		const posts: ThreadPost[] = progress.receiveResult(issue, envelope);
		posts.push(
			...askedPosts(
				asked,
				`${envelope.kind} result of run ${envelope.run_id} for ${issue.repo}#${issue.issueNumber}`,
			),
			...(await progress.receivePreviewPaths(issue, envelope)),
		);
		return posts;
	}

	/**
	 * Takes a GitHub App event about `issue`, one of the thread's issues, and returns what to post: for a worker
	 * run that changed nothing or a PR CI Gate left for a person, the card of the decision the agent asks (see
	 * `DecisionDesk.askFromEvent`), or why that cannot be asked; for any other event, the progress it tells (see
	 * `ProgressDesk.receiveGitHubEvent`).
	 *
	 * @throws If the thread's SQLite fails, or GitHub fails while looking up the worker's label.
	 */
	async receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<ThreadPost[]> {
		this.#settleLocale();
		if (
			event.kind === "worker_no_change" ||
			event.kind === "pull_request_stalled"
		) {
			const asked = await this.#decisionDesk().askFromEvent(issue, event);
			return askedPosts(
				asked,
				`${event.kind} of run ${event.runId} for ${issue.repo}#${issue.issueNumber}`,
			);
		}
		return this.#progressDesk().receiveGitHubEvent(issue, event);
	}

	/** Does what a pressed decision card button asks for. Pass it to `handleDecisionAction`. */
	pressDecisionButton(
		payload: DecisionActionPayload,
		user: ChatUser,
	): Promise<DecisionOutcome> {
		return this.#decisionDesk().press(payload, user);
	}

	/** Completes a handover when 「完了にする」 is pressed. Pass it to `handleHandoverAction`. */
	pressHandoverButton(
		payload: HandoverActionPayload,
		user: ChatUser,
	): Promise<HandoverOutcome> {
		return this.#progressDesk().press(payload, user);
	}

	/** Does what a pressed question card button asks for. Pass it to `handleQuestionAction`. */
	pressQuestionButton(
		payload: QuestionActionPayload,
		user: ChatUser,
	): Promise<AnswerOutcome> {
		return this.#desk().press(payload, user);
	}

	/**
	 * Takes the planner's result for one of the thread's requests and returns what to post to the thread, in
	 * order. A thread whose language is not decided yet is kept in `ja` from here, as are those reached by
	 * {@link receiveResult} and {@link receiveGitHubEvent}.
	 *
	 * The summary of a succeeded result carries the plan summarized for the requester by the conversation model
	 * (`planGist`), whose tokens are recorded under the parent issue; if that call fails, the goal and done_when.
	 *
	 * - failed: the summary with the planner's reason. The request stays `planning`, so putting `planning` on the
	 *   parent issue again re-runs the planner and its result still lands here.
	 * - filed: the request moves to `filed`; the summary lists the filed issues.
	 * - questions (while the request is `planning` or `waiting`): they are stored and the request waits for
	 *   answers; the summary is followed by the card. If the requester left everything to the agent, the
	 *   recommended options are recorded in their name and the answers go to the parent issue at once; the
	 *   card then shows them. If that fails, the card offers 「送り直す」 and the reason is posted.
	 * - otherwise (nothing filed and no questions, or a request already filed or cancelled): the summary only.
	 *
	 * A result delivered again (the planner retrying after a failed post) is posted again; answers already given
	 * are kept.
	 *
	 * @returns Nothing if no request of the thread has the webhook's parent issue.
	 * @throws If the thread's SQLite or the user registry fails, or GitHub fails in an unexpected way.
	 */
	async receivePlannerResult(webhook: PlannerWebhook): Promise<ThreadPost[]> {
		this.#settleLocale();
		const store = this.#store;
		const request = store.requestForIssue(webhook.repo, webhook.issue);
		if (request === null) {
			console.warn(
				`planner result for ${webhook.repo}#${webhook.issue}: no request of this thread has it`,
			);
			return [];
		}
		const { result, filed } = webhook;
		const locale = this.locale();
		let gist: string | null = null;
		if (webhook.status === "succeeded" && result !== null) {
			const made = await planGist(this.#messagesClient(), result, locale);
			gist = made.text;
			await this.#recordUsage(made.usage, () => ({
				repo: request.repo,
				issueNumber: webhook.issue,
			}));
		}
		const summary = (): ThreadPost =>
			markdown(plannerSummary(webhook, { gist }, locale));
		if (webhook.status === "failed" || result === null) {
			return [summary()];
		}
		if (filed !== null) {
			if (!store.transition(request.id, "planning", "filed")) {
				store.transition(request.id, "waiting", "filed");
			}
			return [summary()];
		}
		if (
			result.questions.length === 0 ||
			(request.status !== "planning" && request.status !== "waiting")
		) {
			return [summary()];
		}

		const desk = this.#desk();
		let asked: { request: RequestRecord; questions: QuestionRecord[] };
		try {
			asked = await desk.ask(request.id, result.questions);
		} catch (error) {
			if (error instanceof QuestionError) {
				return [
					summary(),
					markdown(plannerWords(locale).questionsUnreadable(error.message)),
				];
			}
			throw error;
		}
		if (request.delegateAll && asked.request.status === "waiting") {
			const outcome = await desk.answer({
				requestId: request.id,
				choice: { rest: "delegated" },
				user: request.requestedBy,
			});
			const delegated = markdown(
				plannerSummary(webhook, { delegated: true, gist }, locale),
			);
			if (outcome.kind === "replanned") {
				return [delegated, card(outcome)];
			}
			if (outcome.kind === "replan_failed") {
				return [delegated, card(outcome), markdown(outcome.reason)];
			}
			// The requester may have been unregistered since; then the questions are asked like any others.
			console.warn(
				`request ${request.id}: answering everything for the requester came to ${outcome.kind}; asking instead`,
			);
		}
		return [summary(), card(asked)];
	}

	#redraw(outcome: AnswerOutcome | null): CardRedraw | null {
		if (
			outcome === null ||
			(outcome.kind !== "recorded" &&
				outcome.kind !== "replanned" &&
				outcome.kind !== "replan_failed")
		) {
			return null;
		}
		const messageId = this.#store.cardMessageId(outcome.request.id);
		if (messageId === null) {
			return null;
		}
		return {
			messageId,
			request: outcome.request,
			questions: outcome.questions,
		};
	}

	#desk(): QuestionDesk {
		return new QuestionDesk({
			store: this.#store,
			users: this.#registry(),
			github: this.#gitHub(),
			events: this.#eventLog(),
			threadId: this.#deps.threadId,
			locale: this.#locale,
		});
	}

	#decisionDesk(): DecisionDesk {
		return new DecisionDesk({
			decisions: this.#decisions,
			requests: this.#store,
			users: this.#registry(),
			github: this.#gitHub(),
			events: this.#eventLog(),
			threadId: this.#deps.threadId,
			locale: this.#locale,
		});
	}

	#progressDesk(): ProgressDesk {
		return new ProgressDesk({
			store: this.#handovers,
			reports: this.#reports,
			links: this.#links(),
			users: this.#registry(),
			github: this.#gitHub(),
			events: this.#eventLog(),
			threadId: this.#deps.threadId,
			previews: {
				store: this.#previews,
				capture: this.#deps.capturePreview ?? this.#capturePreview,
			},
			sentry: this.#deps.sentry ?? this.#sentryOf(),
			locale: this.#locale,
		});
	}

	#capturePreview = (target: PreviewTarget, prUrl: string, locale: Locale) => {
		const { env } = this.#deps;
		return capturePreview(
			{
				launch: () => launchPreviewBrowser(env.BROWSER),
				bucket: env.SNAPSHOTS,
				login: (repo) => this.#previewLogins().find(repo),
			},
			target,
			prUrl,
			locale,
		);
	};

	/**
	 * Returns the people's mailboxes and links, as `ConversationDeps.mail`: the ones given, or else Gmail, Outlook and
	 * IMAP over the users' links in D1, made once per session so that the conversation and the mail replies' flow share
	 * them.
	 */
	#mailOf(): ConversationMail {
		if (this.#deps.mail !== undefined) {
			return this.#deps.mail;
		}
		const { env, imapConnect } = this.#deps;
		this.#mail ??= {
			mailboxes: mailboxesFor(env, {
				locale: this.#locale,
				...(imapConnect === undefined ? {} : { imapConnect }),
			}),
			links: {
				google: gmailLinksFor(env, { locale: this.#locale }),
				accounts: mailAccountsFor(env),
			},
		};
		return this.#mail;
	}

	/**
	 * Returns what `mail`'s `answer` and `mail_watch` reach besides the mailboxes, as `ConversationDeps.mailReplies`:
	 * the one given, or else D1's mail replies, the mail replies' flow over {@link #mailOf}'s mailboxes posting through
	 * the ingress Agent (an email taken by hand moved on in {@link ThreadSessionDeps.defer}), and Slack's checks of the
	 * channels. Nothing without both {@link ThreadSessionDeps.postToChannel} and {@link ThreadSessionDeps.postToThread},
	 * as the replies could not be posted.
	 */
	#mailRepliesOf(): { mailReplies?: ConversationMailReplies } {
		const { env, mailReplies, postToChannel, postToThread, defer } = this.#deps;
		if (mailReplies !== undefined) {
			return { mailReplies };
		}
		if (postToChannel === undefined || postToThread === undefined) {
			return {};
		}
		const store = mailReplyStoreFor(env);
		return {
			mailReplies: {
				starter: mailReplyFlowFor(env, {
					poster: { postToChannel, postToThread },
					store,
					mailboxes: this.#mailOf().mailboxes,
					messages: this.#messagesClient(),
					...(defer === undefined ? {} : { defer }),
					...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
				}),
				store,
				isPublic: publicChannelCheckFrom(
					this.#deps.relayChannels ?? relayChannelCheckFor(env),
				),
				isConfidential: confidentialChannelCheckFor(env),
			},
		};
	}

	/**
	 * Returns what `web_page` publishes to, as `ConversationDeps.pages`: the pages' records, the `SNAPSHOTS` bucket the
	 * pages Worker serves from, and `PAGES_ORIGIN`. Nothing when `PAGES_ORIGIN` is unset, or is neither an `https` URL
	 * nor one on `localhost` (`make dev`), which is logged, so that no page is linked at a URL that does not open.
	 */
	#pagesOf(): { pages?: ConversationPages } {
		const { env } = this.#deps;
		const value = env.PAGES_ORIGIN?.trim() ?? "";
		if (value === "") {
			return {};
		}
		let origin: string;
		try {
			const url = new URL(value);
			if (url.protocol !== "https:" && url.hostname !== "localhost") {
				throw new Error(`not https: ${url.protocol}`);
			}
			origin = url.origin;
		} catch (error) {
			console.error(`PAGES_ORIGIN is not an origin: ${value}`, error);
			return {};
		}
		return {
			pages: {
				pages: this.#deps.webPages ?? webPagesFor(env),
				bucket: env.SNAPSHOTS,
				origin,
			},
		};
	}

	#previewLogins(): PreviewLoginStore {
		return this.#deps.previewLogins ?? previewLoginsFor(this.#deps.env);
	}

	#bindings(): ChannelBindingStore {
		return this.#deps.bindings ?? channelBindingsFor(this.#deps.env);
	}

	#sentryOf(): ProgressSentry {
		const api = new SentryApi({ token: this.#deps.env.SENTRY_TOKEN });
		return {
			projectFor: async (repo) => {
				// The comparison is a courtesy to the card, which is posted without it rather than not at all.
				try {
					return sentryProjectFor(repo, await this.#bindings().load());
				} catch (error) {
					console.warn(`could not read the Sentry project of ${repo}`, error);
					return null;
				}
			},
			compare: (input, locale) =>
				compareErrorsSinceMerge({ api }, input, locale),
			now: this.#deps.now,
		};
	}

	#conversationBookings(origin: string | null): ConversationBookings {
		const env = this.#deps.env;
		return {
			...this.#bookingDeskDeps(origin),
			errand: this.#errand(),
			googleAccounts: this.#googleLinksOf(),
			slotCalendar:
				this.#deps.freeBusy ?? googleCalendarFor(env, { locale: this.#locale }),
		};
	}

	#bookingDeskDeps(origin: string | null): BookingDeskDeps {
		const { env } = this.#deps;
		const mailbox = this.#bookingMailboxesOf();
		return {
			store: this.#bookings,
			errand: this.#errand(),
			screenshots:
				this.#deps.bookingScreenshots?.(origin) ??
				new R2BookingScreenshots({ bucket: env.SNAPSHOTS, origin }),
			mailbox,
			calendar:
				this.#deps.calendarEvents ??
				googleCalendarEventsFor(env, { locale: this.#locale }),
			grants: bookingGoogleGrants(this.#googleLinksOf(), mailbox),
			locale: this.#locale,
			scheduleNotice: this.#deps.scheduleNotice,
			now: this.#deps.now,
		};
	}

	/**
	 * Returns the thread's one {@link MeetingDesk}, made on first use: the desk refuses a second press on a proposal
	 * while the first is handled only for presses that reach the same desk.
	 */
	#meetingDeskOf(): MeetingDesk {
		const { env } = this.#deps;
		this.#meetingDesk ??= new MeetingDesk({
			store: this.#meetings,
			calendar:
				this.#deps.freeBusy ?? googleCalendarFor(env, { locale: this.#locale }),
			events:
				this.#deps.meetingEvents ??
				googleCalendarEventsFor(env, { locale: this.#locale }),
			links: this.#googleLinksOf(),
			minutes: this.#googleWriterOf(),
			threadId: this.#deps.threadId,
			locale: this.#locale,
			now: this.#deps.now,
		});
		return this.#meetingDesk;
	}

	/**
	 * Returns the thread's one {@link CalendarChangeDesk}, made on first use: the desk refuses a second press on a
	 * change while the first is handled only for presses that reach the same desk, and the conversation's
	 * `calendar` tool proposes its changes through the same one.
	 */
	#calendarChangeDeskOf(): CalendarChangeDesk {
		const { env } = this.#deps;
		this.#calendarChangeDesk ??= new CalendarChangeDesk({
			store: this.#calendarChanges,
			events:
				this.#deps.calendarChangeEvents ??
				googleCalendarEventsFor(env, { locale: this.#locale }),
			links: this.#googleLinksOf(),
			locale: this.#locale,
			now: this.#deps.now,
		});
		return this.#calendarChangeDesk;
	}

	/** Returns the reader of the requester's own calendar (`ThreadSessionDeps.calendarAgenda`), made on first use. */
	#calendarAgendaOf(): Pick<GoogleCalendarAgenda, "listEvents"> {
		this.#calendarAgenda ??=
			this.#deps.calendarAgenda ??
			googleCalendarAgendaFor(this.#deps.env, { locale: this.#locale });
		return this.#calendarAgenda;
	}

	/** Returns the requester's Google Tasks (`ThreadSessionDeps.tasks`), made on first use. */
	#tasksOf(): GoogleTasksClient {
		this.#tasks ??=
			this.#deps.tasks ??
			googleTasksFor(this.#deps.env, { locale: this.#locale });
		return this.#tasks;
	}

	/** Returns the writer of the requester's Google Docs, Sheets and Slides files (`ThreadSessionDeps.googleWriter`). */
	#googleWriterOf(): GoogleFileWriter &
		GoogleDocAppender &
		GoogleSheetAppender {
		return (
			this.#deps.googleWriter ??
			googleFileWriterFor(this.#deps.env, { locale: this.#locale })
		);
	}

	/**
	 * Returns the thread's channel while it is bound to a repo, where the reminders meant for the channel are posted;
	 * `null` when it is not bound, or the thread ID names no channel.
	 *
	 * @throws If the bindings cannot be read, so that the notice's schedule retries rather than post to the thread.
	 */
	async #boundChannel(): Promise<ChatChannel | null> {
		const location =
			platformOfThread(this.#deps.threadId)?.parseThreadId(
				this.#deps.threadId,
			) ?? null;
		if (location === null) {
			return null;
		}
		const channels =
			this.#deps.channels ??
			new ConfigChannelResolver(await this.#bindings().load());
		return repoForChannel(channels, location.channel, this.locale()).ok
			? location.channel
			: null;
	}

	/**
	 * Reads the tool groups turned off in `channel`: its own, or else the deployment's for the thread's platform.
	 *
	 * @throws If the settings cannot be read, so that the turn fails rather than offer a tool meant to be off.
	 */
	async #disabledTools(channel: ChatChannel): Promise<ReadonlySet<ToolGroup>> {
		const settings = this.#settings();
		const [deployment, ofChannel] = await Promise.all([
			settings.disabledTools(),
			settings.channelDisabledTools(channel),
		]);
		return disabledGroupsFor(
			deployment,
			ofChannel,
			platformOfThread(this.#deps.threadId)?.name ?? null,
		);
	}

	#settings(): SettingsStore {
		return this.#deps.settings ?? settingsStoreFor(this.#deps.env);
	}

	/** Builds the generators of `generate_image` from `IMAGE_MODELS`, warning of what it cannot use. */
	#imageGenerators(): Partial<Record<ImageUse, ImageGenerator>> {
		if (this.#deps.imageGenerators !== undefined) {
			return this.#deps.imageGenerators;
		}
		const { generators, problems } = imageGeneratorsFrom(this.#deps.env);
		if (problems.length > 0) {
			console.warn(`IMAGE_MODELS: ${problems.join("; ")}`);
		}
		return generators;
	}

	#hotels(origin: string | null): HotelSearch | null {
		if (this.#deps.hotels !== undefined) {
			return this.#deps.hotels;
		}
		const { env } = this.#deps;
		return rakutenTravelFrom({
			applicationId: env.RAKUTEN_APPLICATION_ID,
			accessKey: env.RAKUTEN_ACCESS_KEY,
			referer: origin === null ? null : `${origin}/`,
		});
	}

	#errand(): ErrandService {
		// The generated binding type wraps each method's result for RPC; the values are the contract's plain data.
		return (
			this.#deps.errand ?? (this.#deps.env.ERRAND as unknown as ErrandService)
		);
	}

	/**
	 * Returns the requester's mailboxes the bookings search for the confirmation mail: the ones given, or else those of
	 * {@link #mailOf}, with Gmail searched by `googleGmailFor`.
	 */
	#bookingMailboxesOf(): BookingMailboxes {
		if (this.#deps.mailbox !== undefined) {
			return this.#deps.mailbox;
		}
		const mail = this.#mailOf();
		return bookingMailboxesOver({
			links: mail.links,
			mailboxes: mail.mailboxes,
			gmail: googleGmailFor(this.#deps.env, { locale: this.#locale }),
			...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
		});
	}

	#googleLinksOf(): BookingGoogleLinks {
		this.#googleLinks ??=
			this.#deps.googleLinks ??
			bookingGoogleLinksFor(this.#deps.env, { locale: this.#locale });
		return this.#googleLinks;
	}

	#eventLog(): RequestEventLog {
		this.#events ??= this.#deps.events ?? requestEventLogFor(this.#deps.env);
		return this.#events;
	}

	#links(): IssueThreadLookup & IssueUnlinker {
		return this.#deps.links ?? new D1IssueThreadLookup(this.#deps.env.DB);
	}

	#gitHub(): GitHubOperations {
		this.#github ??=
			this.#deps.github ?? gitHubClientFor(this.#deps.env, this.#locale);
		return this.#github;
	}

	#messagesClient(): MessagesClient {
		if (this.#messages === undefined) {
			const { env, messages } = this.#deps;
			this.#messages = messages ?? anthropicMessages(env.ANTHROPIC_API_KEY);
		}
		return this.#messages;
	}

	#registry(): UserRegistry {
		this.#users ??= this.#deps.users ?? userRegistryFor(this.#deps.env);
		return this.#users;
	}
}

/** What to post for a decision asked from a result or an event; `label` names where it came from in the log. */
function askedPosts(asked: AskOutcome, label: string): ThreadPost[] {
	switch (asked.kind) {
		case "asked":
			return [{ kind: "decision", decision: asked.decision }];
		case "rejected":
			return [markdown(asked.reason)];
		case "ignored":
			console.info(`${label}: ${asked.reason}`);
			return [];
		case "duplicate":
			return [];
	}
}

function markdown(text: string): ThreadPost {
	return { kind: "markdown", text };
}

function card(asked: {
	request: RequestRecord;
	questions: QuestionRecord[];
}): ThreadPost {
	return {
		kind: "questions",
		request: asked.request,
		questions: asked.questions,
	};
}

/** The part of freee's API that `freee`'s `create_expense` calls. */
type FreeeExpenseAccounting = FreeeExpenseDeps["accounting"];

/**
 * Returns the {@link FreeeSessions} over D1's `freee_links`, built when a session is asked for so that a Worker without the
 * freee secrets, or with a malformed `FREEE_TOKEN_KEY`, still answers every other tool and refuses only freee.
 *
 * @param locale The thread's language, which the reasons a session cannot be had are in.
 */
function freeeSessionsFor(env: Env, locale: LocaleSource): FreeeSessions {
	return {
		async session(user) {
			const notConfigured = () =>
				new FreeeSessionError(freeeWords(locale()).notConfigured);
			let credentials: Awaited<ReturnType<typeof freeeCredentialsFor>>;
			try {
				credentials = await freeeCredentialsFor(env, { locale });
			} catch (error) {
				console.error("FREEE_TOKEN_KEY is malformed", error);
				throw notConfigured();
			}
			if (credentials === null) {
				throw notConfigured();
			}
			return credentials.session(user);
		},
	};
}
