import type { Locale } from "../i18n/locale";
import type { TimeZone } from "../i18n/time-zone";
import type { Platform } from "../types";

/**
 * What starts a checklist (src/checklists/triggers.ts reads and matches them).
 *
 * - `team_join`: someone joins the workspace.
 * - `member_joined_channel`: someone joins the channel `channelId`.
 * - `schedule`: the cron rule `cron`, read in the template's time zone, fires (a monthly close, say).
 *
 * No trigger starts one by hand.
 */
export type ChecklistTrigger =
	| { kind: "team_join" }
	| { kind: "member_joined_channel"; channelId: string }
	| { kind: "schedule"; cron: string };

/** One of the kinds of {@link ChecklistTrigger}. */
export type ChecklistTriggerKind = ChecklistTrigger["kind"];

/**
 * What happened, as the platform's event or the sweep tells it: someone joined the workspace or a channel, or the
 * schedule of one template came round at `at` (Unix epoch milliseconds).
 */
export type ChecklistEvent =
	| { kind: "team_join"; userId: string }
	| { kind: "member_joined_channel"; userId: string; channelId: string }
	| { kind: "schedule"; at: number };

/**
 * What completes a step without anyone pressing its button, checked for the step's assignee: they linked their GitHub
 * login, linked their Google account, or are in the channel `channelId`.
 */
export type ChecklistCondition =
	| { kind: "github" }
	| { kind: "google" }
	| { kind: "channel"; channelId: string };

/** Who does a step: the person the checklist is about (who joined), or the person `userId`. */
export type ChecklistAssignee =
	| { kind: "subject" }
	| { kind: "user"; userId: string };

/** One step of a template. */
export interface ChecklistItemTemplate {
	text: string;
	assignee: ChecklistAssignee;
	/**
	 * How many business days after the day it starts the step is due: 0 for the day it starts (the next business day
	 * when that is not one).
	 */
	dueBusinessDays: number;
	/** What completes it; `null` for one its assignee completes with a button. */
	condition: ChecklistCondition | null;
}

/** What an admin registers. */
export interface NewChecklistTemplate {
	platform: Platform;
	name: string;
	trigger: ChecklistTrigger;
	/** The public channel the checklist is announced in. */
	channelId: string;
	items: ChecklistItemTemplate[];
	locale: Locale;
	timeZone: TimeZone;
	/** The admin who registers it. */
	createdBy: string;
}

/** What changing a template sets; what is left out stays. */
export type ChecklistTemplateRevision = Partial<
	Pick<
		NewChecklistTemplate,
		"name" | "trigger" | "channelId" | "items" | "locale" | "timeZone"
	>
>;

/** A registered template (migrations/0041_checklists.sql). */
export interface ChecklistTemplate extends NewChecklistTemplate {
	id: number;
	/** When the trigger was last set; a schedule starts only at times after it. */
	triggerSince: number;
	createdAt: number;
	updatedAt: number;
}

/** `active`: steps remain. `completed`: every step is done. `cancelled`: it was called off. */
export type ChecklistRunStatus = "active" | "completed" | "cancelled";

/** A post on the platform and the Chat SDK thread under it. */
export interface ChecklistPost {
	messageId: string;
	threadId: string;
}

/** One checklist started from a template, with what it copied from it. */
export interface ChecklistRun {
	id: number;
	templateId: number;
	/** What started it, unique within its template (src/checklists/triggers.ts). */
	occurrence: string;
	platform: Platform;
	name: string;
	triggerKind: string;
	/** Whom it is about; `null` for a scheduled one. */
	subjectId: string | null;
	channelId: string;
	locale: Locale;
	timeZone: TimeZone;
	status: ChecklistRunStatus;
	startedAt: number;
	endedAt: number | null;
	cancelledBy: string | null;
	/** When posting its announcement began, and the post once it is posted. */
	startNoticeAt: number | null;
	startPost: ChecklistPost | null;
	/** When posting that every step is done began. */
	doneNoticeAt: number | null;
	updatedAt: number;
}

/** One step of a running checklist. */
export interface ChecklistRunItem {
	runId: number;
	/** Its place in the template, from 0; with `runId` it names the step. */
	position: number;
	text: string;
	assigneeKind: ChecklistAssignee["kind"];
	assigneeId: string;
	/** The last day to do it, `YYYY-MM-DD` in the run's time zone. */
	dueOn: string;
	condition: ChecklistCondition | null;
	completedAt: number | null;
	/** Who pressed its button; `null` when it is not done or its condition completed it. */
	completedBy: string | null;
	/** The last day its assignee was reminded of it. */
	remindedOn: string | null;
}

/** A step as a run copies it: its assignee resolved to a person and its due day fixed. */
export interface NewChecklistRunItem {
	text: string;
	assigneeKind: ChecklistAssignee["kind"];
	assigneeId: string;
	dueOn: string;
	condition: ChecklistCondition | null;
}
