import type { ChatChannel } from "../channels/resolver";
import type { Locale } from "../i18n/locale";
import type { InvestigationSettledListener } from "../investigations/settled";
import type { ChatUser, RepoName } from "../types";

/**
 * Where one message stands (migrations/0032_mail_replies.sql).
 *
 * - `received`: taken, not triaged yet.
 * - `investigating`: a question was asked of the repo and its answer is awaited.
 * - `writing`: the reply is to be written.
 * - `drafting`: the reply is written and to be saved as a Gmail draft.
 * - `drafted`: the reply waits in the person's Gmail drafts.
 * - `not_needed`: the triage found no reply is needed.
 * - `confidential`: the triage found it confidential; it is only posted in the confidential channel.
 * - `superseded`: a newer message of its Gmail thread is answered instead.
 * - `failed`: it could not go on.
 */
export type MailJobStatus =
	| "received"
	| "investigating"
	| "writing"
	| "drafting"
	| "drafted"
	| "not_needed"
	| "confidential"
	| "superseded"
	| "failed";

/** The statuses of a message still going, which a process may hold a lease on. */
export const OPEN_MAIL_JOB_STATUSES = [
	"received",
	"investigating",
	"writing",
	"drafting",
] as const satisfies readonly MailJobStatus[];

/** One of {@link OPEN_MAIL_JOB_STATUSES}. */
export type OpenMailJobStatus = (typeof OPEN_MAIL_JOB_STATUSES)[number];

/** Whether `status` is one of {@link OPEN_MAIL_JOB_STATUSES}. */
export function isOpenMailJobStatus(
	status: MailJobStatus,
): status is OpenMailJobStatus {
	return (OPEN_MAIL_JOB_STATUSES as readonly MailJobStatus[]).includes(status);
}

/** A registered person a mailbox is read for: the chat user, whose Google link is used, and their GitHub login. */
export interface MailRequester extends ChatUser {
	githubLogin: string;
}

/** What a person asked to be watched in their mailbox. */
export interface MailWatch {
	id: number;
	owner: MailRequester;
	/** A Gmail search, as typed in Gmail's search box. */
	query: string;
	/** Where the mail found is posted. */
	channel: ChatChannel;
	/** The repo whose code the questions are asked of. */
	repo: RepoName;
	/** The language of what is posted. */
	locale: Locale;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When the mailbox was last searched for it; `null` until the first time. */
	checkedAt: number | null;
	/** When it was stopped; `null` while it is watched. */
	stoppedAt: number | null;
	/**
	 * When its owner was told that their mailbox could not be read for it; `null` when it was read since. They are told
	 * once until it can be read again.
	 */
	unavailableAt: number | null;
}

/** What a watch is registered with. */
export type NewMailWatch = Pick<
	MailWatch,
	"owner" | "query" | "channel" | "repo" | "locale"
>;

/** A Gmail draft saved for a reply. */
export interface SavedMailDraft {
	/** Gmail's draft id. */
	id: string;
	/** The URL that opens it in Gmail, in the linked account. */
	url: string;
}

/** A process's hold on a message, so that no other process moves it until it is released or `until` passes. */
export interface MailJobLease {
	token: string;
	/** Unix epoch milliseconds. */
	until: number;
}

/**
 * One message to be answered. Its subject, sender and body are not kept; they are read from Gmail
 * ({@link MailReplyGmail.readThread}) each time they are needed.
 */
