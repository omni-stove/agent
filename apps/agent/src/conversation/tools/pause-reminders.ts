import type { ThreadStore } from "../../questions/store";
import {
	postponedReminder,
	type ReminderTarget,
} from "../../reminders/reminders";
import {
	parseTime,
	timeLabel,
	withinBusinessHours,
} from "../../reminders/schedule";
import type {
	ReminderPause,
	RequestRecord,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { type RequestName, requestWords } from "./request-messages";
import { requestName, requestToActOn } from "./thread-request";

/** What the `request` tool's `pause_reminders` and `resume_reminders` return to the model. */
export interface PauseRemindersOutput {
	/** The line to post to the thread. */
	reply: string;
	/**
	 * - `stopped`: no reminders until the pause is lifted.
	 * - `postponed`: none until `until`, then one reminder, then the planned ones again.
	 * - `resumed`: the pause was lifted; the next planned reminders are sent.
	 */
	state: "stopped" | "postponed" | "resumed";
	/** The request as `owner/name#number`, or `null` while its parent issue is being created. */
	request: string | null;
	/**
	 * When the postponed reminder is sent, in the user's time zone and the thread's language (「2026年12月8日(火) 9:00」); `null`
	 * unless `postponed`.
	 */
	until: string | null;
}

/** What {@link pauseRequestReminders} and {@link resumeRequestReminders} need. */
export interface RequestRemindersDeps {
	/** The thread's SQLite. */
	store: ThreadStore;
	users: UserRegistry;
	/** Schedules a reminder on the thread Agent (its `this.schedule(at, "sendReminder", target)`). */
	schedule: (at: Date, target: ReminderTarget) => Promise<void>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Stops a request's reminders (「止めて」), or with `until` postpones them to a date (「来週まで」). Only a registered
 * user may. The `pause_reminders` operation of the `request` tool runs it.
 *
 * A postponement ends at the given time moved into business hours (`withinBusinessHours`). The reminders that
 * fall in the pause are not sent, and one reminder covering every card still waiting is scheduled through
 * `deps.schedule` for its end (`postponedReminder`); the planned reminders after it are sent as usual, still up to
 * `MAX_REMINDERS` per card. A new pause replaces the previous one, whose scheduled reminder then sends nothing.
 *
 * @param input `until` (left out or blank to stop them) and the request's `issue_number`, as the model gave them.
 * @returns The line to post, and the state the reminders are left in.
 * @throws {ToolError} When `until` is unreadable or passed, or (final) the user is not registered or there is no
 *   request to act on.
 * @feature request
 */
export async function pauseRequestReminders(
	deps: RequestRemindersDeps,
	input: { until?: unknown; issue_number?: unknown },
	context: Pick<ToolContext, "user" | "locale" | "timeZone">,
): Promise<PauseRemindersOutput> {
	const now = deps.now ?? Date.now;
	const { locale, timeZone } = context;
	const words = requestWords(locale);
	const { request, name } = await requestFor(deps, input.issue_number, context);
	const text = input.until;
	if (
		text === undefined ||
		text === null ||
		(typeof text === "string" && text.trim() === "")
	) {
		paused(deps.store.pauseReminders(request.id, null), request.id);
		return {
			reply: words.remindersStopped(name),
			state: "stopped",
			request: name,
			until: null,
		};
	}
	const given = typeof text === "string" ? parseTime(text, timeZone) : null;
	if (given === null) {
		throw new ToolError(words.unreadableUntil(JSON.stringify(text)));
	}
	const until = withinBusinessHours(given);
	if (until <= now()) {
		throw new ToolError(words.untilPassed(timeLabel(given, locale, timeZone)));
	}
	const reminder = postponedReminder(request.id, until);
	await deps.schedule(reminder.at, reminder.target);
	paused(deps.store.pauseReminders(request.id, until), request.id);
	const label = timeLabel(until, locale, timeZone);
	return {
		reply: words.remindersPostponed(name, label),
		state: "postponed",
		request: name,
		until: label,
	};
}

/**
 * Lifts the pause of a request's reminders set by {@link pauseRequestReminders}, so that the next planned reminders
 * are sent. Only a registered user may. The `resume_reminders` operation of the `request` tool runs it.
 *
 * @param input The request's `issue_number`, as the model gave it.
 * @returns The line to post, with the state `resumed`.
 * @throws {ToolError} When the issue number is unreadable, or (final) the user is not registered, there is no
 *   request to act on, or its reminders are not paused.
 * @feature request
 */
export async function resumeRequestReminders(
	deps: RequestRemindersDeps,
	input: { issue_number?: unknown },
	context: Pick<ToolContext, "user" | "locale" | "timeZone">,
): Promise<PauseRemindersOutput> {
	const words = requestWords(context.locale);
	const { request, name } = await requestFor(deps, input.issue_number, context);
	if (deps.store.liftReminderPause(request.id) === null) {
		throw new ToolError(words.remindersNotPaused(name), { final: true });
	}
	return {
		reply: words.remindersResumed(name),
		state: "resumed",
		request: name,
		until: null,
	};
}

/**
 * The request whose reminders the user acts on, with its name.
 *
 * @throws {ToolError} When the user is not registered, or there is no such request.
 */
async function requestFor(
	deps: RequestRemindersDeps,
	issueNumber: unknown,
	context: Pick<ToolContext, "user" | "locale" | "timeZone">,
): Promise<{ request: RequestRecord; name: RequestName }> {
	const actor = await checkRegistered(deps.users, context.user, context.locale);
	if (!actor.ok) {
		throw new ToolError(actor.reason, { final: true });
	}
	const request = requestToActOn(deps.store, issueNumber, context.locale);
	return { request, name: requestName(request) };
}

function paused(pause: ReminderPause | null, requestId: number): void {
	if (pause === null) {
		throw new Error(`request ${requestId} vanished while being paused`);
	}
}
