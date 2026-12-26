import {
	addDays,
	dayStart,
	formatDay,
	parseTimeZone,
	type TimeZone,
} from "../i18n/time-zone";
import { isBusinessDay } from "../meetings/slots";
import { ChecklistTemplateError } from "./errors";
import { checkTrigger, triggerHasSubject } from "./triggers";
import type {
	ChecklistAssignee,
	ChecklistCondition,
	ChecklistItemTemplate,
	ChecklistTemplate,
	NewChecklistRunItem,
	NewChecklistTemplate,
} from "./types";

/** At most this many steps, so that one sweep can check a checklist within the Worker's subrequests. */
export const MAX_CHECKLIST_ITEMS = 30;
/** The latest a step may be due, in business days after the checklist starts. */
export const MAX_DUE_BUSINESS_DAYS = 60;
const MAX_NAME_LENGTH = 80;
const MAX_TEXT_LENGTH = 300;

/**
 * Checks that `template` can be registered: on Slack, a name, a trigger it can start from ({@link checkTrigger}), a
 * channel, a zone, the admin, and 1 to {@link MAX_CHECKLIST_ITEMS} steps, each with its text, a due day from 0 to
 * {@link MAX_DUE_BUSINESS_DAYS} business days, an assignee and a condition that need no person joining when the
 * trigger is a schedule.
 *
 * @throws {ChecklistTemplateError} With what is wrong.
 */
export function checkTemplate(template: NewChecklistTemplate): void {
	if (template.platform !== "slack") {
		throw new ChecklistTemplateError(
			`a checklist runs on Slack only, not on ${template.platform}`,
		);
	}
	const name = template.name.trim();
	if (name === "" || name.length > MAX_NAME_LENGTH) {
		throw new ChecklistTemplateError(
			`the checklist's name is blank or longer than ${MAX_NAME_LENGTH}`,
		);
	}
	checkTrigger(template.trigger);
	if (template.channelId.trim() === "") {
		throw new ChecklistTemplateError(
			"the checklist is announced in no channel",
		);
	}
	if (parseTimeZone(template.timeZone) !== template.timeZone) {
		throw new ChecklistTemplateError(
			`the checklist's time zone is not one: ${template.timeZone}`,
		);
	}
	if (template.createdBy.trim() === "") {
		throw new ChecklistTemplateError(
			"the checklist names no admin who registered it",
		);
	}
	if (
		template.items.length === 0 ||
		template.items.length > MAX_CHECKLIST_ITEMS
	) {
		throw new ChecklistTemplateError(
			`a checklist has 1 to ${MAX_CHECKLIST_ITEMS} steps, not ${template.items.length}`,
		);
	}
	const hasSubject = triggerHasSubject(template.trigger.kind);
	for (const [index, item] of template.items.entries()) {
		checkItem(item, index, hasSubject);
	}
}

function checkItem(
	item: ChecklistItemTemplate,
	index: number,
	hasSubject: boolean,
): void {
	const what = `the checklist's step ${index + 1}`;
	const text = item.text.trim();
	if (text === "" || text.length > MAX_TEXT_LENGTH) {
		throw new ChecklistTemplateError(
			`${what} is blank or longer than ${MAX_TEXT_LENGTH}`,
		);
	}
	if (
		!Number.isInteger(item.dueBusinessDays) ||
		item.dueBusinessDays < 0 ||
		item.dueBusinessDays > MAX_DUE_BUSINESS_DAYS
	) {
		throw new ChecklistTemplateError(
			`${what} is due in 0 to ${MAX_DUE_BUSINESS_DAYS} business days, not ${item.dueBusinessDays}`,
		);
	}
	if (item.assignee.kind === "subject" && !hasSubject) {
		throw new ChecklistTemplateError(
			`${what} is assigned to the person who joined, but its trigger is no one joining`,
		);
	}
	if (item.assignee.kind === "user" && item.assignee.userId.trim() === "") {
		throw new ChecklistTemplateError(`${what} is assigned to no one`);
	}
	if (
		item.condition?.kind === "channel" &&
		item.condition.channelId.trim() === ""
	) {
		throw new ChecklistTemplateError(`${what} waits on joining no channel`);
	}
}

/** Returns `items` as the templates keep them, trimmed and with only their own fields. */
export function serializeItems(
	items: readonly ChecklistItemTemplate[],
): string {
	return JSON.stringify(
		items.map((item) => ({
			text: item.text.trim(),
			assignee:
				item.assignee.kind === "subject"
					? { kind: "subject" }
					: { kind: "user", userId: item.assignee.userId.trim() },
			dueBusinessDays: item.dueBusinessDays,
			condition: serializableCondition(item.condition),
		})),
	);
}

