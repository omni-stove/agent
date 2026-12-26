import { formatDay, localTime, type TimeZone } from "../i18n/time-zone";
import { isBusinessDay } from "../meetings/slots";
import type { ChatUser, Platform } from "../types";
import type { AdminCheck } from "../users/admins";
import { ChecklistTemplateError } from "./errors";
import { runItemsOf } from "./items";
import type { ChecklistConditionCheck, ChecklistPoster } from "./ports";
import type { ChecklistStore } from "./store";
import { eventMatches, occurrenceOf, subjectOf } from "./triggers";
import type {
	ChecklistEvent,
	ChecklistPost,
	ChecklistRun,
	ChecklistRunItem,
	ChecklistTemplate,
	ChecklistTemplateRevision,
	NewChecklistTemplate,
} from "./types";

/** Reminders go out from this hour of the run's zone on, so that no one is told of a step at midnight. */
export const REMIND_FROM_HOUR = 10;

/** What the checklists' flow works with. */
export interface ChecklistDeps {
	store: ChecklistStore;
	poster: ChecklistPoster;
	conditionMet: ChecklistConditionCheck;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/** What starting the checklists for one event did. */
export interface ChecklistStartReport {
	/** The checklists this call started; one started before for the same event is not among them. */
	started: ChecklistRun[];
	/** The templates it could not start from, logged. */
	failed: number;
}

/**
 * Starts a checklist from each template on `platform` that `event` triggers, as the platform's event handler calls it
 * on someone joining the workspace or a channel. The same event delivered twice starts each checklist once. Each one
 * started has the steps whose conditions are already met completed, is announced, and is finished when nothing
 * remains; what fails after it started is logged and left for {@link patrolChecklists}.
 *
 * @returns What it started.
 */
export async function startChecklists(
	deps: ChecklistDeps,
	input: { platform: Platform; event: ChecklistEvent },
): Promise<ChecklistStartReport> {
	const report: ChecklistStartReport = { started: [], failed: 0 };
	const templates = await deps.store.templatesByTrigger({
		platform: input.platform,
		kind: input.event.kind,
	});
	for (const template of templates) {
		if (!eventMatches(template.trigger, input.event)) {
			continue;
		}
		try {
			const run = await startFromTemplate(deps, template, input.event);
			if (run !== null) {
				report.started.push(run);
			}
		} catch (error) {
			console.error(
				`could not start the checklist of template ${template.id}`,
				error,
			);
			report.failed++;
		}
	}
	return report;
}

/**
 * Starts the checklist of `template` for `event`, then moves it on as {@link startChecklists} does.
 *
 * @returns The checklist, or `null` when one was already started for `event`.
 * @throws If it could not be started.
 */
export async function startFromTemplate(
	deps: ChecklistDeps,
	template: ChecklistTemplate,
	event: ChecklistEvent,
): Promise<ChecklistRun | null> {
	const now = (deps.now ?? Date.now)();
	const subjectId = subjectOf(event);
	const { run, started } = await deps.store.start({
		template,
		occurrence: occurrenceOf(event),
		subjectId,
		items: runItemsOf(template, subjectId, now),
	});
	if (!started) {
		return null;
	}
	const step = async (what: string, work: () => Promise<unknown>) => {
		try {
			await work();
		} catch (error) {
			console.error(`could not ${what} the checklist ${run.id}`, error);
		}
	};
	await step("check the conditions of", () => completeMet(deps, run));
	await step("announce", () => announce(deps, run));
	await step("finish", () => finishRun(deps, run.id));
	return run;
}

/**
 * Posts the announcement of `run` unless a process began posting it before or it was cancelled. A post that fails
 * is undone in the record, so that the next sweep posts it.
 *
 * @returns Whether it posted it.
 */
export async function announce(
	deps: ChecklistDeps,
	run: ChecklistRun,
): Promise<boolean> {
	const at = await deps.store.markStartNotice(run.id);
	if (at === null) {
		return false;
	}
	let post: ChecklistPost;
	try {
		post = await deps.poster.postStarted({
			run,
			items: await deps.store.items(run.id),
		});
	} catch (error) {
		await deps.store.unmarkStartNotice({ id: run.id, at });
		throw error;
	}
	await deps.store.setStartPost({ id: run.id, post });
	return true;
}

/**
 * Completes the steps of `run` that are not done and whose assignee meets their condition. A condition that cannot be
 * checked is logged and left for the next sweep.
 *
 * @returns The steps it completed.
 */
export async function completeMet(
	deps: ChecklistDeps,
	run: ChecklistRun,
): Promise<ChecklistRunItem[]> {
	const completed: ChecklistRunItem[] = [];
	for (const item of await deps.store.items(run.id)) {
		if (item.condition === null || item.completedAt !== null) {
			continue;
		}
		let met: boolean;
		try {
			met = await deps.conditionMet(item.condition, {
				platform: run.platform,
				userId: item.assigneeId,
			});
		} catch (error) {
			console.error(
				`could not check step ${item.position} of the checklist ${run.id}`,
				error,
			);
			continue;
		}
		if (!met) {
			continue;
		}
		const done = await deps.store.completeItem({
			runId: run.id,
			position: item.position,
			by: null,
		});
		if (done !== null) {
			completed.push(done);
		}
	}
	return completed;
}

/**
 * Checks the conditions of `run` ({@link completeMet}) and finishes it when nothing remains ({@link finishRun}).
 *
 * @returns How many steps it completed.
 */
export async function checkConditions(
	deps: ChecklistDeps,
	run: ChecklistRun,
): Promise<number> {
	const completed = await completeMet(deps, run);
	if (completed.length > 0) {
		await finishRun(deps, run.id);
	}
	return completed.length;
}

/**
 * Completes the checklist `runId` when every step is done and tells so ({@link tellCompleted}).
 *
 * @returns Whether it completed it.
 */
export async function finishRun(
	deps: ChecklistDeps,
	runId: number,
): Promise<boolean> {
	const run = await deps.store.finish(runId);
	if (run === null) {
		return false;
	}
	await tellCompleted(deps, run);
	return true;
}

/**
 * Tells that every step of the completed `run` is done, unless a process began telling it before or its announcement
 * was not begun yet. A post that fails is undone in the record, so that the next sweep posts it.
 *
 * @returns Whether it told it.
 */
export async function tellCompleted(
	deps: ChecklistDeps,
	run: ChecklistRun,
): Promise<boolean> {
	const at = await deps.store.markDoneNotice(run.id);
	if (at === null) {
		return false;
	}
	try {
		await deps.poster.postCompleted({
			run: (await deps.store.findRun(run.id)) ?? run,
			items: await deps.store.items(run.id),
		});
	} catch (error) {
		await deps.store.unmarkDoneNotice({ id: run.id, at });
		throw error;
	}
	return true;
}

/** Why pressing a step's button did not complete it, or that it did. */
export type CompleteItemOutcome =
	| { kind: "done"; item: ChecklistRunItem; finished: boolean }
	| { kind: "not_found" }
	| { kind: "already_done"; item: ChecklistRunItem }
	| { kind: "not_active"; run: ChecklistRun }
	| { kind: "automatic"; item: ChecklistRunItem }
	| { kind: "not_assignee"; item: ChecklistRunItem };

/**
 * Completes the step `position` of the checklist `runId` for `user`, who pressed its button, and finishes the
 * checklist when it was the last ({@link finishRun}). Only its assignee may, and only for a step without a condition.
 *
 * @returns What happened, for the reply to `user`. A failure to tell that the checklist is finished is logged and left
 *   for the next sweep; the step stays done.
 */
export async function completeItem(
	deps: ChecklistDeps,
	input: { runId: number; position: number; user: ChatUser },
): Promise<CompleteItemOutcome> {
	const run = await deps.store.findRun(input.runId);
	if (run === null || run.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	const done = await deps.store.completeItem({
		runId: input.runId,
		position: input.position,
		by: input.user.userId,
	});
	if (done !== null) {
		let finished = false;
		try {
			finished = await finishRun(deps, input.runId);
		} catch (error) {
			console.error(`could not finish the checklist ${input.runId}`, error);
		}
		return { kind: "done", item: done, finished };
	}
	// Nothing was written; read why, to tell the person.
	const [current, items] = await Promise.all([
		deps.store.findRun(input.runId),
		deps.store.items(input.runId),
	]);
	const item = items.find((each) => each.position === input.position);
	if (current === null || item === undefined) {
		return { kind: "not_found" };
	}
	if (item.completedAt !== null) {
		return { kind: "already_done", item };
	}
	if (current.status !== "active") {
		return { kind: "not_active", run: current };
	}
	if (item.condition !== null) {
		return { kind: "automatic", item };
	}
	return { kind: "not_assignee", item };
}

/**
 * Reminds `assigneeId` of their steps of the checklist `runId` that are due on or before `today` and not done, once a
 * day: the steps are recorded as reminded before the reminder is sent, and the record is undone when sending fails.
 *
 * @returns Whether it sent a reminder.
 */
export async function remindAssignee(
	deps: ChecklistDeps,
	input: { runId: number; assigneeId: string; today: string },
): Promise<boolean> {
	const run = await deps.store.findRun(input.runId);
	if (run === null || run.status !== "active") {
		return false;
	}
	const items = await deps.store.claimReminders(input);
	if (items.length === 0) {
		return false;
	}
	try {
		await deps.poster.remind({
			run,
			assigneeId: input.assigneeId,
			items,
			today: input.today,
		});
	} catch (error) {
		await deps.store.unclaimReminders({
			runId: input.runId,
			positions: items.map((item) => item.position),
			today: input.today,
		});
		throw error;
	}
	return true;
}

/**
 * Returns the day of `zone` at `now` (`YYYY-MM-DD`) when its reminders go out then: a business day, from
 * {@link REMIND_FROM_HOUR}; otherwise `null`.
 */
export function reminderDay(now: number, zone: TimeZone): string | null {
	if (!isBusinessDay(now, zone)) {
		return null;
	}
	if (localTime(now, zone).getUTCHours() < REMIND_FROM_HOUR) {
		return null;
	}
	return formatDay(now, zone);
}

/** Why calling off a checklist did not, or that it did. */
export type CancelRunOutcome =
	| { kind: "done"; run: ChecklistRun }
	| { kind: "not_found" }
	| { kind: "not_admin" }
	| { kind: "not_active"; run: ChecklistRun };

/**
 * Calls off the checklist `runId` for `user`, who has to be an admin of the agent. Its steps are no longer reminded of
 * and it is not announced if it was not yet.
 *
 * @returns What happened, for the reply to `user`.
 */
export async function cancelRun(
	deps: Pick<ChecklistDeps, "store"> & { admins: AdminCheck },
	input: { runId: number; user: ChatUser },
): Promise<CancelRunOutcome> {
	const run = await deps.store.findRun(input.runId);
	if (run === null || run.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	if (!(await deps.admins(input.user))) {
		return { kind: "not_admin" };
	}
	const cancelled = await deps.store.cancel({
		id: input.runId,
		by: input.user.userId,
	});
	if (cancelled !== null) {
		return { kind: "done", run: cancelled };
	}
	const current = await deps.store.findRun(input.runId);
	return current === null
		? { kind: "not_found" }
		: { kind: "not_active", run: current };
}

/** Why registering or changing a template did not, or that it did. */
export type TemplateOutcome =
	| { kind: "done"; template: ChecklistTemplate }
	| { kind: "not_admin" }
	| { kind: "not_found" }
	| { kind: "name_taken" }
	| { kind: "invalid"; reason: string };

/**
 * Registers the template `template` for `user`, who has to be an admin of the agent and is kept as the one who
 * registered it.
 *
 * @returns What happened, with what does not fit when it does not.
 */
export async function registerTemplate(
	deps: Pick<ChecklistDeps, "store"> & { admins: AdminCheck },
	input: {
		user: ChatUser;
		template: Omit<NewChecklistTemplate, "platform" | "createdBy">;
	},
): Promise<TemplateOutcome> {
	if (!(await deps.admins(input.user))) {
		return { kind: "not_admin" };
	}
	let template: ChecklistTemplate | null;
	try {
		template = await deps.store.createTemplate({
			...input.template,
			platform: input.user.platform,
			createdBy: input.user.userId,
		});
	} catch (error) {
		return invalid(error);
	}
	return template === null
		? { kind: "name_taken" }
		: { kind: "done", template };
}

/**
 * Changes the template `id` for `user`, who has to be an admin of the agent. The checklists already started from it
 * keep their steps.
 *
 * @returns What happened, with what does not fit when it does not.
 */
export async function reviseTemplate(
	deps: Pick<ChecklistDeps, "store"> & { admins: AdminCheck },
	input: { user: ChatUser; id: number; revision: ChecklistTemplateRevision },
): Promise<TemplateOutcome> {
	if (!(await deps.admins(input.user))) {
		return { kind: "not_admin" };
	}
	const current = await deps.store.findTemplate(input.id);
	if (current === null || current.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	let template: ChecklistTemplate | null;
	try {
		template = await deps.store.updateTemplate({
			id: input.id,
			revision: input.revision,
		});
	} catch (error) {
		return invalid(error);
	}
	return template === null
		? { kind: "name_taken" }
		: { kind: "done", template };
}

function invalid(error: unknown): TemplateOutcome {
	if (error instanceof ChecklistTemplateError) {
		return { kind: "invalid", reason: error.message };
	}
	throw error;
}
