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
 * - `drafting`: the reply is written and to be saved as a draft in the mailbox.
 * - `drafted`: the reply waits in the person's drafts.
 * - `not_needed`: the triage found no reply is needed.
 * - `confidential`: the triage found it confidential; it is only posted in the confidential channel.
 * - `superseded`: a newer message of its thread is answered instead.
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

/** Where a mailbox is read from: Gmail, Outlook (Microsoft Graph), or a mailbox reached over IMAP. */
export type MailProvider = "gmail" | "outlook" | "imap";

/** Every {@link MailProvider}. */
export const MAIL_PROVIDERS = [
	"gmail",
	"outlook",
	"imap",
] as const satisfies readonly MailProvider[];

/** Whether `value` is a {@link MailProvider}. */
export function isMailProvider(value: unknown): value is MailProvider {
	return (MAIL_PROVIDERS as readonly unknown[]).includes(value);
}

/**
 * What mail is looked for, in terms every provider can search. Mail has to match each field given; a field left out
 * matches any mail. An address matches that address alone, a domain (`example.com`) any address at it.
 */
export interface MailCriteria {
	/** Senders: addresses or domains, any one of which matches. */
	from?: string[];
	/** Recipients (To or Cc): addresses or domains, any one of which matches. */
	to?: string[];
	/** Words the subject contains. */
	subject?: string;
	/** The folder (a label, on Gmail) the mail is in, by its name as the person sees it. */
	folder?: string;
}

/** A registered person a mailbox is read for: the chat user, whose mailbox link is used, and their GitHub login. */
export interface MailRequester extends ChatUser {
	githubLogin: string;
}

/** What a person asked to be watched in their mailbox. */
export interface MailWatch {
	id: number;
	owner: MailRequester;
	/** The mailbox watched: the owner's of this provider. */
	provider: MailProvider;
	/** What is watched; `{}` for the Gmail searches stopped by migrations/0033_mailboxes.sql. */
	criteria: MailCriteria;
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
	"owner" | "provider" | "criteria" | "channel" | "repo" | "locale"
>;

/** A draft saved for a reply. */
export interface SavedMailDraft {
	/** The provider's draft id. */
	id: string;
	/** The URL that opens it in the provider's web mail, in the linked account. */
	url: string;
}

/** A process's hold on a message, so that no other process moves it until it is released or `until` passes. */
export interface MailJobLease {
	token: string;
	/** Unix epoch milliseconds. */
	until: number;
}

/**
 * One message to be answered. Its subject, sender and body are not kept; they are read from its mailbox
 * ({@link Mailbox.readThread}) each time they are needed.
 */
export interface MailJob {
	id: number;
	/** The watch that found it; `null` for one asked for by hand. */
	watchId: number | null;
	/** Who it is done for; the mailbox is theirs. */
	requester: MailRequester;
	/** The mailbox it is in: its person's of this provider. */
	provider: MailProvider;
	/** The provider's id of the message. */
	messageId: string;
	/** The provider's id of the thread (conversation) it is in; not {@link threadId}, the chat thread. */
	mailThreadId: string;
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
	| "provider"
	| "messageId"
	| "mailThreadId"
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

/** One message of a thread, as read for the model. */
export interface MailMessage {
	/** The provider's message id. */
	id: string;
	/** The headers as written, `""` when the message has none. */
	from: string;
	to: string;
	cc: string;
	subject: string;
	/** When the mailbox received it, in Unix epoch milliseconds. */
	receivedAt: number;
	/** Whether the owner of the mailbox sent it. */
	fromMe: boolean;
	/** The text of the body, cut to a length the model can take. */
	body: string;
	/** Whether {@link body} was cut. */
	bodyTruncated: boolean;
}

/** A whole thread (conversation) of a mailbox. */
export interface MailThread {
	/** The provider's thread id. */
	id: string;
	/** Its messages, oldest first; drafts are left out. */
	messages: MailMessage[];
}

/** A new message found by {@link Mailbox.newMessages}. */
export interface FoundMailMessage {
	id: string;
	threadId: string;
	/** When the mailbox received it, in Unix epoch milliseconds. */
	receivedAt: number;
}

/** What {@link Mailbox.newMessages} found. */
export interface FoundMailMessages {
	/** The newest of the messages found, oldest first. */
	messages: FoundMailMessage[];
	/** Whether more matched than were returned; those are all older than the first of `messages`. */
	more: boolean;
}

/** {@link Mailbox.find}'s input. */
export interface MailSearch {
	/** What the mail has to match. */
	criteria: MailCriteria;
	/** Words the mail has to contain, in its subject or body; `""` for none. */
	words: string;
	/** How many days back from now it looks; `null` for no limit. */
	days: number | null;
}

/** A message found by {@link Mailbox.find}, with what is read of it to write a reply. */
export interface MailSearchResult {
	/** The provider's message id. */
	id: string;
	/** The provider's id of its thread. */
	threadId: string;
	/** The `Subject` header, `""` when the message has none. */
	subject: string;
	/** The `From` header as written, `""` when the message has none. */
	from: string;
	/** When the mailbox received it, in Unix epoch milliseconds. */
	receivedAt: number;
	/** The text of the body, cut to a length the model can take. */
	body: string;
	/** Whether {@link body} was cut. */
	bodyTruncated: boolean;
}

/**
 * The mailbox a person linked with one provider, read and written for the replies. Nothing is ever sent.
 *
 * Each method throws `MailboxError` (./errors.ts), whose `kind` says why, when the mailbox cannot be used for `user`
 * (no link, a missing permission, a message that is gone, the provider failing).
 */
export interface Mailbox {
	/** Returns the thread `threadId` in `user`'s mailbox, all its messages but its drafts. */
	readThread(user: ChatUser, threadId: string): Promise<MailThread>;
	/**
	 * Returns the messages matching `criteria` received at or after `after` (Unix epoch ms), oldest first, leaving out
	 * those `user` sent, drafts, spam and trash whatever `criteria` says.
	 *
	 * @throws {RangeError} When `criteria` are empty, so that the whole mailbox would be listed, or `after` is not a
	 *   finite time.
	 */
	newMessages(
		user: ChatUser,
		input: { criteria: MailCriteria; after: number },
	): Promise<FoundMailMessages>;
	/**
	 * Returns the messages matching `input`, newest first, a few at most.
	 *
	 * @throws {RangeError} When `input` would match the whole mailbox (no criteria, no words and no days), or `days` is
	 *   not a positive whole number.
	 */
	find(user: ChatUser, input: MailSearch): Promise<MailSearchResult[]>;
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
	/**
	 * Returns the URL that opens the message `messageId` in the provider's web mail, in `user`'s linked account, or
	 * `null` for a provider without one (IMAP), whose mail the person opens in their mail app.
	 */
	messageUrl(user: ChatUser, messageId: string): Promise<string | null>;
}

/** Returns the {@link Mailbox} of `provider`; the person whose mailbox is used is the `user` its methods are given. */
export type Mailboxes = (provider: MailProvider) => Mailbox;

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
