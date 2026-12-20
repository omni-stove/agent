import type { Locale } from "../i18n/locale";
import type { TimeZone } from "../i18n/time-zone";
import type { ChatUser } from "../types";

/**
 * Where one question stands (migrations/0037_surveys.sql).
 *
 * - `pending`: the confirmation card waits for 送る; no one asked has been told.
 * - `superseded`: a newer confirmation card replaced it before it was sent.
 * - `discarded`: the requester pressed やめる.
 * - `sending`: the question card is being posted.
 * - `open`: the question takes answers.
 * - `closing`: the results are being posted.
 * - `closed`: the results were posted.
 * - `cancelled`: it was withdrawn after it was sent; no results are posted.
 * - `failed`: posting the question card failed.
 */
export type SurveyStatus =
	| "pending"
	| "superseded"
	| "discarded"
	| "sending"
	| "open"
	| "closing"
	| "closed"
	| "cancelled"
	| "failed";

/** Every {@link SurveyStatus}. */
export const SURVEY_STATUSES = [
	"pending",
	"superseded",
	"discarded",
	"sending",
	"open",
	"closing",
	"closed",
	"cancelled",
	"failed",
] as const satisfies readonly SurveyStatus[];

/** The statuses of a question a process is working on, which it holds a lease on. */
export const HELD_SURVEY_STATUSES = [
	"sending",
	"closing",
] as const satisfies readonly SurveyStatus[];

/** One of {@link HELD_SURVEY_STATUSES}. */
export type HeldSurveyStatus = (typeof HELD_SURVEY_STATUSES)[number];

/** Whether `status` is one of {@link HELD_SURVEY_STATUSES}. */
export function isHeldSurveyStatus(
	status: SurveyStatus,
): status is HeldSurveyStatus {
	return (HELD_SURVEY_STATUSES as readonly SurveyStatus[]).includes(status);
}

/** How a question is answered: one option, any number of options (at least one), or free text. */
export type SurveyAnswerType = "single" | "multiple" | "free_text";

/** `named`: who answered what is shown. `aggregate`: only the counts are, to the requester too. */
export type SurveyVisibility = "named" | "aggregate";

/** What the requester named as whom to ask, as matched in Slack. */
export type SurveyRecipientKind = "usergroup" | "user" | "channel";

/** One recipient the requester named: a user group (S…), a person (U…/W…), or the members of a channel (C…). */
export interface SurveyRecipient {
	kind: SurveyRecipientKind;
	id: string;
}

/** A process's hold on a question, so that no other process moves it until it is released or `until` passes. */
export interface SurveyLease {
	token: string;
	/** Unix epoch milliseconds. */
	until: number;
}

/**
 * One question asked for one person. Names are not kept: they are read from Slack ({@link SlackNameReader}) each
 * time they are shown.
 */
export interface Survey {
	id: number;
	/** Who asked for it; the only one who may send or discard it. */
	requester: ChatUser;
	/** The Chat SDK thread it was asked in, where the confirmation card and the results are posted. */
	threadId: string;
	/** The platform's ID of the confirmation card's post; `null` until it is posted. */
	confirmationMessageId: string | null;
	/** The public channel the question card is posted in. */
	channelId: string;
	/** The question card's post and the thread under it; `null` until it is posted. */
	questionPost: SurveyPost | null;
	question: string;
	answerType: SurveyAnswerType;
	/** The options in the order shown; empty for free text. */
	options: string[];
	visibility: SurveyVisibility;
	/** Unix epoch milliseconds, as are the other times. */
	deadlineAt: number;
	/** When those not answered yet are reminded; `null` for no reminder. */
	remindAt: number | null;
	/** When they were reminded; `null` until then. */
	remindedAt: number | null;
	locale: Locale;
	/** The requester's time zone when they asked, which the cards show the deadline in. */
	timeZone: TimeZone;
	status: SurveyStatus;
	/** The process holding it; `null` when none does. A lease whose `until` passed holds nothing. */
	lease: SurveyLease | null;
	createdAt: number;
	updatedAt: number;
	/** When the question card was posted; `null` until then. */
	sentAt: number | null;
	/** When it stopped taking answers (`closed` or `cancelled`); `null` before. */
	endedAt: number | null;
}

/** A post on the platform: its ID, and the Chat SDK thread under it. */
export interface SurveyPost {
	messageId: string;
	threadId: string;
}

/** One person asked. */
export interface SurveyTarget {
	surveyId: number;
	userId: string;
	/** The recipient they came from; `null` for one added after it was sent. */
	via: SurveyRecipient | null;
	/** When they were mentioned with the question; `null` until then. */
	notifiedAt: number | null;
	/** When they were taken off; `null` while they are asked. */
	removedAt: number | null;
}

