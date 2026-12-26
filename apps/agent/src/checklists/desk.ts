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
	ChecklistCondition,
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
	/**
	 * Tells whether checklists may start and remind in the channels `channelIds` of `platform`: `false` where the
	 * admins turned them off (`checklistsTurnedOff`). Without it they may everywhere.
	 *
	 * @throws If it cannot tell.
	 */
	allows?: (input: {
		platform: Platform;
		channelIds: readonly string[];
	}) => Promise<boolean>;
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
 * on someone joining the workspace or a channel. The same event delivered twice starts each checklist once. A template
 * whose channels have checklists turned off ({@link templateAllowed}) starts none. Each one started has the steps whose
 * conditions are already met completed, is announced, and is finished when nothing remains; what fails after it
 * started is logged and left for {@link patrolChecklists}.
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
			if (!(await templateAllowed(deps, template))) {
				continue;
			}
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
 * Tells whether `template` may start a checklist: checklists are not turned off ({@link ChecklistDeps.allows}) in the
 * channel it is announced in, nor in the channel whose joins start it.
 *
 * @throws If that cannot be read, so that nothing is posted where it may be turned off; a schedule is tried again on
 *   the next sweep.
 */
export async function templateAllowed(
	deps: Pick<ChecklistDeps, "allows">,
	template: ChecklistTemplate,
): Promise<boolean> {
	if (deps.allows === undefined) {
		return true;
	}
	const channelIds = [
		template.channelId,
		...(template.trigger.kind === "member_joined_channel"
			? [template.trigger.channelId]
			: []),
	];
	return deps.allows({
		platform: template.platform,
		channelIds: [...new Set(channelIds)],
	});
}

/** What {@link checkConditionsOf} did. */
export interface ChecklistConditionReport {
	/** The steps it completed. */
	completed: number;
	/** The checklists it could not move on, logged. */
	failed: number;
}

/** How many checklists {@link checkConditionsOf} takes up for one link or join. */
const CONDITION_RUNS_LIMIT = 20;

/**
 * Completes, without waiting for the sweep, the steps of `user` whose condition `kind` they have just met: linking
 * their GitHub login or Google account, or joining the channel `channelId`. Each checklist with such a step has its
 * conditions checked ({@link checkConditions}) and is finished when nothing remains. A join is taken as proof that
 * `user` is in `channelId`, as Slack's member list may not show them yet.
 *
 * @returns What it did; a checklist that fails is logged and left for the sweep.
 */
