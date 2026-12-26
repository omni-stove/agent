import type { TimeZone } from "../i18n/time-zone";
import {
	firesMoreThanHourly,
	nextCronTime,
	parseCron,
} from "../notices/cron";
import { ChecklistTemplateError } from "./errors";
import type {
	ChecklistEvent,
	ChecklistTrigger,
	ChecklistTriggerKind,
} from "./types";

const HOUR_MS = 60 * 60 * 1000;

/**
 * How far back the sweep looks for a scheduled time it has not started yet. A time older than this, missed while the
 * Worker did not run, is skipped rather than started late.
 */
export const SCHEDULE_LOOKBACK_MS = 24 * HOUR_MS;

/** Every {@link ChecklistTriggerKind}. */
export const CHECKLIST_TRIGGER_KINDS = [
	"team_join",
	"member_joined_channel",
	"schedule",
] as const satisfies readonly ChecklistTriggerKind[];

/**
 * Checks that `trigger` can start a checklist: a channel is named for `member_joined_channel`, and a schedule is a
 * five-field cron rule that fires at most hourly.
 *
 * @throws {ChecklistTemplateError} With what is wrong.
 */
export function checkTrigger(trigger: ChecklistTrigger): void {
	switch (trigger.kind) {
		case "team_join":
			return;
		case "member_joined_channel":
			if (trigger.channelId.trim() === "") {
				throw new ChecklistTemplateError(
					"the checklist's trigger names no channel",
				);
			}
			return;
		case "schedule": {
			const rule = parseCron(trigger.cron);
			if (rule === null) {
				throw new ChecklistTemplateError(
					`the checklist's schedule is not a cron rule: ${trigger.cron}`,
				);
			}
			if (firesMoreThanHourly(rule)) {
				throw new ChecklistTemplateError(
					`the checklist's schedule fires more than hourly: ${trigger.cron}`,
				);
			}
			return;
		}
		default:
			return unknownKind(trigger);
	}
}

/**
 * Reads a trigger as the templates keep it (a JSON object with its kind).
 *
 * @returns The trigger, or `null` when it is not one this code knows, as for a kind written by a newer version.
 */
export function parseTrigger(json: string): ChecklistTrigger | null {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const object = value as Record<string, unknown>;
	switch (object.kind) {
		case "team_join":
			return { kind: "team_join" };
		case "member_joined_channel":
			return typeof object.channelId === "string" && object.channelId !== ""
				? { kind: "member_joined_channel", channelId: object.channelId }
				: null;
		case "schedule":
			return typeof object.cron === "string" && parseCron(object.cron) !== null
				? { kind: "schedule", cron: object.cron }
				: null;
		default:
			return null;
	}
}

/** Returns `trigger` as the templates keep it, with only its own fields. */
export function serializeTrigger(trigger: ChecklistTrigger): string {
	switch (trigger.kind) {
		case "team_join":
			return JSON.stringify({ kind: trigger.kind });
		case "member_joined_channel":
			return JSON.stringify({
				kind: trigger.kind,
				channelId: trigger.channelId.trim(),
			});
		case "schedule":
			return JSON.stringify({ kind: trigger.kind, cron: trigger.cron.trim() });
		default:
			return unknownKind(trigger);
	}
}

/**
 * Whether a checklist of the trigger kind `kind` is about one person, whom its steps can be assigned to and its
 * conditions checked for: the one who joined.
 */
export function triggerHasSubject(kind: ChecklistTriggerKind): boolean {
	return kind !== "schedule";
}

/** Whether `event` starts a checklist of `trigger`. A schedule is matched by {@link scheduledTime} instead. */
export function eventMatches(
	trigger: ChecklistTrigger,
	event: ChecklistEvent,
): boolean {
	switch (trigger.kind) {
		case "team_join":
			return event.kind === "team_join";
		case "member_joined_channel":
			return (
				event.kind === "member_joined_channel" &&
				event.channelId === trigger.channelId
			);
		case "schedule":
			return event.kind === "schedule";
		default:
			return unknownKind(trigger);
	}
}

/**
 * Returns what names `event` within one template, kept unique by D1 so that the same event delivered twice starts one
 * checklist: the person who joined (and the channel), or the scheduled time. Someone who leaves and joins again is the
 * same occurrence, as onboarding them once is what the template is for.
 */
export function occurrenceOf(event: ChecklistEvent): string {
	switch (event.kind) {
		case "team_join":
			return `team_join:${event.userId}`;
		case "member_joined_channel":
			return `member_joined_channel:${event.channelId}:${event.userId}`;
		case "schedule":
			return `schedule:${event.at}`;
		default:
			return unknownKind(event);
	}
}

/** Returns whom `event` is about: the person who joined, or `null` for a schedule. */
export function subjectOf(event: ChecklistEvent): string | null {
	switch (event.kind) {
		case "team_join":
		case "member_joined_channel":
			return event.userId;
		case "schedule":
			return null;
		default:
			return unknownKind(event);
	}
}

/**
 * Returns the latest time at or before `now` that the schedule `cron`, read in `zone`, fires, if it is after `since`
 * and within {@link SCHEDULE_LOOKBACK_MS} of `now`; otherwise `null`.
 */
export function scheduledTime(
	cron: string,
	since: number,
	now: number,
	zone: TimeZone,
): number | null {
	const rule = parseCron(cron);
	if (rule === null) {
		return null;
	}
	let latest: number | null = null;
	let next = nextCronTime(
		rule,
		Math.max(since, now - SCHEDULE_LOOKBACK_MS),
		zone,
	);
	while (next !== null && next <= now) {
		latest = next;
		next = nextCronTime(rule, next, zone);
	}
	return latest;
}

function unknownKind(value: never): never {
	throw new Error(
		`unknown checklist trigger: ${JSON.stringify((value as { kind: unknown }).kind)}`,
	);
}
