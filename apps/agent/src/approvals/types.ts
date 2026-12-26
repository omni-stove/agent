import type { Locale } from "../i18n/locale";
import type { TimeZone } from "../i18n/time-zone";
import type { SlackNameReader } from "../surveys/types";
import type { ChatUser } from "../types";

export type { SlackNameReader };

/**
 * Where one approval stands (migrations/0041_approvals.sql).
 *
 * - `pending`: the requester's confirmation card waits for 送る; the approver has not been told.
 * - `requested`: the approver's card (承認 / 差し戻し) is posted, or being posted.
 * - `approved`, `rejected`: the approver decided.
 * - `withdrawn`: the requester pressed やめる before it was sent, or withdrew it afterwards.
 * - `failed`: the approver's card could not be posted.
 */
export type ApprovalStatus =
	| "pending"
	| "requested"
	| "approved"
	| "rejected"
	| "withdrawn"
	| "failed";

/** Every {@link ApprovalStatus}. */
export const APPROVAL_STATUSES = [
	"pending",
	"requested",
	"approved",
	"rejected",
	"withdrawn",
	"failed",
] as const satisfies readonly ApprovalStatus[];

/** What the approver decides. */
export type ApprovalDecision = "approved" | "rejected";

/**
 * How many times the approver is reminded, once a business day, before the requester is told that it is still
 * undecided.
 */
export const MAX_APPROVAL_REMINDERS = 3;

/** One term an approval is asked on, e.g. `{ label: "金額", value: "120 万円" }`. */
export interface ApprovalCondition {
	label: string;
	value: string;
}

/** A passage of a document the material comes from: the document's title and link, and the words quoted from it. */
export interface ApprovalSource {
	title: string;
	/** An `http:` or `https:` URL. */
	url: string;
	quote: string;
}

/** A past case like this one. */
export interface SimilarCase {
	source: ApprovalSource;
	/** How it ended, as the source tells it (e.g. 「承認」「差し戻し」); `null` when it does not. */
	outcome: string | null;
}

/** A rule that applies to this one. */
export interface ApplicablePolicy {
	source: ApprovalSource;
}

/** One way this case differs from a past case or a rule. */
export interface ApprovalDifference {
	/** What differs, e.g. 「金額が前回の 1.5 倍」. */
	summary: string;
	/** The document it is compared with. */
	source: ApprovalSource;
}

/**
 * What was found of one kind of material.
 *
 * - `found`: the items, at least one.
 * - `none`: it was looked for and nothing was found; `reason` says where it was looked.
 * - `unavailable`: it could not be looked for; `reason` says why (no folder registered, a search that failed).
 */
export type ApprovalFinding<Item> =
	| { kind: "found"; items: Item[] }
	| { kind: "none" | "unavailable"; reason: string };

/**
 * What the approver decides on, gathered before the requester's confirmation card. It holds only what was found and
 * what was not: no recommendation and no judgement of whether to approve.
 */
export interface ApprovalMaterials {
	similarCases: ApprovalFinding<SimilarCase>;
	policies: ApprovalFinding<ApplicablePolicy>;
	differences: ApprovalFinding<ApprovalDifference>;
}

/** One approval asked of one approver for one requester. */
export interface Approval {
	id: number;
	/** Who asked for it; the only one who may send or withdraw it. */
	requester: ChatUser;
	/** The only one who may decide it; never the requester. */
	approver: ChatUser;
	subject: string;
	details: string;
	conditions: ApprovalCondition[];
	/** Unix epoch milliseconds, as are the other times; `null` when none was given. */
	deadlineAt: number | null;
	/** The Chat SDK thread it was asked in, where every card and post goes. */
	threadId: string;
	confirmationMessageId: string | null;
	/** The approver's card; `null` until it is posted. */
	requestMessageId: string | null;
	materials: ApprovalMaterials;
	locale: Locale;
	timeZone: TimeZone;
	status: ApprovalStatus;
	/** Why the approver decided as they did; always given for `rejected`, maybe for `approved`, else `null`. */
	reason: string | null;
	decidedAt: number | null;
	/** When 送る was pressed; `null` before. */
	requestedAt: number | null;
	remindersSent: number;
	/** When the approver is reminded next, or after the last reminder the requester told; `null` for never. */
	nextNudgeAt: number | null;
	/** When the requester was told it is still undecided after the last reminder. */
	escalatedAt: number | null;
	createdAt: number;
	updatedAt: number;
}

/** What an approval is created with, at `pending`. */
export interface NewApproval {
	requester: ChatUser;
	approver: ChatUser;
	subject: string;
	details: string;
	conditions: ApprovalCondition[];
	deadlineAt: number | null;
	threadId: string;
	materials: ApprovalMaterials;
	locale: Locale;
	timeZone: TimeZone;
}

/**
 * Why an operation was refused, for the one who asked for it to be told.
 *
 * - `self_approval`: the requester named themself as the approver.
 * - `reason_required`: a rejection without a reason.
 */
export type ApprovalRefusal = "self_approval" | "reason_required";

/**
 * What came of an operation on an approval.
 *
 * - `done`: it moved as asked; `approval` is how it now is.
 * - `forbidden`: `by` may not do it (not the requester, or not the approver).
 * - `not_found`: no such approval.
 * - `conflict`: it is no longer at a status the operation applies to (decided or sent by another press); `approval` is
 *   how it now is.
 * - `failed`: posting to Slack failed; `reason` can be shown.
 * - `refused`: it was not done, for `reason`.
 */
export type ApprovalOperationOutcome =
	| { kind: "done"; approval: Approval }
	| { kind: "forbidden" | "not_found" }
	| { kind: "conflict"; approval: Approval }
	| { kind: "failed"; reason: string }
	| { kind: "refused"; reason: ApprovalRefusal };

/** What an approval's cards and posts show: the approval and the display names by user ID. */
export interface ApprovalCardInput {
	approval: Approval;
	/** Display names of the requester and the approver; one missing is shown as the bare user ID. */
	names: ReadonlyMap<string, string>;
}

/**
 * Posts and rewrites an approval's cards and posts in its thread. Each post returns its message ID, and each throws
 * when Slack refused it.
 */
export interface ApprovalPoster {
	/** Posts the requester's confirmation card (送る / やめる) with the materials, mentioning no one. */
	postConfirmation(input: ApprovalCardInput): Promise<string>;
	/** Rewrites the confirmation card, e.g. to show it was sent or withdrawn. */
	updateConfirmation(input: ApprovalCardInput): Promise<void>;
	/** Posts the approver's card (承認 / 差し戻し) with the materials, mentioning the approver. */
	postRequest(input: ApprovalCardInput): Promise<string>;
	/** Rewrites the approver's card, e.g. once it was decided or withdrawn. */
	updateRequest(input: ApprovalCardInput): Promise<void>;
	/** Posts a reminder mentioning the approver. */
	postReminder(input: ApprovalCardInput): Promise<string>;
	/** Tells the requester, mentioning them, that it is still undecided after the last reminder. */
	postEscalation(input: ApprovalCardInput): Promise<string>;
	/** Posts the decision and its reason, mentioning the requester. */
	postResult(input: ApprovalCardInput): Promise<string>;
	/** Posts `text`, mentioning the requester. */
	postNotice(input: ApprovalCardInput & { text: string }): Promise<string>;
}