export interface MailJob {
	id: number;
	/** The watch that found it; `null` for one asked for by hand. */
	watchId: number | null;
	/** Who it is done for; the mailbox is theirs. */
	requester: MailRequester;
	gmailMessageId: string;
	gmailThreadId: string;
	repo: RepoName;
	/** Where it is posted. */
	channel: ChatChannel;
	/** The Chat SDK thread of its post; `null` until it is posted. */
	threadId: string | null;
	locale: Locale;
	/** The question asked of the repo (`investigations.id`); `null` until one is asked. */
	investigationId: string | null;
	/** The answer to that question; `null` until it comes. */
	investigationAnswer: string | null;
	status: MailJobStatus;
	/** The draft saved; `null` until it is. */
	draft: SavedMailDraft | null;
	/** When it was told to its person in a digest; `null` until then. */
	digestedAt: number | null;
	/** The process holding it; `null` when none does. A lease whose `until` passed holds nothing. */
	lease: MailJobLease | null;
	/** How many times moving it on failed for a reason that may pass. */
	attempts: number;
	/** The keys of the posts begun for it (`MailReplyStore.beginPost`), in the order they were begun. */
	posts: string[];
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When it was last changed, in Unix epoch milliseconds. */
	updatedAt: number;
}

/**
 * What a message is taken with: {@link MailReplyStarter.start}'s input. `threadId` is the thread a reply was asked for
 * by hand in, where everything about it is posted; `null` for a watch's, which posts a thread of its own.
 */
export type NewMailJob = Pick<
	MailJob,
	| "watchId"
	| "requester"
	| "gmailMessageId"
	| "gmailThreadId"
	| "repo"
	| "channel"
	| "threadId"
	| "locale"
>;

/** The private channel of a workspace (one per platform) the confidential mail is posted in. */
export interface MailConfidentialChannel {
	channel: ChatChannel;
	/** The GitHub login of who set it last. */
	updatedBy: string;
	/** Unix epoch milliseconds. */
	updatedAt: number;
}

/** One message of a Gmail thread, as read for the model. */
export interface MailMessage {
	/** Gmail's message id. */
	id: string;
	/** The headers as written, `""` when the message has none. */
	from: string;
	to: string;
	cc: string;
	subject: string;
	/** When Gmail received it (`internalDate`), in Unix epoch milliseconds. */
	receivedAt: number;
	/** Whether the owner of the mailbox sent it (Gmail's `SENT` label). */
	fromMe: boolean;
	/** The text of the body, cut to a length the model can take. */
	body: string;
	/** Whether {@link body} was cut. */
	bodyTruncated: boolean;
}

/** A whole Gmail thread. */
export interface MailThread {
	/** Gmail's thread id. */
	id: string;
	/** Its messages, oldest first; drafts are left out. */
	messages: MailMessage[];
}

/** A new message found by {@link MailReplyGmail.newMessages}. */
export interface FoundMailMessage {
	id: string;
	threadId: string;
	/** When Gmail received it (`internalDate`), in Unix epoch milliseconds. */
	receivedAt: number;
}

/** What {@link MailReplyGmail.newMessages} found. */
export interface FoundMailMessages {
	/** The newest of the messages found, oldest first. */
	messages: FoundMailMessage[];
	/** Whether more matched than were returned; those are all older than the first of `messages`. */
	more: boolean;
}

/**
 * The mailbox of the Google account a person linked, read and written for the replies. Nothing is ever sent.
 *
 * Each method throws `GmailDraftsError` (src/google/gmail-drafts.ts), whose `kind` says why, when Gmail cannot be
 * used for `user` (no link, a missing scope, a message that is gone, Google failing).
 */
export interface MailReplyGmail {
	/** Returns the thread `threadId` in `user`'s mailbox, all its messages. */
	readThread(user: ChatUser, threadId: string): Promise<MailThread>;
	/**
	 * Returns the messages matching the Gmail search `query` received at or after `after` (Unix epoch ms), oldest first,
	 * leaving out those `user` sent, drafts, spam and trash whatever `query` says.
	 */
	newMessages(
		user: ChatUser,
		input: { query: string; after: number },
	): Promise<FoundMailMessages>;
	/** Saves `body` as a draft replying to the message `messageId` in its thread, and returns the draft. */
	saveReplyDraft(
		user: ChatUser,
		input: { messageId: string; body: string },
	): Promise<SavedMailDraft>;
	/**
	 * Returns the draft the agent saved replying to the message `messageId`, or `null` when there is none, so that a
	 * reply saved just before a crash is not saved again.
	 */
	findReplyDraft(
		user: ChatUser,
		input: { messageId: string },
	): Promise<SavedMailDraft | null>;
	/** Returns the URL that opens the message `messageId` in Gmail, in `user`'s linked account. */
	messageUrl(user: ChatUser, messageId: string): Promise<string>;
}