/** Whom to ask, as given to the store: a person and the recipient they came from. */
export type NewSurveyTarget = Pick<SurveyTarget, "userId" | "via">;

/** One person's answer; answering again replaces it. */
export interface SurveyAnswer {
	surveyId: number;
	userId: string;
	/** The texts of the options chosen; `null` for free text. */
	choices: string[] | null;
	/** The free text answered; `null` for a choice. */
	text: string | null;
	/** When it was last answered. */
	answeredAt: number;
}

/** What an answer is given as: the texts of the options chosen, or free text. */
export type SurveyAnswerInput = { choices: string[] } | { text: string };

/** What a question is created with, at `pending`. */
export interface NewSurvey {
	requester: ChatUser;
	threadId: string;
	channelId: string;
	question: string;
	answerType: SurveyAnswerType;
	options: string[];
	visibility: SurveyVisibility;
	deadlineAt: number;
	remindAt: number | null;
	locale: Locale;
	/** The requester's time zone when they asked, which the cards show the deadline in. */
	timeZone: TimeZone;
	recipients: SurveyRecipient[];
	targets: NewSurveyTarget[];
	/**
	 * Members of the recipients the requester took off before it was sent. They are kept as taken off, so that the
	 * people asked can be read again from the recipients when it is sent, and a group they are in is not mentioned.
	 */
	excluded?: string[];
}

/** What can be changed of a question after it was sent; a field left out is kept as it is. */
export interface SurveyRevision {
	question?: string;
	/** Changing it to free text drops the options; changing it from free text needs `options`. */
	answerType?: SurveyAnswerType;
	/** Only for a question answered with options; answers keep the texts they chose. */
	options?: string[];
	visibility?: SurveyVisibility;
	deadlineAt?: number;
	/** Setting it again lets the reminder be sent again. */
	remindAt?: number | null;
	/** People to add, asked from now on. */
	addTargets?: string[];
	/** People to take off; their answers are kept but no longer counted. */
	removeTargets?: string[];
}

/**
 * What came of an answer.
 *
 * - `recorded`: written, replacing the person's earlier answer if any.
 * - `not_found`: no such question.
 * - `not_open`: the question does not take answers (not sent yet, past its deadline, closed or withdrawn).
 * - `not_target`: the person is not asked, or was taken off.
 * - `invalid`: the answer does not fit the question (an unknown option, more than one for a single choice, blank).
 *
 * Nothing is written but for `recorded`.
 */
export type SurveyAnswerOutcome =
	| { kind: "recorded"; answer: SurveyAnswer }
	| { kind: "not_found" | "not_open" | "not_target" | "invalid" };

/** Where a question stands, as read for its requester or the card: the question, who is asked, and who answered. */
export interface SurveyStatusReport {
	survey: Survey;
	recipients: SurveyRecipient[];
	targets: SurveyTarget[];
	/**
	 * The answers of those still asked; with `aggregate`, only for counting, never to be shown by person: their `userId`
	 * is blank and they are in the order of what was answered.
	 */
	answers: SurveyAnswer[];
	/** Who of those still asked answered, in the order they are asked. */
	answeredUserIds?: string[];
}

/**
 * Why an operation on a question was refused, for the one who asked for it to be told.
 *
 * - `past_deadline`: its deadline passed, or the new one is not in the future.
 * - `channel_not_public`: the channel it is posted in is not a public channel (any more).
 * - `unreadable`: whom it asks, or the channel's members, could not be read from Slack.
 * - `too_many_targets`: it would ask more than {@link MAX_SURVEY_TARGETS} people.
 * - `no_targets`: it would ask no one.
 * - `audience_changed`: whom its recipients reach changed since its confirmation card; a new card replaced it.
 * - `not_in_channel`: someone asked is not in its channel; a new card naming them replaced it, or no one was added.
 * - `answered`: what is asked or how it is answered cannot change once someone answered; close it and ask anew.
 */
export type SurveyRefusal =
	| "past_deadline"
	| "channel_not_public"
	| "unreadable"
	| "too_many_targets"
	| "no_targets"
	| "audience_changed"
	| "not_in_channel"
	| "answered";

/** How many people one question asks at most. */
export const MAX_SURVEY_TARGETS = 100;

/**
 * What came of an operation on a question.
 *
 * - `done`: it moved as asked; `survey` is how it now is.
 * - `forbidden`: `by` may not do it (not the requester, nor an admin where one may).
 * - `not_found`: no such question.
 * - `conflict`: it is no longer at a status the operation applies to (e.g. sent or discarded by another click); `survey`
 *   is how it now is.
 * - `failed`: posting to Slack failed; `reason` can be shown. `added` tells that {@link SurveyDesk.add} added the
 *   people but could not tell them, which pressing 加える again does.
 * - `refused`: it was not done, for `reason`; `survey` is the question that now stands, which is a new one when a new
 *   confirmation card replaced it.
 */
