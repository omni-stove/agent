import type { ThreadStore } from "../../questions/store";
import {
	postponedReminder,
	type ReminderTarget,
} from "../../reminders/reminders";
import {
	jstLabel,
	parseJstTime,
	withinBusinessHours,
} from "../../reminders/schedule";
import type {
	ConversationTool,
	ReminderPause,
	RequestRecord,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { type RequestName, requestWords } from "./request-messages";
import {
	ISSUE_NUMBER_PROPERTY,
	requestName,
	requestToActOn,
} from "./thread-request";

/** The input of `pause_request_reminders`, as the model sends it. */
export interface PauseRemindersInput {
	/** `pause` stops (with `until`: postpones) the reminders; `resume` lifts the pause. */
	action: "pause" | "resume";
	/** The end of a postponement: `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, JST unless an offset is given. */
	until?: string;
	issue_number?: number;
}

/** What `pause_request_reminders` returns to the model. */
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
	 * When the postponed reminder is sent, in JST in the thread's language (「2026年12月8日(火) 9:00」); `null`
	 * unless `postponed`.
	 */
	until: string | null;
}

/**
 * Builds the conversation tool `pause_request_reminders`, with which a registered user stops a request's reminders
 * (「止めて」), postpones them to a date (「来週まで」), or lifts the pause.
 *
 * A postponement ends at the given time moved into business hours (`withinBusinessHours`). The reminders that
 * fall in the pause are not sent, and one reminder covering every card still waiting is scheduled through
 * `schedule` for its end (`postponedReminder`); the planned reminders after it are sent as usual, still up to
 * `MAX_REMINDERS` per card. A new pause replaces the previous one, whose scheduled reminder then sends nothing.
 *
 * @param deps `store` is the thread's SQLite, and `schedule` schedules a reminder on the thread Agent (its
 *   `this.schedule(at, "sendReminder", target)`).
 */
export function pauseRemindersTool(
	deps: RequestRemindersDeps,
): ConversationTool<PauseRemindersInput, PauseRemindersOutput> {
	return {
		name: "pause_request_reminders",
		description: [
			"Stop, postpone or restart the agent's own reminders about a request's unanswered questions and decisions.",
			"Use action `pause` without `until` to stop them, `pause` with `until` to hold them until that date, and",
			"`resume` to restart them. Not for reminders set with set_reminder: those go to cancel_reminder.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["pause", "resume"] },
				until: {
					type: "string",
					description: "YYYY-MM-DD or YYYY-MM-DDTHH:MM in JST.",
				},
				issue_number: ISSUE_NUMBER_PROPERTY,
			},
			required: ["action"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.action) {
				case "pause":
					return pauseRequestReminders(deps, input, context);
				case "resume":
					return resumeRequestReminders(deps, input, context);
				default:
					throw new ToolError(
						requestWords(context.locale).unknownReminderAction,
					);
			}
		},
	};
}

/** What {@link pauseRequestReminders} and {@link resumeRequestReminders} need; see {@link pauseRemindersTool}. */
export interface RequestRemindersDeps {
	store: ThreadStore;
	users: UserRegistry;
	schedule: (at: Date, target: ReminderTarget) => Promise<void>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Stops a request's reminders, or with `until` postpones them, as described at {@link pauseRemindersTool}. Only a
 * registered user may. The `pause` action of `pause_request_reminders` and the `pause_request` operation of the
 * `reminder` tool run it.
 *
 * @param input `until` (left out or blank to stop them) and the request's `issue_number`, as the model gave them.
 * @returns The line to post, and the state the reminders are left in.
 * @throws {ToolError} When `until` is unreadable or passed, or (final) the user is not registered or there is no
 *   request to act on.
 */
export async function pauseRequestReminders(
	deps: RequestRemindersDeps,
	input: { until?: unknown; issue_number?: unknown },
	context: Pick<ToolContext, "user" | "locale">,
): Promise<PauseRemindersOutput> {
	const now = deps.now ?? Date.now;
	const { locale } = context;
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
	const given = typeof text === "string" ? parseJstTime(text) : null;
	if (given === null) {
		throw new ToolError(words.unreadableUntil(JSON.stringify(text)));
	}
	const until = withinBusinessHours(given);
	if (until <= now()) {
		throw new ToolError(words.untilPassed(jstLabel(given, locale)));
	}
	const reminder = postponedReminder(request.id, until);
	await deps.schedule(reminder.at, reminder.target);
	paused(deps.store.pauseReminders(request.id, until), request.id);
	const label = jstLabel(until, locale);
	return {
		reply: words.remindersPostponed(name, label),
		state: "postponed",
		request: name,
		until: label,
	};
}

/**
 * Lifts the pause of a request's reminders, as described at {@link pauseRemindersTool}. Only a registered user may.
 * The `resume` action of `pause_request_reminders` and the `resume_request` operation of the `reminder` tool run it.
 *
 * @param input The request's `issue_number`, as the model gave it.
 * @returns The line to post, with the state `resumed`.
 * @throws {ToolError} When the issue number is unreadable, or (final) the user is not registered, there is no
 *   request to act on, or its reminders are not paused.
 */
export async function resumeRequestReminders(
	deps: RequestRemindersDeps,
	input: { issue_number?: unknown },
	context: Pick<ToolContext, "user" | "locale">,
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
	context: Pick<ToolContext, "user" | "locale">,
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