/**
 * How confidential a message is: `high` keeps it out of the watch's channel, `unsure` is treated as `high` until a
 * person says otherwise, `low` lets it be posted where the watch posts.
 */
export type MailSensitivity = "high" | "unsure" | "low";

/** The model's triage of a message. */
export interface MailTriage {
	/** Whether the message wants a reply at all (not a notice, an ad, or a thank-you that ends the thread). */
	needsReply: boolean;
	/** Whether it asks about the product of the repo, so that the repo's code has to be read to answer it. */
	productQuestion: boolean;
	sensitivity: MailSensitivity;
	/** What the message says, in a few lines in the job's language, for the post. */
	summary: string;
	/** The question to ask of the repo's code; `null` when `productQuestion` is false. */
	repoQuestion: string | null;
}

/** What every call of {@link MailReplyModel} is made for: its usage is recorded as `mail` of `repo` and `threadId`. */
export interface MailModelContext {
	repo: RepoName;
	/** The language the summary and the reply are written in. */
	locale: Locale;
	/** The Chat SDK thread of the post; `null` before it is posted. */
	threadId: string | null;
}

/** {@link MailReplyModel.triage}'s input. */
export interface MailTriageInput extends MailModelContext {
	thread: MailThread;
	/** The message of `thread` to triage. */
	messageId: string;
}

/** {@link MailReplyModel.writeReply}'s input. */
export interface MailReplyInput extends MailModelContext {
	thread: MailThread;
	/** The message of `thread` to reply to. */
	messageId: string;
	triage: MailTriage;
	/** The answer of the repo's investigation; `null` when none was asked or none came. */
	investigationAnswer: string | null;
}

/** A reply written by {@link MailReplyModel.writeReply}. */
export interface WrittenMailReply {
	/** The plain-text body, without the quoted original. */
	body: string;
	/** What a person has to check before sending it, one short item each, in the job's language; empty when nothing. */
	checks: string[];
}

/** The model calls of the replies; each records its usage as `mail`. */
export interface MailReplyModel {
	/** Triages one message of its thread. */
	triage(input: MailTriageInput): Promise<MailTriage>;
	/** Writes the reply to one message of its thread. */
	writeReply(input: MailReplyInput): Promise<WrittenMailReply>;
}

/**
 * What {@link MailReplyStarter.start} did: `started` when the message was taken as `received`, `duplicate` when its
 * watch had already taken it or it is already being answered (by hand or by another watch), with `job` as that one now
 * is.
 */
export type MailReplyStartOutcome =
	| { status: "started"; job: MailJob }
	| { status: "duplicate"; job: MailJob };

/** Takes a message, from a watch or by hand, and begins answering it. */
export interface MailReplyStarter {
	start(input: NewMailJob): Promise<MailReplyStartOutcome>;
}

/** Moves taken messages on. */
export interface MailReplyAdvancer {
	/**
	 * Moves the message `jobId` on as far as it can go now, under a lease.
	 *
	 * @returns The message as it was left, or `null` when it is not recorded or another process holds it.
	 */
	advance(jobId: number): Promise<MailJob | null>;
	/** Takes the settled investigation of a message, for `investigationsWebhook` and `timeOutInvestigations`. */
	investigationSettled: InvestigationSettledListener;
}

/** Posts the replies' progress in chat. */
export interface MailReplyPoster {
	/** Posts `markdown` at the top level of `channel`, and returns the Chat SDK thread ID of the replies to it. */
	postToChannel(channel: ChatChannel, markdown: string): Promise<string>;
	/** Posts `markdown` in the thread `threadId`. */
	postToThread(threadId: string, markdown: string): Promise<void>;
}