export type SurveyOperationOutcome =
	| { kind: "done"; survey: Survey }
	| { kind: "forbidden" | "not_found" }
	| { kind: "conflict"; survey: Survey }
	| { kind: "failed"; reason: string; added?: true }
	| { kind: "refused"; reason: SurveyRefusal; survey?: Survey };

/**
 * The operations on questions, which the conversation tool, the card's buttons, the answer modal and the sweep go
 * through. `by` is who is acting; whether they may is decided here, not by the caller.
 */
export interface SurveyDesk {
	/** Creates a question at `pending` and posts its confirmation card in its thread. No one asked is told. */
	draft(input: NewSurvey): Promise<SurveyOperationOutcome>;
	/**
	 * Replaces the pending question `id` with `input`: posts a new confirmation card and ends the old one as
	 * `superseded`. Only its requester may.
	 */
	replace(input: {
		id: number;
		by: ChatUser;
		survey: NewSurvey;
	}): Promise<SurveyOperationOutcome>;
	/** Sends the pending question `id` (送る): posts the question card mentioning those asked. Only its requester may. */
	send(input: { id: number; by: ChatUser }): Promise<SurveyOperationOutcome>;
	/** Discards the pending question `id` (やめる). Only its requester may. */
	discard(input: { id: number; by: ChatUser }): Promise<SurveyOperationOutcome>;
	/** Records `by`'s answer to the open question `id`, replacing their earlier one. */
	answer(input: {
		id: number;
		by: ChatUser;
		answer: SurveyAnswerInput;
	}): Promise<SurveyAnswerOutcome>;
	/**
	 * Changes the open question `id` and its card. Only its requester and the agent's admins may. People to add are not
	 * added here: a confirmation card for them is posted in its thread, whose 送る calls {@link SurveyDesk.add}.
	 */
	revise(input: {
		id: number;
		by: ChatUser;
		revision: SurveyRevision;
	}): Promise<SurveyOperationOutcome>;
	/**
	 * Adds `userIds` to the open question `id` once the confirmation card for them is pressed, and mentions only those
	 * not told of it before, including those of them added by an earlier press that could not tell them. Only its
	 * requester and the agent's admins may.
	 */
	add(input: {
		id: number;
		by: ChatUser;
		userIds: string[];
	}): Promise<SurveyOperationOutcome>;
	/**
	 * Returns where the question `id` stands for `by`. Answers by person are left out with `aggregate`.
	 *
	 * @returns `null` if there is no such question or `by` may not read it.
	 */
	status(input: {
		id: number;
		by: ChatUser;
	}): Promise<SurveyStatusReport | null>;
	/**
	 * Closes the open question `id` now and posts its results in its thread, mentioning its requester. Only its requester
	 * and the agent's admins may; the sweep closes it at its deadline or once everyone answered, with `by` `null`.
	 */
	close(input: {
		id: number;
		by: ChatUser | null;
	}): Promise<SurveyOperationOutcome>;
	/** Withdraws the open question `id` without results. Only its requester and the agent's admins may. */
	cancel(input: { id: number; by: ChatUser }): Promise<SurveyOperationOutcome>;
}

/** What a question's cards show, in its language. */
export interface SurveyCardInput {
	survey: Survey;
	recipients: SurveyRecipient[];
	targets: SurveyTarget[];
	/**
	 * Display names by user ID, read with {@link SlackNameReader}: of the people asked, those left out and the
	 * requester. One missing is shown as their bare user ID, which notifies no one.
	 */
	names: ReadonlyMap<string, string>;
	/** Who of those still asked answered; with `aggregate`, only to be counted. */
	answeredUserIds?: readonly string[];
	/** Those asked who are not in its channel; while there are any, the confirmation card offers no 送る. */
	notInChannel?: readonly string[];
	/**
	 * Whom the question card mentioned when it was sent, for rewriting it; `null` for a question sent before they were
	 * kept, and left out when not read.
	 */
	sentMentions?: readonly SurveyRecipient[] | null;
}

/** A user group or a channel named as a recipient, as the confirmation card shows it. */
export interface SurveyGroupLabel {
	/** The group's name (デザインチーム) or the channel's name without `#` (design). */
	name: string;
	/** How many of its members are asked. */
	members: number;
}