/** Returns `condition` as the steps keep it, as a JSON string, or `null` when there is none. */
export function serializeCondition(
	condition: ChecklistCondition | null,
): string | null {
	const value = serializableCondition(condition);
	return value === null ? null : JSON.stringify(value);
}

function serializableCondition(
	condition: ChecklistCondition | null,
): ChecklistCondition | null {
	if (condition === null) {
		return null;
	}
	return condition.kind === "channel"
		? { kind: "channel", channelId: condition.channelId.trim() }
		: { kind: condition.kind };
}

/**
 * Reads a condition as the steps keep it.
 *
 * @throws If it is not one this code knows, so that a step is never taken for one its assignee completes by hand.
 */
export function parseCondition(
	json: string | null,
): ChecklistCondition | null {
	if (json === null) {
		return null;
	}
	const value = JSON.parse(json) as Record<string, unknown> | null;
	switch (value?.kind) {
		case "github":
			return { kind: "github" };
		case "google":
			return { kind: "google" };
		case "channel":
			if (
				value !== null &&
				typeof value.channelId === "string" &&
				value.channelId !== ""
			) {
				return { kind: "channel", channelId: value.channelId };
			}
			break;
	}
	throw new Error(`unknown checklist condition: ${json}`);
}

/**
 * Reads the steps as the templates keep them.
 *
 * @throws If one is not a step this code knows.
 */
export function parseItems(json: string): ChecklistItemTemplate[] {
	const values = JSON.parse(json) as unknown;
	if (!Array.isArray(values)) {
		throw new Error("the checklist's steps are not an array");
	}
	return values.map(parseItem);
}

function parseItem(value: Record<string, unknown>): ChecklistItemTemplate {
	const assignee = parseAssignee(value.assignee);
	if (
		typeof value.text !== "string" ||
		typeof value.dueBusinessDays !== "number" ||
		assignee === null
	) {
		throw new Error(`unknown checklist step: ${JSON.stringify(value)}`);
	}
	return {
		text: value.text,
		assignee,
		dueBusinessDays: value.dueBusinessDays,
		condition:
			value.condition === null || value.condition === undefined
				? null
				: parseCondition(JSON.stringify(value.condition)),
	};
}

function parseAssignee(value: unknown): ChecklistAssignee | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const object = value as Record<string, unknown>;
	if (object.kind === "subject") {
		return { kind: "subject" };
	}
	if (object.kind === "user" && typeof object.userId === "string") {
		return { kind: "user", userId: object.userId };
	}
	return null;
}

/**
 * Returns the day, `YYYY-MM-DD` in `zone`, that is `days` business days ({@link isBusinessDay}) after the day of
 * `startedAt`; for 0, that day when it is a business day, else the next one.
 */
export function dueDay(
	startedAt: number,
	days: number,
	zone: TimeZone,
): string {
	let day = dayStart(startedAt, zone);
	if (days === 0) {
		while (!isBusinessDay(day, zone)) {
			day = addDays(day, 1, zone);
		}
		return formatDay(day, zone);
	}
	for (let found = 0; found < days; ) {
		day = addDays(day, 1, zone);
		if (isBusinessDay(day, zone)) {
			found++;
		}
	}
	return formatDay(day, zone);
}

/**
 * Returns the steps of `template` as a checklist started at `startedAt` about `subjectId` copies them: each assignee
 * resolved to a person and each due day fixed in the template's zone.
 *
 * @throws If a step is assigned to the person who joined and there is none.
 */
export function runItemsOf(
	template: ChecklistTemplate,
	subjectId: string | null,
	startedAt: number,
): NewChecklistRunItem[] {
	return template.items.map((item) => {
		let assigneeId: string;
		if (item.assignee.kind === "subject") {
			if (subjectId === null) {
				throw new Error(
					`the checklist ${template.id} assigns a step to the person who joined, but no one did`,
				);
			}
			assigneeId = subjectId;
		} else {
			assigneeId = item.assignee.userId;
		}
		return {
			text: item.text,
			assigneeKind: item.assignee.kind,
			assigneeId,
			dueOn: dueDay(startedAt, item.dueBusinessDays, template.timeZone),
			condition: item.condition,
		};
	});
}