export async function checkConditionsOf(
	deps: ChecklistDeps,
	input: {
		user: ChatUser;
		kind: ChecklistCondition["kind"];
		channelId?: string;
	},
): Promise<ChecklistConditionReport> {
	const report: ChecklistConditionReport = { completed: 0, failed: 0 };
	const runs = await deps.store.awaitingConditionsOf({
		platform: input.user.platform,
		userId: input.user.userId,
		kind: input.kind,
		...(input.channelId === undefined ? {} : { channelId: input.channelId }),
		limit: CONDITION_RUNS_LIMIT,
	});
	const joined = input.kind === "channel" ? input.channelId : undefined;
	const withJoin: ChecklistDeps =
		joined === undefined
			? deps
			: {
					...deps,
					conditionMet: async (condition, user) =>
						(condition.kind === "channel" &&
							condition.channelId === joined &&
							user.platform === input.user.platform &&
							user.userId === input.user.userId) ||
						deps.conditionMet(condition, user),
				};
	for (const run of runs) {
		try {
			report.completed += await checkConditions(withJoin, run);
		} catch (error) {
			console.error(
				`could not check the conditions of the checklist ${run.id} for ${input.user.userId}`,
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
	if (completed.length > 0 && !(await finishRun(deps, run.id))) {
		await redraw(deps, run.id);
	}
	return completed.length;
}

/**
 * Rewrites the announcement of the checklist `runId` as it now is (`ChecklistPoster.refresh`), when it is posted. A
 * failure is logged, as the change it shows is already recorded; the announcement shows it on the next change.
 */
export async function redraw(
	deps: Pick<ChecklistDeps, "store" | "poster">,
	runId: number,
): Promise<void> {
	const refresh = deps.poster.refresh;
	if (refresh === undefined) {
		return;
	}
	try {
		const run = await deps.store.findRun(runId);
		if (run === null || run.startPost === null) {
			return;
		}
		await refresh.call(deps.poster, {
			run,
			items: await deps.store.items(runId),
		});
	} catch (error) {
		console.error(
			`could not rewrite the announcement of the checklist ${runId}`,
			error,
		);
	}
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
	await redraw(deps, runId);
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
 * Completes the step `position` of the checklist `runId` for `user`, who pressed its button, rewrites the
 * announcement ({@link redraw}) and finishes the checklist when it was the last ({@link finishRun}). Only its assignee
 * may, or an admin of the agent when `deps.admins` is given, and only for a step without a condition. Whether `user`
 * has used the agent before does not matter, so that someone who has just joined can complete their own steps.
 *
 * @returns What happened, for the reply to `user`. A failure to tell that the checklist is finished is logged and left
 *   for the next sweep; the step stays done.
 */
export async function completeItem(
	deps: ChecklistDeps & { admins?: AdminCheck },
	input: { runId: number; position: number; user: ChatUser },
): Promise<CompleteItemOutcome> {
	const run = await deps.store.findRun(input.runId);
	if (run === null || run.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	const attempt = (admin: boolean) =>
		deps.store.completeItem({
			runId: input.runId,
			position: input.position,
			by: input.user.userId,
			admin,
		});
	let done = await attempt(false);
	if (
		done === null &&
		deps.admins !== undefined &&
		(await mayOverride(deps, input)) &&
		(await deps.admins(input.user))
	) {
		done = await attempt(true);
	}
	if (done !== null) {
		let finished = false;
		try {
			finished = await finishRun(deps, input.runId);
		} catch (error) {
			console.error(`could not finish the checklist ${input.runId}`, error);
		}
		if (!finished) {
			await redraw(deps, input.runId);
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
 * Whether an admin's press could complete the step at all: it is there, not done, without a condition, in an active
 * checklist. Asked before the admin check, which calls the platform, so that a press that cannot complete anything
 * does not.
 */
async function mayOverride(
	deps: Pick<ChecklistDeps, "store">,
	input: { runId: number; position: number },
): Promise<boolean> {
	const [run, items] = await Promise.all([
		deps.store.findRun(input.runId),
		deps.store.items(input.runId),
	]);
	const item = items.find((each) => each.position === input.position);
	return (
		run?.status === "active" &&
		item !== undefined &&
		item.completedAt === null &&
		item.condition === null
	);
}

/** Why giving a step to someone else did not, or that it did. */
export type ReassignItemOutcome =
	| { kind: "done"; before: ChecklistRunItem; item: ChecklistRunItem }
	| { kind: "not_found" }
	| { kind: "forbidden"; item: ChecklistRunItem }
	| { kind: "already_done"; item: ChecklistRunItem }
	| { kind: "not_active"; run: ChecklistRun };

/**
 * Gives the step `position` of the checklist `runId` to `assigneeId`, for `user`, who has to be an admin of the agent
 * or the step's assignee handing it over, and rewrites the announcement ({@link redraw}). The new assignee is reminded
 * of it from the next sweep; a condition is checked for them from then on.
 *
 * @returns What happened, for the reply to `user`.
 */
export async function reassignItem(
	deps: Pick<ChecklistDeps, "store" | "poster"> & { admins: AdminCheck },
	input: {
		runId: number;
		position: number;
		assigneeId: string;
		user: ChatUser;
	},
): Promise<ReassignItemOutcome> {
	const run = await deps.store.findRun(input.runId);
	if (run === null || run.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	const before = (await deps.store.items(input.runId)).find(
		(each) => each.position === input.position,
	);
	if (before === undefined) {
		return { kind: "not_found" };
	}
	if (before.completedAt !== null) {
		return { kind: "already_done", item: before };
	}
	if (run.status !== "active") {
		return { kind: "not_active", run };
	}
	if (
		before.assigneeId !== input.user.userId &&
		!(await deps.admins(input.user))
	) {
		return { kind: "forbidden", item: before };
	}
	const item = await deps.store.reassignItem({
		runId: input.runId,
		position: input.position,
		assigneeId: input.assigneeId,
	});
	if (item === null) {
		const [current, items] = await Promise.all([
			deps.store.findRun(input.runId),
			deps.store.items(input.runId),
		]);
		const now = items.find((each) => each.position === input.position);
		if (current === null || now === undefined) {
			return { kind: "not_found" };
		}
		return now.completedAt !== null
			? { kind: "already_done", item: now }
			: { kind: "not_active", run: current };
	}
	await redraw(deps, input.runId);
	return { kind: "done", before, item };
}

/**
 * Reminds `assigneeId` of their steps of the checklist `runId` that are due on or before `today` and not done, once a
 * day: the steps are recorded as reminded before the reminder is sent, and the record is undone when sending fails.
 * Where checklists were turned off in the checklist's channel since ({@link ChecklistDeps.allows}), the day's reminder
 * is recorded and not sent, so that it does not come up again in every sweep; a failure to read that sends it, as it
 * was allowed when the checklist started.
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
	if (!(await runAllowed(deps, run))) {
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

async function runAllowed(
	deps: Pick<ChecklistDeps, "allows">,
	run: ChecklistRun,
): Promise<boolean> {
	if (deps.allows === undefined) {
		return true;
	}
	try {
		return await deps.allows({
			platform: run.platform,
			channelIds: [run.channelId],
		});
	} catch (error) {
		console.error(
			`could not read whether checklists are turned off for the checklist ${run.id}; reminding`,
			error,
		);
		return true;
	}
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
 * and it is not announced if it was not yet; an announcement already posted is rewritten as called off when
 * `deps.poster` is given ({@link redraw}).
 *
 * @returns What happened, for the reply to `user`.
 */
export async function cancelRun(
	deps: Pick<ChecklistDeps, "store"> & {
		admins: AdminCheck;
		poster?: ChecklistPoster;
	},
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
		if (deps.poster !== undefined) {
			await redraw({ store: deps.store, poster: deps.poster }, input.runId);
		}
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
	| { kind: "changed" }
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
 * keep their steps. With `ifUpdatedAt`, the template is changed only while its `updatedAt` is that.
 *
 * @returns What happened, with what does not fit when it does not; `changed` when the template was changed by someone
 *   else since `ifUpdatedAt`, or while this change was being made.
 */
export async function reviseTemplate(
	deps: Pick<ChecklistDeps, "store"> & { admins: AdminCheck },
	input: {
		user: ChatUser;
		id: number;
		revision: ChecklistTemplateRevision;
		ifUpdatedAt?: number;
	},
): Promise<TemplateOutcome> {
	if (!(await deps.admins(input.user))) {
		return { kind: "not_admin" };
	}
	const current = await deps.store.findTemplate(input.id);
	if (current === null || current.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	const expected = input.ifUpdatedAt ?? current.updatedAt;
	if (current.updatedAt !== expected) {
		return { kind: "changed" };
	}
	let template: ChecklistTemplate | null;
	try {
		template = await deps.store.updateTemplate({
			id: input.id,
			revision: input.revision,
			ifUpdatedAt: expected,
		});
	} catch (error) {
		return invalid(error);
	}
	if (template !== null) {
		return { kind: "done", template };
	}
	const after = await deps.store.findTemplate(input.id);
	if (after === null) {
		return { kind: "not_found" };
	}
	return after.updatedAt === expected
		? { kind: "name_taken" }
		: { kind: "changed" };
}

/** Why deleting a template did not, or that it did. */
export type DeleteTemplateOutcome =
	| { kind: "done"; template: ChecklistTemplate }
	| { kind: "not_admin" }
	| { kind: "not_found" };

/**
 * Deletes the template `id` for `user`, who has to be an admin of the agent. The checklists already started from it go
 * on to their end.
 *
 * @returns What happened; `done` carries the template as it was.
 */
export async function deleteTemplate(
	deps: Pick<ChecklistDeps, "store"> & { admins: AdminCheck },
	input: { user: ChatUser; id: number },
): Promise<DeleteTemplateOutcome> {
	if (!(await deps.admins(input.user))) {
		return { kind: "not_admin" };
	}
	const current = await deps.store.findTemplate(input.id);
	if (current === null || current.platform !== input.user.platform) {
		return { kind: "not_found" };
	}
	const deleted = await deps.store.deleteTemplate(input.id);
	return deleted === null
		? { kind: "not_found" }
		: { kind: "done", template: deleted };
}

function invalid(error: unknown): TemplateOutcome {
	if (error instanceof ChecklistTemplateError) {
		return { kind: "invalid", reason: error.message };
	}
	throw error;
}