/** What the confirmation card shows besides {@link SurveyCardInput}. */
export interface SurveyConfirmationInput extends SurveyCardInput {
	/** Slack usernames (`tanaka`) by user ID, shown after the names of the people named one by one. */
	usernames: ReadonlyMap<string, string>;
	/** The user groups and channels among the recipients, by their IDs (S…, C…). */
	groups: ReadonlyMap<string, SurveyGroupLabel>;
	/** The user IDs of those the requester left out of the recipients. */
	excluded: readonly string[];
	/** The user IDs of those asked who are not in the channel it is posted in; while any is, it cannot be sent. */
	outsideChannel: readonly string[];
}

/** What the question card shows besides {@link SurveyCardInput}. */
export interface SurveyQuestionInput extends SurveyCardInput {
	/**
	 * Whom the card mentions: user groups and people, as `questionMentions` decides. A rewrite of the card notifies no
	 * one, as Slack does not notify the mentions of an edited message.
	 */
	mentions: SurveyRecipient[];
	/** The answers so far, which only their count is shown of. */
	answers: readonly SurveyAnswer[];
}

/**
 * Posts and rewrites a question's cards and posts in Slack. Each returns the post it made, or throws when Slack
 * refused it.
 */
export interface SurveyPoster {
	/** Posts the confirmation card (送る / やめる) in the thread it was asked in, without mentioning anyone. */
	postConfirmation(input: SurveyCardInput): Promise<SurveyPost>;
	/** Rewrites the confirmation card `messageId`, e.g. to show it was sent, discarded or replaced. */
	updateConfirmation(
		input: SurveyCardInput & { messageId: string },
	): Promise<void>;
	/** Posts the question card (回答する) in its channel, mentioning `mentions` (user IDs, or user group IDs). */
	postQuestion(
		input: SurveyCardInput & { mentions: SurveyRecipient[] },
	): Promise<SurveyPost>;
	/** Rewrites the question card, e.g. after a revision, an answer, or once it stopped taking answers. */
	updateQuestion(input: SurveyCardInput): Promise<void>;
	/** Posts a reminder under the question card, mentioning `userIds`. */
	postReminder(input: {
		survey: Survey;
		userIds: string[];
	}): Promise<SurveyPost>;
	/** Posts under the question card to tell `userIds`, added after it was sent, that they are asked, mentioning them. */
	postAddition(input: {
		survey: Survey;
		userIds: string[];
	}): Promise<SurveyPost>;
	/**
	 * Posts the results in the thread it was asked in, mentioning its requester, in as many posts as they need.
	 *
	 * @returns The first post.
	 */
	postResults(
		input: SurveyCardInput & { answers: SurveyAnswer[] },
	): Promise<SurveyPost>;
	/**
	 * Posts the confirmation card (送る) for adding `userIds` to the open question, in the thread it was asked in,
	 * without mentioning anyone. Its 送る calls {@link SurveyDesk.add} with them.
	 */
	postAdditionConfirmation(
		input: SurveyCardInput & { userIds: string[] },
	): Promise<SurveyPost>;
	/** Posts under the question card that `userIds` were added, mentioning only them. */
	postAddition(input: {
		survey: Survey;
		userIds: string[];
	}): Promise<SurveyPost>;
	/** Posts `text` in the thread it was asked in, mentioning its requester. */
	postNotice(input: { survey: Survey; text: string }): Promise<SurveyPost>;
}

/** Whom a recipient reaches in Slack now. */
export interface SurveyAudienceMembers {
	/** The user IDs who may be asked; one who may not (deactivated, a bot, of another organization) is left out. */
	members: string[];
	/** Whether mentioning the recipient itself reaches no one but `members`: no member was left out or went unread. */
	whole: boolean;
}

/**
 * Reads from Slack whom a question's recipients reach and who is in its channel, when it is drafted and sent. Each
 * throws when Slack could not be read (a missing scope, a rate limit).
 */
export interface SurveyAudience {
	/** Returns whom `recipient` reaches now: a group's or a channel's members, or the person themself. */
	members(recipient: SurveyRecipient): Promise<SurveyAudienceMembers>;
	/** Returns the members of `channelId`, or `null` if it is not a public channel that is not archived. */
	channelMembers(channelId: string): Promise<SurveyChannelMembers | null>;
}

/** Who is in a question's channel, as read from Slack. */
export interface SurveyChannelMembers {
	/** The user IDs read as its members. */
	members: string[];
	/**
	 * Whether every member was read. When not, one missing from `members` may be in the channel all the same, and is not
	 * to be taken as outside it.
	 */
	complete: boolean;
}

/** Reads people's display names from Slack. */
export interface SlackNameReader {
	/**
	 * Returns the display name of each of `userIds` that Slack knows. One it does not know (e.g. a deactivated account)
	 * is left out.
	 */
	names(userIds: readonly string[]): Promise<Map<string, string>>;
}
